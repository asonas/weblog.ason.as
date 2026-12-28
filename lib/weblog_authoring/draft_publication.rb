# frozen_string_literal: true

require "open3"
require "date"
require "pathname"
require_relative "draft_store"
require_relative "names"

module WeblogAuthoring
  class DraftPublication
    # The editor shows these to the author, so they say what to change in the title.
    ROUTE_ERRORS = {
      "page name must be a string" => "タイトルを入力してください。",
      "page name must not be empty" => "タイトルを入力してください。",
      "page name must not be . or .." => "「.」や「..」だけのタイトルは使えません。",
      "page name contains a forbidden character" => "タイトルに ? # < > \\ と改行は使えません。",
      "page name contains a path segment" => "タイトルの「/」の前後を空にしたり、「.」「..」だけにしたりはできません。",
      "page name collides with a reserved route" => "このタイトルはシステムが使うURLと重なるため使えません。",
      "page name contains a control character" => "タイトルに制御文字は使えません。",
      "page name collides with document syntax" => "タイトルに「[[」「]]」を含めたり、「---」で始めたりはできません。",
      "invalid date" => "日記の日付が正しくありません。",
    }.freeze

    def self.remote(store:, lambda_client:, function_name:, invalidate_cache: false)
      invoke = lambda do |payload|
        response = lambda_client.invoke(function_name:, invocation_type: "RequestResponse", payload: JSON.generate(payload))
        raise DraftStore::Error.new("公開版の復元に失敗しました。", 503) if response.function_error
        JSON.parse(response.payload.read)
      rescue Aws::Lambda::Errors::TooManyRequestsException
        raise DraftStore::BusyError
      rescue Aws::Lambda::Errors::ServiceError
        raise DraftStore::Error.new("公開版の復元に失敗しました。", 503)
      end
      reconstruct_many = lambda do |jobs|
        invoke.call("operation" => "publication_batch", "article_ids" => jobs.map { |job| job.fetch("article_id") })
      end
      migrate_article = ->(job, diary) { invoke.call("operation" => "migration", "article_id" => job.fetch("article_id"), "diary" => diary) }
      edit_article = lambda do |job, request|
        invoke.call("operation" => "agent_edit", "article_id" => job.fetch("article_id"), "request" => request)
      end
      create_article = ->(body, tags) { invoke.call("operation" => "agent_create", "body" => body, "tags" => tags) }
      read_article = ->(job) { invoke.call("operation" => "publication", "article_id" => job.fetch("article_id")) }
      new(store:, reconstruct_many:, migrate_article:, edit_article:, create_article:, read_article:, invalidate_cache:) do |job|
        invoke.call("operation" => "publication", "article_id" => job.fetch("article_id"))
      end
    end

    def self.local(store:, invalidate_cache: false)
      root = File.expand_path("../..", __dir__)
      tsx = resolve_local_dependency(root, "node_modules/tsx/dist/cli.mjs")
      invoke = lambda do |job|
        output, error, status = Open3.capture3("node", tsx, File.join(root, "lambda/draft_worker/local.ts"), stdin_data: JSON.generate(job))
        raise DraftStore::Error.new("公開版の復元に失敗しました: #{error[0, 200]}", 503) unless status.success?
        JSON.parse(output)
      end
      migrate_article = ->(job, diary) { invoke.call(job.merge("operation" => "migration", "diary" => diary)) }
      edit_article = ->(job, request) { invoke.call(reconstruction_job(store, job.fetch("article_id")).merge("operation" => "agent_edit", "request" => request)) }
      create_article = ->(body, tags) { invoke.call("operation" => "agent_create", "body" => body, "tags" => tags) }
      read_article = ->(job) { invoke.call(reconstruction_job(store, job.fetch("article_id"))) }
      new(store:, migrate_article:, edit_article:, create_article:, read_article:, invalidate_cache:, &invoke)
    end

    def self.resolve_local_dependency(root, relative_path)
      Pathname(root).expand_path.ascend do |directory|
        candidate = directory.join(relative_path)
        return candidate.to_s if candidate.file?
      end
      File.join(root, relative_path)
    end

    def initialize(store:, reconstruct_many: nil, migrate_article: nil, edit_article: nil, create_article: nil, read_article: nil, invalidate_cache: false, &reconstruct)
      @store = store
      @reconstruct = reconstruct
      @reconstruct_many = reconstruct_many
      @migrate_article = migrate_article
      @edit_article = edit_article
      @create_article = create_article
      @read_article = read_article || reconstruct
      @invalidate_cache = invalidate_cache
    end

    def self.stable_agent_request(value)
      case value
      when Hash
        value.transform_keys(&:to_s).sort.to_h.transform_values { |item| stable_agent_request(item) }
      when Array
        value.map { |item| stable_agent_request(item) }
      else
        value
      end
    end

    def agent_edit(id, update_id:, expected_version:, changes:, title: nil, tags: nil, audit: nil)
      unless expected_version.is_a?(Integer) && expected_version >= 0
        raise DraftStore::AgentEditError.new("invalid_request", { "field" => "expected_version" })
      end
      unless title.nil?
        begin
          title = title.encode(Encoding::UTF_8) if title.is_a?(String) && title.valid_encoding?
        rescue EncodingError
          raise DraftStore::AgentEditError.new("invalid_request", { "field" => "title" })
        end
        unless title.is_a?(String) && title.valid_encoding? && !title.match?(/[[:cntrl:]]/) && !title.strip.empty? && title.bytesize <= 4096
          raise DraftStore::AgentEditError.new("invalid_request", { "field" => "title" })
        end
        title = title.strip
      end
      fingerprint = Digest::SHA256.hexdigest(JSON.generate(self.class.stable_agent_request({ "expected_version" => expected_version, "changes" => changes, "title" => title, "tags" => tags })))
      previous = @store.agent_edit_receipt(id, update_id, fingerprint)
      return previous if previous
      job = @store.checkpoint_job(id)
      unless job.fetch("through") == expected_version
        raise DraftStore::AgentEditError.new("version_conflict", { "version" => job.fetch("through") })
      end
      raise DraftStore::Error.new("下書きの更新を実行できません。", 503) unless @edit_article
      request = { "changes" => changes }
      request["tags"] = tags unless tags.nil?
      seed = @edit_article.call(job, request)
      unless seed.fetch("source_head") == expected_version
        raise DraftStore::AgentEditError.new("version_conflict", { "version" => @store.checkpoint_job(id).fetch("through") })
      end
      error = seed["error"]
      if error
        raise DraftStore::AgentEditError.new(error.fetch("code"), error.slice("change_index", "piece_id"))
      end
      @store.save_agent_edit(id, update_id:, expected_version:, fingerprint:, seed:, title:, audit:)
    rescue DraftStore::BusyError
      raise DraftStore::AgentEditError, "busy"
    rescue DraftStore::Error => error
      raise DraftStore::AgentEditError, "draft_not_found" if error.status == 404
      raise
    end

    def agent_content(job)
      @read_article.call(job)
    rescue DraftStore::BusyError
      raise DraftStore::AgentEditError, "busy"
    end

    def agent_create(body:, tags:)
      seed = @create_article.call(body, tags)
      raise DraftStore::AgentEditError, seed.fetch("error").fetch("code") if seed["error"]
      seed
    rescue DraftStore::BusyError
      raise DraftStore::AgentEditError, "busy"
    end

    def self.validated_route(title)
      route = WeblogAuthoring.validate_page_name(title)
      raise DraftStore::Error, "このURLはシステムが使用しています。" if route == "llms.txt" || %w[draft-editor draft-offline.js published sitemap.xml].include?(route.split("/").first)
      route
    rescue ArgumentError => error
      raise DraftStore::Error, ROUTE_ERRORS.fetch(error.message, error.message)
    end

    def migrate_article(id, request)
      unless request["protocol"] == 1 && request["generation"] == 1
        raise DraftStore::Error, "Unsupported migration protocol"
      end
      job = reconstruction_job(id)
      return @store.read(id, "format" => "pieces") if job["format"] == "pieces"
      raise DraftStore::Error.new("記事が更新されました。再読み込みしてください。", 409) unless request["head"] == job.fetch("through")
      raise DraftStore::Error.new("記事の移行を実行できません。", 503) unless @migrate_article
      title = job.dig("metadata", "title", "value")
      date = begin
        Date.iso8601(title).iso8601 if /\A\d{4}-\d{2}-\d{2}\z/.match?(title.to_s)
      rescue Date::Error
        nil
      end
      seed = @migrate_article.call(job, !date.nil? || job.dig("metadata", "page_type", "value") == "date")
      raise DraftStore::Error.new("記事が更新されました。再読み込みしてください。", 409) unless seed["source_head"] == job.fetch("through")
      if date
        seed["metadata_changes"] = { "page_type" => "date", "page_date" => date }.to_h do |key, value|
          [key, { "value" => value, "expected_revision" => job.fetch("metadata").fetch(key).fetch("revision") }]
        end
      end
      @store.convert_legacy_diary(id, job, seed)
    end

    def prepare(id)
      verified = verified_content(id)
      current = @store.published_snapshot(id)
      state = if current.nil?
                "draft"
              elsif current.fetch("content_hash") == verified.fetch("content_hash")
                "public"
              else
                "unpublished_changes"
              end
      { "protocol" => 1, "generation" => 1, "head" => verified.fetch("through"),
        "metadata_revisions" => verified.fetch("metadata_revisions"), "content_hash" => verified.fetch("content_hash"),
        "article_state" => state, "rename" => @store.rename_impact(id, verified.fetch("route")), }.merge(verified.slice("format", "structure_revision"))
    end

    # Listing must compare the same normalized content as publication, without
    # calculating a rename batch or accepting a publication.
    def working_content_hash(id)
      verified_content(id).slice("content_hash", "through")
    end

    def linked_article_publications(id, version_id, database:)
      snapshot = @store.published_snapshot(id)
      return [] unless snapshot && snapshot.fetch("id") == version_id
      metadata = snapshot.fetch("metadata")
      return [] unless metadata["page_type"] == "date" && metadata.dig("content", "format") == "pieces"
      names = metadata.fetch("content").fetch("pieces").flat_map { |piece| PieceMentions.names(piece.fetch("body")) }.uniq
      existing_routes = database.find_pages_by_routes(names).map(&:route)
      @store.linked_article_publications(snapshot, existing_routes:)
    end

    def working_content_hashes(ids)
      return ids.to_h { |id| [id, working_content_hash(id)] } unless @reconstruct_many
      # The remote worker loads the history directly from DSQL. Only the
      # metadata and head are needed here to verify its response.
      jobs = ids.map { |id| @store.checkpoint_job(id) }
      results = @reconstruct_many.call(jobs)
      raise DraftStore::Error.new("公開版の復元に失敗しました。", 503) unless results.is_a?(Array) && results.length == jobs.length
      jobs.zip(results).to_h { |job, result| [job.fetch("article_id"), verified_result(job, result).slice("content_hash", "through")] }
    end

    def accept(id, request)
      request = request.slice("protocol", "generation", "head", "metadata_revisions", "content_hash", "request_id", "rename", "format", "structure_revision")
      raise DraftStore::Error, "Invalid publication ID" unless request["request_id"].is_a?(String) && /\A[a-zA-Z0-9-]{1,80}\z/.match?(request["request_id"])
      fingerprint = Digest::SHA256.hexdigest(JSON.generate(request.sort.to_h))
      previous = @store.publication_receipt(id, request.fetch("request_id"), fingerprint)
      return previous if previous
      verified = verified_content(id)
      impact = @store.rename_impact(id, verified.fetch("route"))
      raise DraftStore::Error.new("名前変更の影響範囲を再確認してください。", 409) unless request["rename"] == impact
      batch_id = @store.stage_rename_versions(impact) if impact
      @store.accept_verified_publication(id, request, verified.merge("rename" => impact, "batch_id" => batch_id, "invalidate_cache" => @invalidate_cache))
    end

    def complete(id, version_id)
      job = @store.publication_job(id, version_id)
      return job if %w[completed superseded].include?(job.fetch("status"))
      members = @store.rename_members(version_id)
      unless members.empty?
        members.each do |member|
          next if member["html_key"]
          snapshot = @store.publication_snapshot(member.fetch("article_id"), member.fetch("version_id"))
          key = yield snapshot
          raise DraftStore::Error, "HTML placement was not acknowledged" unless key.is_a?(String) && !key.empty?
          @store.stage_rename_html(version_id, member.fetch("article_id"), key)
        end
        return @store.finish_rename(id, version_id)
      end
      snapshot = @store.publication_snapshot(id, version_id)
      key = yield snapshot
      raise DraftStore::Error, "HTML placement was not acknowledged" unless key.is_a?(String) && !key.empty?
      @store.finish_publication(id, version_id, key)
    rescue StandardError => error
      @store.fail_publication(id, version_id, error.message)
      raise
    end

    def self.reconstruction_job(store, id)
      job = store.checkpoint_job(id)
      cursor = job.fetch("expected_checkpoint")
      updates = []
      while cursor < job.fetch("through")
        page = store.read(id, { "cursor" => cursor.to_s, "through" => job.fetch("through").to_s, "format" => job.fetch("format", "legacy") })
        if page["checkpoint"] || page.fetch("cursor") <= cursor
          raise DraftStore::Error.new("保存履歴が整理されました。もう一度公開内容を確認してください。", 409)
        end
        updates.concat(page.fetch("updates"))
        cursor = page.fetch("cursor")
      end
      job.merge("updates" => updates)
    end

    private

    def verified_content(id)
      job = reconstruction_job(id)
      verified_result(job, @reconstruct.call(job))
    end

    def reconstruction_job(id)
      self.class.reconstruction_job(@store, id)
    end

    def verified_result(job, result)
      id = job.fetch("article_id")
      unless result.fetch("article_id") == id && result.fetch("protocol") == job.fetch("protocol") && result.fetch("generation") == job.fetch("generation") && result.fetch("through") == job.fetch("through")
        raise DraftStore::Error.new("復元した版が一致しません。", 409)
      end
      body = result.fetch("markdown").gsub("\r\n", "\n")
      metadata = job.fetch("metadata").transform_values { |field| field.fetch("value") }
      metadata["title"] = metadata.fetch("title").strip
      metadata.delete("diary_heading") unless metadata["page_type"] == "date" && !metadata["diary_heading"].to_s.empty?
      metadata["cover_image_url"] = nil unless metadata.fetch("cover_mode") == "explicit"
      structure = job["structure"]
      if job["format"] == "pieces"
        unless result["format"] == "pieces" && result["structure"] == structure && result["pieces"].is_a?(Array) && result["pieces"].map { |piece| piece["id"] } == structure.fetch("piece_ids")
          raise DraftStore::Error.new("かけらの構成が変更されました。もう一度確認してください。", 409)
        end
        metadata["content"] = { "format" => "pieces", "pieces" => result.fetch("pieces"), "tags" => structure.fetch("tags") }
        metadata["draft_head"] = job.fetch("through")
      end
      route = self.class.validated_route(DraftStore.working_route(metadata))
      raise DraftStore::Error, "日記の日付はYYYY-MM-DDで指定してください。" if metadata.fetch("page_type") == "date" && !WeblogAuthoring::DATE_NAME.match?(route)
      Date.iso8601(route) if metadata.fetch("page_type") == "date"
      hash = DraftPublications.content_hash(body, metadata)
      { "body" => body, "metadata" => metadata, "route" => route, "content_hash" => hash,
        "through" => job.fetch("through"), "metadata_revisions" => job.fetch("metadata").transform_values { |field| field.fetch("revision") }, }.merge(structure ? { "format" => "pieces", "structure_revision" => structure.fetch("revision") } : {})
    rescue ArgumentError => error
      raise DraftStore::Error, ROUTE_ERRORS.fetch(error.message, error.message)
    end
  end
end
