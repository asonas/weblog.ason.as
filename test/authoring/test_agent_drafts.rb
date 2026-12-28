# frozen_string_literal: true

require_relative "../test_helper"
require "aws-sdk-lambda"
require "weblog_authoring/agent_drafts"
require "weblog_authoring/agent_tokens"
require "weblog_authoring/lambda_api"

class AgentDraftsTest < Minitest::Test
  Error = WeblogAuthoring::DraftStore::AgentEditError
  SCOPE = { "protocol" => 1, "generation" => 1, "format" => "pieces" }.freeze

  def setup
    @root = Dir.mktmpdir("agent-drafts")
    @path = File.join(@root, "draft.sqlite3")
    @store = WeblogAuthoring::DraftStore.sqlite(@path, pieces_enabled: true)
    @store.setup!
    @publication = WeblogAuthoring::DraftPublication.local(store: @store)
    @now = Time.utc(2026, 12, 28, 12)
    @agent = WeblogAuthoring::AgentTokens::Principal.new(id: "token-a", name: "Agent A", scopes: [])
    @service = service
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_create_get_update_and_audit
    created = create(tags: ["元タグ"])
    draft = @service.get(created.fetch("id"))
    assert_equal [1, "記事", "pieces", false, nil, ["元タグ"]], draft.values_at("version", "title", "format", "published", "diary_date", "tags")
    piece_id = draft.fetch("pieces").first.fetch("piece_id")
    result = update(created, changes: [{ piece_id:, body: "変更後" }, { body: "追加" }], title: "変更タイトル", tags: ["新タグ"])
    assert_equal 2, result.fetch("version")
    after = @service.get(created.fetch("id"))
    assert_equal(%w[変更後 追加], after.fetch("pieces").map { |piece| piece.fetch("body") })
    assert_equal ["変更タイトル", ["新タグ"]], after.values_at("title", "tags")
    log = rows("agent_edits").find { |row| row.fetch("tool") == "update" }
    assert_equal [1, 2, @agent.id, @agent.name, "update-1"], log.values_at("version_before", "version_after", "token_id", "agent_name", "request_id")
    assert_equal({ "title" => "記事", "tags" => ["元タグ"], "piece_ids" => [piece_id] }, JSON.parse(log.fetch("before_state")))
    assert_equal(["本文"], rows("agent_edit_bodies").map { |row| row.fetch("body") })
    assert_equal result, update(created, changes: [{ piece_id:, body: "変更後" }, { body: "追加" }], title: "変更タイトル", tags: ["新タグ"])
    assert_equal 2, rows("agent_edits").length
    assert_code("version_conflict") { update(created, request_id: "stale", title: "競合") }
    assert_equal 2, rows("agent_edits").length
  end

  def test_daily_tags_existing_daily_and_editor_daily
    first = create(title: nil, date: "2026-12-28", tags: %w[追加 日記])
    before = @service.get(first.fetch("id"))
    assert_equal %w[月曜日 202612 1228 日記 追加], before.fetch("tags")
    assert_equal "2026-12-28", before.fetch("diary_date")
    error = assert_code("already_exists") { create(request_id: "another", title: nil, date: "2026-12-28") }
    assert_equal({ "id" => first.fetch("id") }, error.details)
    assert_equal before, @service.get(first.fetch("id"))
    admin = WeblogAuthoring::DraftAdministration.new(store: @store, publication: @publication, database: nil)
    editor = admin.daily("2026-12-29")
    error = assert_code("already_exists") { create(request_id: "editor-day", title: nil, date: "2026-12-29") }
    assert_equal editor.fetch("id"), error.details.fetch("id")
    assert_equal 0, @service.get(editor.fetch("id")).fetch("version")
    assert_equal 1, rows("agent_edits").length
  end

  def test_create_retry_mismatch_and_deletion
    first = create
    assert_equal first, create
    assert_equal 1, rows("articles").length
    assert_equal 1, rows("agent_edits").length
    assert_code("request_id_reused") { create(body: "別の本文") }
    delete(first.fetch("id"))
    assert_code("draft_not_found") { create }
    assert_empty rows("articles")
    assert_equal 1, rows("agent_edits").length
    first = create(request_id: "daily", title: nil, date: "2026-12-28")
    assert_equal first, create(request_id: "daily", title: nil, date: "2026-12-28")
    delete(first.fetch("id"))
    assert_code("draft_not_found") { create(request_id: "daily", title: nil, date: "2026-12-28") }
  end

  def test_worker_failure_and_failed_save_leave_no_article_or_log
    assert_code("too_large") { create(body: "x" * ((512 * 1024) + 1)) }
    publication = WeblogAuthoring::DraftPublication.new(store: @store, create_article: ->(*) { raise WeblogAuthoring::DraftStore::BusyError })
    assert_code("busy") { service(publication:).create(agent: @agent, request_id: "busy", title: "記事", body: "本文") }
    seed = @publication.agent_create(body: "本文", tags: [])
    publication = WeblogAuthoring::DraftPublication.new(store: @store, create_article: ->(*) { seed.merge("digest" => "0" * 64) })
    error = assert_code("invalid_request") { service(publication:).create(agent: @agent, request_id: "bad", title: "記事", body: "本文") }
    assert_kind_of String, error.details.fetch("reason")
    assert_empty rows("articles")
    assert_empty rows("agent_edits")
    assert_empty rows("agent_draft_requests")
  end

  def test_get_retries_a_concurrent_save_and_returns_busy_if_always_changing
    first = create
    id = first.fetch("id")
    calls = 0
    publication = WeblogAuthoring::DraftPublication.new(store: @store, read_article: lambda { |job|
      calls += 1
      update(first, title: "作者の変更") if calls == 1
      @publication.agent_content(job)
    })
    result = service(publication:).get(id)
    assert_equal [2, "作者の変更"], result.values_at("version", "title")
    assert_equal 2, calls
    publication = WeblogAuthoring::DraftPublication.new(store: @store, read_article: lambda { |job|
      @service.update(agent: @agent, request_id: SecureRandom.uuid, id:, expected_version: job.fetch("through"), title: SecureRandom.uuid)
      @publication.agent_content(job)
    })
    assert_code("busy") { service(publication:).get(id) }
  end

  def test_get_accepts_blank_invalid_titles_and_legacy
    id = SecureRandom.uuid
    piece_id = SecureRandom.uuid
    @store.create(id, SCOPE.merge("piece_id" => piece_id))
    assert_equal "", @service.get(id).fetch("title")
    @publication.agent_edit(id, update_id: "invalid-title", expected_version: 0, changes: [], title: "a?b")
    assert_equal "a?b", @service.get(id).fetch("title")
    legacy = WeblogAuthoring::DraftStore.sqlite(File.join(@root, "legacy.sqlite3"), pieces_enabled: false)
    legacy.setup!
    legacy.create(id, "protocol" => 1, "generation" => 1)
    publication = WeblogAuthoring::DraftPublication.local(store: legacy)
    publication.agent_edit(id, update_id: "legacy", expected_version: 0, changes: [{ piece_id: "body", body: "旧本文" }])
    draft = WeblogAuthoring::AgentDrafts.new(store: legacy, publication:).get(id)
    assert_equal ["legacy", [], [{ "piece_id" => "body", "body" => "旧本文" }]], draft.values_at("format", "tags", "pieces")
    assert_code("invalid_request") { WeblogAuthoring::AgentDrafts.new(store: legacy, publication:).create(agent: @agent, request_id: "disabled", title: "記事", body: "本文") }
  end

  def test_limits_retries_noops_and_other_tokens
    first = create
    # Title-only changes still pass through the real worker, without rebuilding large bodies.
    59.times { |n| @service.update(agent: @agent, request_id: "edit-#{n}", id: first.fetch("id"), expected_version: n + 1, title: "タイトル#{n}") }
    assert_equal 60, rows("agent_edits").length
    assert_equal first, create
    noop = @service.update(agent: @agent, request_id: "noop", id: first.fetch("id"), expected_version: 60, title: "タイトル58")
    assert_equal 60, noop.fetch("version")
    error = assert_code("rate_limited") { @service.update(agent: @agent, request_id: "limited", id: first.fetch("id"), expected_version: 60, title: "上限") }
    assert_equal [429, 3600], [error.status, error.details.fetch("retry_after_seconds")]
    assert_equal 60, @service.get(first.fetch("id")).fetch("version")
    assert_equal 60, rows("agent_edits").length
    other = WeblogAuthoring::AgentTokens::Principal.new(id: "token-b", name: "Agent B", scopes: [])
    assert_equal 61, @service.update(agent: other, request_id: "limited", id: first.fetch("id"), expected_version: 60, title: "別トークン").fetch("version")
    @now += 3600
    assert_equal 62, @service.update(agent: @agent, request_id: "limited", id: first.fetch("id"), expected_version: 61, title: "再開").fetch("version")
  end

  def test_daily_limit
    first = create
    # Existing audit rows isolate the 24-hour window without 200 worker launches.
    db do |connection|
      199.times do |n|
        connection.execute("INSERT INTO agent_edits (token_id, created_at, id, agent_name, tool, article_id, version_before, version_after, request_id) VALUES (?, ?, ?, ?, 'update', ?, 1, 2, ?)", [@agent.id, (@now - 7200).iso8601(6), "edit-#{n}", @agent.name, first.fetch("id"), "request-#{n}"])
      end
    end
    error = assert_code("rate_limited") { update(first, title: "上限") }
    assert_equal 79_200, error.details.fetch("retry_after_seconds")
    assert_equal 1, @service.get(first.fetch("id")).fetch("version")
    @now += 79_200
    assert_equal 2, update(first, title: "再開").fetch("version")
  end

  def test_cleanup_and_deletion_remove_bodies_but_keep_audit
    first = create
    piece_id = @service.get(first.fetch("id")).fetch("pieces").first.fetch("piece_id")
    update(first, changes: [{ piece_id:, body: "更新" }])
    assert_equal 1, rows("agent_edit_bodies").length
    assert_equal 0, @store.cleanup_agent_edit_bodies(now: @now + (90 * 86_400))
    assert_equal 1, @store.cleanup_agent_edit_bodies(now: @now + (90 * 86_400) + 1)
    assert_empty rows("agent_edit_bodies")
    @service.update(agent: @agent, request_id: "again", id: first.fetch("id"), expected_version: 2, changes: [{ piece_id:, body: "再更新" }])
    assert_equal 1, rows("agent_edit_bodies").length
    delete(first.fetch("id"))
    assert_empty rows("agent_edit_bodies")
    assert_equal 3, rows("agent_edits").length
  end

  def test_cleanup_is_bounded_to_100_edits
    db do |connection|
      101.times do |n|
        connection.execute("INSERT INTO agent_edits (token_id, created_at, id, agent_name, tool, article_id, version_before, version_after, request_id) VALUES (?, ?, ?, ?, 'update', 'article', 1, 2, ?)", [@agent.id, @now.iso8601(6), "edit-#{n}", @agent.name, "request-#{n}"])
        connection.execute("INSERT INTO agent_edit_bodies (edit_id, piece_id, body) VALUES (?, 'piece', '本文')", ["edit-#{n}"])
      end
    end
    assert_equal 100, @store.cleanup_agent_edit_bodies(now: @now + (91 * 86_400))
    assert_equal 1, rows("agent_edit_bodies").length
    assert_equal 101, rows("agent_edits").length
  end

  def test_scheduled_maintenance_cleans_old_bodies
    first = create
    piece_id = @service.get(first.fetch("id")).fetch("pieces").first.fetch("piece_id")
    update(first, changes: [{ piece_id:, body: "更新" }])
    jobs = Object.new
    jobs.define_singleton_method(:repair) { { "repaired" => 0 } }
    api = WeblogAuthoring::LambdaApi.new(database: Object.new, draft_store: @store, draft_jobs: jobs, clock: -> { @now + (91 * 86_400) })
    response = api.call("source" => "aws.events", "detail-type" => "Scheduled Event")
    assert_equal 200, response.fetch(:statusCode)
    assert_empty rows("agent_edit_bodies")
    assert_equal 2, rows("agent_edits").length
  end

  def test_list_paginates_and_filters_without_worker
    ids = 57.times.map do |n|
      id = SecureRandom.uuid
      @store.create(id, SCOPE.merge("piece_id" => SecureRandom.uuid))
      db do |connection|
        metadata = JSON.parse(connection.get_first_value("SELECT metadata FROM articles WHERE id = ?", [id]))
        metadata["title"]["value"] = "Title #{n}"
        connection.execute("UPDATE articles SET metadata = ?, updated_at = ? WHERE id = ?", [JSON.generate(metadata), @now.iso8601(6), id])
      end
      id
    end
    publication = WeblogAuthoring::DraftPublication.new(store: @store) { flunk "list called worker" }
    listing = service(publication:)
    all = []
    cursor = nil
    loop do
      page = listing.list(cursor:)
      assert_operator page.fetch("drafts").length, :<=, 25
      all.concat(page.fetch("drafts").map { |draft| draft.fetch("id") })
      cursor = page.fetch("cursor")
      break unless cursor
    end
    assert_equal ids.sort, all
    assert_equal 11, listing.list(query: "TITLE 1").fetch("drafts").length
    ["", "bad", Base64.urlsafe_encode64('{}'), Base64.urlsafe_encode64('[1,2]')].each do |bad|
      assert_equal({ "field" => "cursor" }, assert_code("invalid_request") { listing.list(cursor: bad) }.details)
    end
  end

  def test_list_filtered_pages_do_not_skip_unreturned_matches
    55.times do |n|
      id = SecureRandom.uuid
      @store.create(id, SCOPE.merge("piece_id" => SecureRandom.uuid))
      db do |connection|
        metadata = JSON.parse(connection.get_first_value("SELECT metadata FROM articles WHERE id = ?", [id]))
        metadata["title"]["value"] = n.even? ? "match" : "other"
        connection.execute("UPDATE articles SET metadata = ?, updated_at = ? WHERE id = ?", [JSON.generate(metadata), (@now + n).iso8601(6), id])
      end
    end
    first = @service.list(query: "MATCH")
    second = @service.list(query: "MATCH", cursor: first.fetch("cursor"))
    assert_equal [25, 3], [first.fetch("drafts").length, second.fetch("drafts").length]
    assert_equal 28, (first.fetch("drafts") + second.fetch("drafts")).map { |draft| draft.fetch("id") }.uniq.length
    assert_nil second.fetch("cursor")
  end

  def test_remote_read_has_no_history_and_busy_is_agent_only
    first = create
    result = @publication.agent_content(@store.checkpoint_job(first.fetch("id")))
    @store.define_singleton_method(:read) { |*| raise "Remote history read" }
    client = Aws::Lambda::Client.new(stub_responses: true)
    client.stub_responses(:invoke, lambda { |context|
      assert_equal({ "operation" => "publication", "article_id" => first.fetch("id") }, JSON.parse(context.params.fetch(:payload)))
      { payload: JSON.generate(result) }
    })
    publication = WeblogAuthoring::DraftPublication.remote(store: @store, lambda_client: client, function_name: "worker")
    assert_equal "本文", service(publication:).get(first.fetch("id")).fetch("pieces").first.fetch("body")
    client.stub_responses(:invoke, "TooManyRequestsException")
    assert_code("busy") { service(publication:).get(first.fetch("id")) }
    assert_code("busy") { service(publication:).create(agent: @agent, request_id: "remote", title: "記事", body: "本文") }
    error = assert_raises(WeblogAuthoring::DraftStore::BusyError) { publication.working_content_hashes([first.fetch("id")]) }
    assert_equal [503, "公開版の復元に失敗しました。"], [error.status, error.message]
  end

  def test_invalid_inputs_and_token_scoped_requests
    [nil, "", " \n ", "　", 42].each { |body| assert_equal({ "field" => "body" }, assert_code("invalid_request") { create(body:) }.details) }
    assert_code("invalid_request") { create(date: "2026-12-28") }
    assert_code("invalid_request") { create(title: nil, date: "2026-02-30") }
    ["", "..", "a?b", "api/path", "llms.txt", "draft-editor/page"].each do |title|
      error = assert_code("invalid_title") { create(title:) }
      assert error.details.fetch("reason").is_a?(String)
    end
    first = create
    assert_code("invalid_request") { update(first) }
    other = WeblogAuthoring::AgentTokens::Principal.new(id: "token-b", name: "Agent B", scopes: [])
    second = @service.create(agent: other, request_id: "create-1", title: "記事", body: "別の本文")
    refute_equal first.fetch("id"), second.fetch("id")
  end

  def test_title_validation_on_updates_and_diary_noop
    first = create
    ["a?b", "api/path", "llms.txt", "draft-editor/page", "2026-12-28", "2026-99-99"].each do |title|
      error = assert_code("invalid_title") { update(first, title:) }
      assert_kind_of String, error.details.fetch("reason")
    end
    assert_equal "記事", @service.get(first.fetch("id")).fetch("title")
    %w[2026-12-28 2026-99-99].each do |title|
      error = assert_code("invalid_title") { create(request_id: title, title:) }
      assert_equal "日記は title ではなく date で作ってください。", error.details.fetch("reason")
    end
    diary = create(request_id: "diary", title: nil, date: "2026-12-28")
    2.times do
      result = update(diary, title: "2026-12-28")
      assert_equal diary.fetch("version"), result.fetch("version")
      assert_empty result.fetch("changed_piece_ids")
    end
    assert_code("title_not_editable") { update(diary, title: "別の題名") }
    publish(first.fetch("id"))
    assert_code("title_not_editable") { update(first, title: "別の題名") }
  end

  def test_published_title_duplicate_and_list_diary_heading_and_public_url
    first = create(title: "PublicRoute")
    publish(first.fetch("id"))
    error = assert_code("already_exists") { create(request_id: "duplicate", title: "PublicRoute") }
    assert_equal [409, { "id" => first.fetch("id") }], [error.status, error.details]
    assert_equal true, @service.get(first.fetch("id")).fetch("published")
    diary = create(request_id: "diary", title: nil, date: "2026-12-28")
    @store.append(diary.fetch("id"), SCOPE.merge("update_id" => "heading", "data" => "AAA=", "digest" => Digest::SHA256.hexdigest("\0\0"), "body_bytes" => 0,
      "metadata" => { "diary_heading" => { "value" => "Diary Heading", "expected_revision" => 0 } }))
    assert_equal([diary.fetch("id")], @service.list(query: "HEADING").fetch("drafts").map { |draft| draft.fetch("id") })
    # A working title can differ from its still-active public route.
    db do |connection|
      metadata = JSON.parse(connection.get_first_value("SELECT metadata FROM articles WHERE id = ?", [first.fetch("id")]))
      metadata["title"]["value"] = "変更中"
      connection.execute("UPDATE articles SET metadata = ? WHERE id = ?", [JSON.generate(metadata), first.fetch("id")])
    end
    page = @service.list(query: "/PUBLICroute")
    assert_equal([first.fetch("id")], page.fetch("drafts").map { |draft| draft.fetch("id") })
    assert_equal true, page.fetch("drafts").first.fetch("published")
  end

  def test_rate_limit_rejects_creation_and_update_structure_atomically
    first = create
    db do |connection|
      59.times do |n|
        connection.execute("INSERT INTO agent_edits (token_id, created_at, id, agent_name, tool, article_id, version_before, version_after, request_id) VALUES (?, ?, ?, ?, 'update', ?, 1, 2, ?)", [@agent.id, @now.iso8601(6), "edit-#{n}", @agent.name, first.fetch("id"), "request-#{n}"])
      end
    end
    assert_code("rate_limited") { create(request_id: "limited", title: "追加記事") }
    assert_code("rate_limited") { update(first, changes: [{ body: "追加" }], title: "変更", tags: ["タグ"]) }
    assert_equal 1, rows("articles").length
    assert_equal [1, "記事", []], @service.get(first.fetch("id")).values_at("version", "title", "tags")
    assert_equal 60, rows("agent_edits").length
    assert_empty rows("agent_edit_bodies")
  end

  def test_remote_create_sends_only_body_and_tags
    seed = @publication.agent_create(body: "本文", tags: ["タグ"])
    client = Aws::Lambda::Client.new(stub_responses: true)
    client.stub_responses(:invoke, lambda { |context|
      assert_equal({ "operation" => "agent_create", "body" => "本文", "tags" => ["タグ"] }, JSON.parse(context.params.fetch(:payload)))
      { payload: JSON.generate(seed) }
    })
    publication = WeblogAuthoring::DraftPublication.remote(store: @store, lambda_client: client, function_name: "worker")
    created = service(publication:).create(agent: @agent, request_id: "remote-create", body: "本文", title: "記事", tags: ["タグ"])
    assert_equal ["タグ"], @service.get(created.fetch("id")).fetch("tags")
  end

  private

  def service(publication: @publication)
    WeblogAuthoring::AgentDrafts.new(store: @store, publication:, clock: -> { @now })
  end

  def create(request_id: "create-1", title: "記事", date: nil, body: "本文", tags: [])
    @service.create(agent: @agent, request_id:, title:, date:, body:, tags:)
  end

  def update(created, request_id: "update-1", **changes)
    @service.update(agent: @agent, request_id:, id: created.fetch("id"), expected_version: created.fetch("version"), **changes)
  end

  def delete(id)
    job = @store.checkpoint_job(id)
    @store.delete_piece_draft(id, SCOPE.merge("head" => job.fetch("through"), "structure_revision" => job.dig("structure", "revision")))
  end

  def publish(id)
    prepared = @publication.prepare(id)
    accepted = @publication.accept(id, prepared.merge("request_id" => SecureRandom.uuid))
    @publication.complete(id, accepted.fetch("id")) { "published/article.html" }
  end

  def assert_code(code)
    error = assert_raises(Error) { yield }
    assert_equal code, error.code
    error
  end

  def db
    connection = SQLite3::Database.new(@path)
    connection.results_as_hash = true
    yield connection
  ensure
    connection&.close
  end

  def rows(table)
    db { |connection| connection.execute("SELECT * FROM #{table}") }
  end
end
