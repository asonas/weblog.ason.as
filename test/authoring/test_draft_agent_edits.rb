# frozen_string_literal: true

require_relative "../test_helper"
require "open3"
require "stringio"
require "aws-sdk-lambda"
require "weblog_authoring/draft_publication"

class DraftAgentEditsTest < Minitest::Test
  SCOPE = { "protocol" => 1, "generation" => 1, "format" => "pieces" }.freeze
  Error = WeblogAuthoring::DraftStore::AgentEditError

  def setup
    @root = Dir.mktmpdir("draft-agent-edits")
    @store = WeblogAuthoring::DraftStore.sqlite(File.join(@root, "draft.sqlite3"), pieces_enabled: true)
    @store.setup!
    @id = SecureRandom.uuid
    @piece = SecureRandom.uuid
    @store.create(@id, SCOPE.merge("piece_id" => @piece))
    seed = process("test/fixtures/drafts/piece-update.mjs", { piece_id: @piece, body: "元の本文" })
    @store.append(@id, SCOPE.merge(seed, "update_id" => SecureRandom.uuid))
    @publication = WeblogAuthoring::DraftPublication.local(store: @store)
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_stale_version_returns_current_version_and_does_not_call_worker
    author_save
    before = job
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: ->(*) { flunk "stale worker call" })
    error = assert_raises(Error) { edit(publication:) }
    assert_equal ["version_conflict", 409, { "version" => 2 }], [error.code, error.status, error.details]
    assert_equal before, job
    assert_equal "作者の保存", reconstruct.fetch("markdown")
  end

  def test_author_save_during_worker_is_rejected_atomically
    source = job
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: lambda { |_job, request|
      seed = worker(source, request)
      author_save
      seed
    })
    error = assert_raises(Error) { edit(publication:, changes: changes + [{ body: "追加" }], tags: ["タグ"]) }
    assert_equal "version_conflict", error.code
    assert_equal({ "version" => 2 }, error.details)
    assert_equal source.fetch("structure"), job.fetch("structure")
    assert_equal "作者の保存", reconstruct.fetch("markdown")
  end

  def test_retry_after_author_save_returns_original_receipt_without_worker
    first = edit(update_id: "retry")
    author_save
    before = job
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: ->(*) { flunk "retry worker call" })
    assert_equal first, edit(publication:, update_id: "retry", changes: changes.map { |change| change.to_a.reverse.to_h })
    assert_equal before, job
    error = assert_raises(Error) { edit(update_id: "retry", title: "別の依頼") }
    assert_equal ["request_id_reused", 409], [error.code, error.status]
  end

  def test_body_addition_tags_and_title_advance_one_version
    receipt = edit(changes: changes + [{ body: "追加本文" }], title: "新タイトル", tags: ["タグ"])
    assert_equal 2, receipt.fetch("version")
    assert_equal [@piece], receipt.fetch("changed_piece_ids")
    assert_equal 1, receipt.fetch("created_piece_ids").length
    assert_equal [@piece] + receipt.fetch("created_piece_ids"), job.dig("structure", "piece_ids")
    assert_equal ["タグ"], job.dig("structure", "tags")
    assert_equal [], job.dig("structure", "deleted_ids")
    assert_equal 1, job.dig("structure", "revision")
    assert_equal "新タイトル", job.dig("metadata", "title", "value")
    assert_equal "エージェントの本文\n\n---\n\n追加本文\n\n[[タグ]]", reconstruct.fetch("markdown")
  end

  def test_retry_completed_during_worker_returns_receipt_inside_transaction
    first = nil
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: lambda { |_job, request|
      seed = worker(job, request)
      first = edit(update_id: "inflight")
      author_save
      seed
    })
    result = edit(publication:, update_id: "inflight")
    assert_equal first, result
    assert_equal 2, first.fetch("version")
    assert_equal 3, job.fetch("through")
    assert_equal "作者の保存", reconstruct.fetch("markdown")
  end

  def test_unchanged_and_title_only
    before = job
    assert_equal({ "version" => 1, "changed_piece_ids" => [], "created_piece_ids" => [] }, edit(changes: [{ piece_id: @piece, body: "元の本文" }]))
    assert_equal before, job
    receipt = edit(changes: [], title: "タイトルだけ")
    assert_equal 2, receipt.fetch("version")
    assert_empty receipt.fetch("changed_piece_ids")
    assert_equal "元の本文", reconstruct.fetch("markdown")
    assert_equal "タイトルだけ", job.dig("metadata", "title", "value")
  end

  def test_structure_rolls_back_if_append_fails
    before = job
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: lambda { |_job, request|
      worker(before, request).merge("digest" => "0" * 64)
    })
    assert_equal "Update digest mismatch", assert_raises(WeblogAuthoring::DraftStore::Error) { edit(publication:, changes: changes + [{ body: "追加" }], tags: ["タグ"]) }.message
    assert_equal before, job
    assert_equal "元の本文", reconstruct.fetch("markdown")
  end

  def test_second_change_error_has_details_and_saves_nothing
    before = job
    error = assert_raises(Error) { edit(changes: changes + [{ piece_id: @piece, old_text: "ない", new_text: "変更" }]) }
    assert_equal "text_not_found", error.code
    assert_equal({ "change_index" => 1, "piece_id" => @piece }, error.details)
    assert_equal before, job
  end

  def test_structure_cannot_remove_pieces_or_restore_retired_ids
    retired = SecureRandom.uuid
    @store.update_structure(@id, SCOPE.merge("expected_revision" => 0, "piece_ids" => [@piece], "deleted_ids" => [retired], "tags" => []))
    before = job
    seed = worker(before, "changes" => [{ "body" => "追加" }])
    [[], [@piece, retired]].each do |ids|
      invalid = seed.merge("structure" => { "piece_ids" => ids, "tags" => [] })
      error = assert_raises(Error) { @store.save_agent_edit(@id, update_id: SecureRandom.uuid, expected_version: 2, fingerprint: "request", seed: invalid, title: nil) }
      assert_equal "invalid_request", error.code
      assert_equal before, job
    end
    edit(expected_version: 2, changes: [{ body: "追加" }], tags: ["タグ"])
    assert_equal [retired], job.dig("structure", "deleted_ids")
    assert_equal "元の本文\n\n---\n\n追加\n\n[[タグ]]", reconstruct.fetch("markdown")
  end

  def test_published_title_is_locked_but_body_is_editable
    edit(changes: [], title: "公開記事")
    prepared = @publication.prepare(@id)
    version = @publication.accept(@id, prepared.merge("request_id" => SecureRandom.uuid))
    @publication.complete(@id, version.fetch("id")) { "published/article.html" }
    before = job
    error = assert_raises(Error) { edit(expected_version: before.fetch("through"), title: "変更不可") }
    assert_equal ["title_not_editable", 422], [error.code, error.status]
    assert_equal before, job
    assert_equal before.fetch("through") + 1, edit(expected_version: before.fetch("through")).fetch("version")
  end

  def test_date_title_is_locked_but_body_is_editable
    @store.append(@id, SCOPE.merge("data" => "AAA=", "digest" => Digest::SHA256.hexdigest("\0\0"), "body_bytes" => 0, "update_id" => SecureRandom.uuid,
      "metadata" => { "title" => { "value" => "2026-12-28", "expected_revision" => 0 }, "page_type" => { "value" => "date", "expected_revision" => 0 }, "page_date" => { "value" => "2026-12-28", "expected_revision" => 0 } }))
    before = job
    assert_equal "title_not_editable", assert_raises(Error) { edit(expected_version: 2, title: "変更不可") }.code
    assert_equal before, job
    assert_equal 3, edit(expected_version: 2).fetch("version")
  end

  def test_legacy_body_remains_legacy
    @store = WeblogAuthoring::DraftStore.sqlite(File.join(@root, "legacy.sqlite3"))
    @store.setup!
    @publication = WeblogAuthoring::DraftPublication.local(store: @store)
    @id = SecureRandom.uuid
    @store.create(@id, "protocol" => 1, "generation" => 1)
    seed = process("scripts/seed-draft.mjs", "古い本文")
    @store.append(@id, seed.merge("protocol" => 1, "generation" => 1, "update_id" => SecureRandom.uuid, "body_bytes" => "古い本文".bytesize))
    assert_equal 2, edit(changes: [{ piece_id: "body", body: "新しい本文" }]).fetch("version")
    assert_equal "legacy", job.fetch("format")
    assert_equal "新しい本文", reconstruct.fetch("markdown")
  end

  def test_source_head_mismatch_and_invalid_update_id
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: ->(*) { { "source_head" => 0 } })
    assert_equal "version_conflict", assert_raises(Error) { edit(publication:) }.code
    before = job
    assert_equal "Invalid update ID", assert_raises(WeblogAuthoring::DraftStore::Error) { edit(update_id: "bad id") }.message
    assert_equal before, job
    assert_equal 1, job.fetch("through")
  end

  def test_remote_payload_has_no_history_and_throttling_returns_busy
    seed = worker(job, "changes" => changes)
    @store.define_singleton_method(:read) { |*_args| raise "Remote API reread draft updates" }
    client = Aws::Lambda::Client.new(stub_responses: true)
    client.stub_responses(:invoke, lambda { |context|
      payload = JSON.parse(context.params.fetch(:payload))
      assert_equal({ "operation" => "agent_edit", "article_id" => @id, "request" => { "changes" => changes.map { |c| c.transform_keys(&:to_s) } } }, payload)
      { payload: JSON.generate(seed) }
    })
    publication = WeblogAuthoring::DraftPublication.remote(store: @store, lambda_client: client, function_name: "draft-worker")
    assert_equal 2, edit(publication:).fetch("version")
    client.stub_responses(:invoke, "TooManyRequestsException")
    error = assert_raises(Error) { edit(publication:, expected_version: 2) }
    assert_equal ["busy", 503], [error.code, error.status]
    client.stub_responses(:invoke, "ServiceException")
    assert_equal 503, assert_raises(WeblogAuthoring::DraftStore::Error) { edit(publication:, expected_version: 2) }.status
  end

  def test_missing_and_deleted_drafts
    missing = SecureRandom.uuid
    error = assert_raises(Error) { @publication.agent_edit(missing, update_id: "missing", expected_version: 0, changes: []) }
    assert_equal ["draft_not_found", 404], [error.code, error.status]
    source = job
    publication = WeblogAuthoring::DraftPublication.new(store: @store, edit_article: lambda { |_job, request|
      seed = worker(source, request)
      @store.delete_piece_draft(@id, SCOPE.merge("head" => 1, "structure_revision" => 0))
      seed
    })
    error = assert_raises(Error) { edit(publication:) }
    assert_equal ["draft_not_found", 404], [error.code, error.status]
    assert_equal 404, assert_raises(WeblogAuthoring::DraftStore::Error) { job }.status
    assert_equal "draft_not_found", assert_raises(Error) { edit }.code
  end

  def test_input_validation_and_trimmed_title
    before = job
    [123, "", "  ", "a\nb", "a\rb", "a\0b", "x" * 4097, "\xff".b.force_encoding("UTF-8")].each do |title|
      error = assert_raises(Error) { edit(title:) }
      assert_equal ["invalid_request", { "field" => "title" }], [error.code, error.details]
      assert_equal before, job
    end
    [-1, nil, "1", 1.0, true].each do |expected_version|
      error = assert_raises(Error) { edit(expected_version:) }
      assert_equal({ "field" => "expected_version" }, error.details)
      assert_equal "invalid_request", error.code
      assert_equal before, job
    end
    edit(title: "  タイトル  ")
    assert_equal "タイトル", job.dig("metadata", "title", "value")
  end

  def test_empty_version_zero_draft
    @id = SecureRandom.uuid
    @store.create(@id, SCOPE.merge("piece_id" => @piece))
    assert_equal [], job.fetch("updates")
    result = edit(expected_version: 0, title: "最初", tags: ["タグ"])
    assert_equal 1, result.fetch("version")
    assert_equal "最初", job.dig("metadata", "title", "value")
    assert_equal "エージェントの本文\n\n[[タグ]]", reconstruct.fetch("markdown")
  end

  private

  def changes
    [{ piece_id: @piece, body: "エージェントの本文" }]
  end

  def edit(publication: @publication, update_id: SecureRandom.uuid, expected_version: 1, changes: self.changes, title: nil, tags: nil)
    publication.agent_edit(@id, update_id:, expected_version:, changes:, title:, tags:)
  end

  def process(path, input)
    tsx = WeblogAuthoring::DraftPublication.resolve_local_dependency(Dir.pwd, "node_modules/tsx/dist/cli.mjs")
    output, error, status = Open3.capture3("node", tsx, path, stdin_data: JSON.generate(input))
    raise error unless status.success?
    JSON.parse(output)
  end

  def job
    WeblogAuthoring::DraftPublication.reconstruction_job(@store, @id)
  end

  def worker(source, request)
    process("lambda/draft_worker/local.ts", source.merge("operation" => "agent_edit", "request" => request))
  end

  def reconstruct
    process("test/fixtures/drafts/reconstruct.mjs", job)
  end

  def author_save
    seed = worker(job, "changes" => [{ "piece_id" => @piece, "body" => "作者の保存" }])
    @store.append(@id, SCOPE.merge(seed, "update_id" => SecureRandom.uuid))
  end
end
