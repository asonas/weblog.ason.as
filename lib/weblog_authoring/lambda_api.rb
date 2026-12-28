# frozen_string_literal: true

require "base64"
require "cgi"
require "date"
require "digest"
require "json"
require "rack/utils"
require "securerandom"
require "time"
require "uri"
require "aws-sdk-s3"
require "aws-sdk-sqs"

require_relative "embed_metadata"
require_relative "image_inbox"
require_relative "inbox_thumbnail"
require_relative "image_upload"
require_relative "video_upload"
require_relative "video_library"
require_relative "inbox_sync"
require_relative "mobile_upload"
require_relative "models"
require_relative "home_timeline"
require_relative "diary_navigation"
require_relative "names"
require_relative "cover_image"
require_relative "atom_feed"
require_relative "search_index"
require_relative "draft_store"
require_relative "agent_tokens"
require_relative "draft_publisher"
require_relative "draft_jobs"
require_relative "draft_administration"
require_relative "published_article_reader"
require_relative "proofreading"
require_relative "writing_suggestions"
require_relative "mcp"
require_relative "authoring_mcp"
require_relative "agent_drafts"

module WeblogAuthoring
  class LambdaApi
    class InputError < StandardError
      attr_reader :code, :detail, :field, :status, :title

      def initialize(message, status: 422, field: nil, code: "invalid_request", title: "Invalid request")
        super(message)
        @status = status
        @field = field
        @code = code
        @title = title
        @detail = message
      end
    end

    JSON_HEADERS = { "content-type" => "application/json; charset=utf-8" }.freeze
    # robots.txtでクローラーに開けている。CloudFrontに5分持たせ、API GatewayとLambdaに届く数を抑える
    AGENTS_HEADERS = JSON_HEADERS.merge("cache-control" => "public, max-age=0, s-maxage=300").freeze
    PROBLEM_HEADERS = { "content-type" => "application/problem+json; charset=utf-8" }.freeze
    EMPTY_HASH = {}.freeze # steep:ignore UnannotatedEmptyCollection

    AUTH_COOKIE = "weblog_authoring_session"
    OAUTH_COOKIE = "weblog_authoring_oauth"
    SESSION_TTL = 7 * 24 * 60 * 60
    SESSION_ABSOLUTE_TTL = 30 * 24 * 60 * 60
    SESSION_RENEWAL_WINDOW = 24 * 60 * 60
    OAUTH_TTL = 10 * 60
    TOKYO_OFFSET = "+09:00"
    JAPANESE_WEEKDAYS = %w[日曜日 月曜日 火曜日 水曜日 木曜日 金曜日 土曜日].freeze
    DIARY_DATE_TAG = /\A(?:\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|\d{4}(?:0[1-9]|1[0-2])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))\z/
    RELATED_PAGE_LIMIT = 50
    EMBED_CACHE_TTL = 7 * 24 * 60 * 60
    EMBED_FALLBACK_CACHE_TTL = 5 * 60

    def initialize(database:, reader_database: nil, oauth: nil, session_codec: nil, redirect_uri: nil, frontend_url: nil,
                   allowed_github_user_id: nil, s3_client: nil, asset_bucket: nil, embed_fetcher: nil,
                   development_asset_bucket: nil, site_bucket: nil, search_queue_url: nil, sqs_client: nil, logger: $stderr,
                   search_index: nil, lambda_client: nil, inbox_sync_function_name: nil,
                   bluesky_oauth_function_name: nil, proofreader: nil, webmention_queue_url: nil,
                   webmention_publish_queue_url: nil, webmention_dead_letter_arn: nil,
                   webmention_queue_arn: nil, webmention_publish_dead_letter_arn: nil,
                   webmention_publish_queue_arn: nil, inbox_thumbnail: nil, draft_store: nil, draft_publication: nil, draft_publisher: nil, draft_jobs: nil, draft_outputs: nil, draft_webmentions: nil, public_cache_usage: nil, clock: Time.method(:now))
      @draft_store = draft_store
      @proofreader = proofreader
      @draft_publication = draft_publication
      @draft_publisher = draft_publisher
      @draft_jobs = draft_jobs
      @draft_outputs = draft_outputs
      @draft_webmentions = draft_webmentions
      @public_cache_usage = public_cache_usage
      @database = database
      @published_reader = reader_database
      @reader_database = reader_database || database
      @oauth = oauth
      @session_codec = session_codec
      @redirect_uri = redirect_uri
      @frontend_url = frontend_url
      @allowed_github_user_id = allowed_github_user_id
      @s3_client = s3_client
      @asset_bucket = asset_bucket
      @development_asset_bucket = development_asset_bucket
      @site_bucket = site_bucket
      @embed_fetcher = embed_fetcher
      @search_queue_url = search_queue_url
      @sqs_client = sqs_client
      @logger = logger
      @search_index = search_index
      @lambda_client = lambda_client
      @inbox_sync_function_name = inbox_sync_function_name
      @bluesky_oauth_function_name = bluesky_oauth_function_name
      @webmention_queue_url = webmention_queue_url
      @webmention_publish_queue_url = webmention_publish_queue_url
      @webmention_dead_letters = {
        "verification" => [webmention_dead_letter_arn, webmention_queue_arn],
        "publishing" => [webmention_publish_dead_letter_arn, webmention_publish_queue_arn],
      }
      @clock = clock
      @inbox_thumbnail = inbox_thumbnail
      @cold_start = true
    end

    def call(event)
      cache_control_response(event, dispatch(event))
    rescue DraftStore::Error => error
      cache_control_response(event, json_error(error.status, error.message))
    rescue MobileUpload::ValidationError => error
      cache_control_response(event, mobile_upload_problem_response(event, error))
    rescue InputError => error
      response = if mobile_upload_creation_event?(event)
                   mobile_upload_problem_response(event, error)
                 else
                   json_error(error.status, error.message, field: error.field)
                 end
      cache_control_response(event, response)
    rescue ConflictError => error
      cache_control_response(event, json_error(409, error.message))
    rescue MobileUpload::PairingUnavailable
      cache_control_response(event, json_error(410, "Pairing code is expired or already used"))
    rescue MobileUpload::PairingAttemptsExceeded
      cache_control_response(event, json_error(429, "Pairing exchange attempts exceeded"))
    rescue ArgumentError, TypeError => error
      cache_control_response(event, json_error(422, error.message))
    ensure
      @cold_start = false
    end

    def backfill_inbox_thumbnails(limit: 100)
      limit = Integer(limit)
      raise ArgumentError, "limit must be between 1 and 100" unless (1..100).cover?(limit)

      candidates = @database.list_inbox_items(source: "photo", kind: "photo").reject do |item|
        item.payload.fetch("preview_url", "").start_with?("/assets/inbox/thumbnails/")
      end
      converted = candidates.first(limit).count do |item|
        inbox_key = item.payload.fetch("inbox_key")
        thumbnail_url = "/#{inbox_thumbnail.create(key: inbox_key)}"
        @database.update_inbox_item_preview(item_id: item.id, inbox_key:, preview_url: thumbnail_url)
      end
      { "status" => "completed", "converted" => converted, "remaining" => candidates.length - converted }
    end

    private

    def dispatch(event)
      return run_scheduled_maintenance if event["source"] == "aws.events" && event["detail-type"] == "Scheduled Event"

      method = event.dig("requestContext", "http", "method").to_s
      path = event.fetch("rawPath", "")
      return authoring_mcp_response(event) if path == "/api/authoring/mcp"
      if path == "/api/mcp" || (method == "GET" && path == "/api/agents")
        store = @draft_store
        outputs = @draft_outputs
        site_url = @frontend_url
        return json_response(503, error: "Published articles are unavailable") unless store && outputs && site_url
        mcp = Mcp.new(store:, outputs:, site_url:)
        return mcp.call(event) unless path == "/api/agents"

        return { statusCode: 200, headers: AGENTS_HEADERS, body: JSON.generate(mcp.discovery) }
      end
      return proofreading_response(event) if method == "POST" && path == "/api/authoring/proofread"
      return writing_suggestions_response(event) if method == "POST" && path == "/api/authoring/suggestions"
      return draft_response(event, method, path) if path == "/api/authoring/drafts" || path.start_with?("/api/authoring/drafts/")
      return agent_tokens_response(event, method, path) if path == "/api/authoring/agent-tokens" || path.start_with?("/api/authoring/agent-tokens/")
      return agent_edits_response(event, method, path) if path == "/api/authoring/agent-edits" || path.start_with?("/api/authoring/agent-edits/")
      outputs = @draft_outputs
      if method == "GET" && path == "/feed.xml" && outputs
        return { statusCode: 200, headers: { "content-type" => "application/atom+xml; charset=utf-8", "cache-control" => "public, max-age=300, s-maxage=3600" }, body: outputs.feed }
      end
      return health_response if method == "GET" && path == "/health"
      return auth_session_response(event) if method == "GET" && path == "/api/auth/session"
      return github_login_response(event) if method == "GET" && path == "/api/auth/github"
      return github_callback_response(event) if method == "GET" && path == "/api/auth/github/callback"
      return logout_response(event) if method == "POST" && path == "/api/auth/logout"
      return upload_response(event) if method == "POST" && path == "/api/uploads"
      return issue_mobile_pairing_response(event) if method == "POST" && path == "/api/mobile/pairings"
      if method == "POST" && path == "/api/mobile/pairings/exchange"
        return exchange_mobile_pairing_response(event)
      end
      return mobile_devices_response(event) if method == "GET" && path == "/api/mobile/devices"
      return create_mobile_upload_response(event) if method == "POST" && path == "/api/mobile/uploads"
      if method == "POST" && %r{\A/api/mobile/uploads/[^/]+/complete\z}.match?(path)
        return complete_mobile_upload_response(event)
      end
      if method == "DELETE" && %r{\A/api/mobile/devices/[^/]+\z}.match?(path)
        return revoke_mobile_device_response(event)
      end
      return inbox_response(event) if method == "GET" && path == "/api/inbox"
      return webmentions_response(event) if method == "GET" && path == "/api/webmentions"
      if method == "PATCH" && %r{\A/api/authoring/webmentions/[^/]+\z}.match?(path)
        return moderate_webmention_response(event)
      end
      if method == "DELETE" && %r{\A/api/authoring/webmentions/[^/]+\z}.match?(path)
        return delete_webmention_response(event)
      end
      if method == "POST" && %r{\A/api/authoring/webmentions/[^/]+/reverify\z}.match?(path)
        return reverify_webmention_response(event)
      end
      if method == "POST" && %r{\A/api/authoring/webmention-deliveries/[^/]+/retry\z}.match?(path)
        return retry_webmention_delivery_response(event)
      end
      if method == "POST" && %r{\A/api/authoring/webmention-dead-letters/[^/]+/retry\z}.match?(path)
        return retry_webmention_dead_letters_response(event)
      end
      return adopt_inbox_response(event) if method == "POST" && path == "/api/inbox/adopt"
      return start_inbox_sync_response(event) if method == "POST" && path == "/api/inbox/sync"
      return bluesky_oauth_status_response(event) if method == "GET" && path == "/api/inbox/sources/bluesky/status"
      if method == "POST" && path == "/api/inbox/sources/bluesky/connect"
        return bluesky_oauth_connect_response(event)
      end
      if method == "POST" && path == "/api/inbox/sources/bluesky/refresh"
        return bluesky_oauth_refresh_response(event)
      end
      if method == "GET" && path == "/api/inbox/sources/bluesky/callback"
        return bluesky_oauth_callback_response(event)
      end
      if method == "DELETE" && path == "/api/inbox/sources/bluesky/connection"
        return bluesky_oauth_disconnect_response(event)
      end
      if method == "GET" && %r{\A/api/inbox/sync/[^/]+\z}.match?(path)
        return inbox_sync_status_response(event)
      end
      return search_response(event) if method == "GET" && path == "/api/search"
      return pages_response(event) if method == "GET" && path == "/api/pages"
      if method == "GET" && path == "/api/mentioned-by-days"
        store = @draft_store
        return json_response(503, error: "Draft store is unavailable") unless store
        query = event["queryStringParameters"] || {}
        return json_response(200, MentionedByDays.new(store:, database: @database).call(query.fetch("route", ""), before: query["before"]))
      end
      return tags_response(event) if method == "GET" && path == "/api/tags"
      return archive_response(event) if method == "GET" && path == "/api/archive"
      return page_names_response(event) if method == "GET" && path == "/api/page-names"
      return related_pages_response(event) if method == "GET" && path == "/api/related"
      return diary_navigation_response(event) if method == "GET" && path == "/api/diary-navigation"
      return embed_response(event) if method == "GET" && path == "/api/embed"
      return new_editor_response(event) if method == "GET" && path == "/api/editor/new"
      if method == "GET" && page_id_path?(path)
        id = event.dig("pathParameters", "id")
        page = @published_reader ? @reader_database.find(id) : ArticleDocument.from_published_version(@draft_store&.published_snapshot(id)) || @database.find(id)
        return page_response(page, event:)
      end
      return route_response(event) if method == "GET" && route_path?(path)
      return save_response(event, status: 201) if method == "POST" && path == "/api/authoring/pages"
      return rename_response(event) if method == "POST" && path == "/api/rename"
      if method == "PATCH" && authoring_page_id_path?(path)
        return save_response(event, page_id: event.dig("pathParameters", "id"))
      end

      store = @draft_store
      publisher = @draft_publisher
      if method == "GET" && store && publisher && !path.start_with?("/api/")
        route = URI::DEFAULT_PARSER.unescape(path.delete_prefix("/"))
        resolution = store.resolve_published_route(route)
        destination = resolution["redirect"]
        return { statusCode: 301, headers: { "location" => "/#{WeblogAuthoring.encoded_route(destination)}", "cache-control" => "no-cache" }, body: "" } if destination
        snapshot = resolution["snapshot"]
        if snapshot
          return { statusCode: 200, headers: { "content-type" => "text/html; charset=utf-8", "cache-control" => "no-store" }, body: publisher.read_with_webmentions(snapshot) }
        end
      end

      json_response(404, error: "Not Found")
    end

    def health_response
      @database.healthy?
      json_response(200, status: "ok")
    end

    def publish_feed
      body = AtomFeed.new(site_url: @frontend_url).render(@database.list_pages)
      s3_client.put_object(
        bucket: @site_bucket,
        key: "feed.xml",
        body:,
        content_type: "application/atom+xml; charset=utf-8",
        cache_control: "public, max-age=300"
      )
      { statusCode: 200, body: JSON.generate("status" => "published") }
    end

    def run_scheduled_maintenance
      jobs = @draft_jobs
      response = jobs ? json_response(200, jobs.repair) : publish_feed
      image_inbox.finalize unless @asset_bucket.nil?
      @database.cleanup_mobile_uploads if @database.respond_to?(:cleanup_mobile_uploads)
      @draft_store&.cleanup_agent_edit_bodies(now: @clock.call)
      response
    end

    def auth_session_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      can_edit = allowed_session?(session)
      response = json_response(
        200,
        "authenticated" => !session.nil?,
        "authentication_required" => true,
        "can_edit" => can_edit,
        "draft_authoring" => !@draft_store.nil?,
        "piece_authoring" => @draft_store&.pieces_enabled? || false,
        "login" => session&.fetch("login", nil),
        "csrf_token" => can_edit && session ? session.fetch("csrf_token", "").to_s : ""
      )
      renew_session(response, session) if can_edit && session
      response
    end

    def github_login_response(event)
      state = SecureRandom.urlsafe_base64(32)
      verifier = SecureRandom.urlsafe_base64(64)
      token = @session_codec.issue(
        kind: "oauth",
        attributes: {
          "state" => state,
          "verifier" => verifier,
          "return_to" => safe_return_to(event.dig("queryStringParameters", "return_to")),
        },
        ttl: OAUTH_TTL
      )
      redirect_response(
        @oauth.authorization_url(
          redirect_uri: @redirect_uri,
          state:,
          code_challenge: Base64.urlsafe_encode64(Digest::SHA256.digest(verifier), padding: false)
        ),
        cookie(OAUTH_COOKIE, token, max_age: OAUTH_TTL)
      )
    end

    def github_callback_response(event)
      oauth_session = read_cookie(event, OAUTH_COOKIE, kind: "oauth")
      supplied_state = event.dig("queryStringParameters", "state").to_s
      if oauth_session.nil? || !secure_equal?(oauth_session.fetch("state", ""), supplied_state)
        return oauth_failure_response(
          422, "ログインの確認に失敗しました",
          "ログインに時間がかかったか、別のタブで開き直した可能性があります。",
          retry_to: oauth_session&.fetch("return_to", "/")
        )
      end

      user = @oauth.authenticate(
        code: event.dig("queryStringParameters", "code").to_s,
        redirect_uri: @redirect_uri,
        code_verifier: oauth_session.fetch("verifier")
      )
      unless user.fetch("id") == @allowed_github_user_id
        return {
          statusCode: 403,
          headers: { "content-type" => "text/html; charset=utf-8" },
          body: <<~HTML,
            <!doctype html>
            <html lang="ja">
              <head><meta charset="utf-8"><title>ログインできませんでした</title></head>
              <body>
                <main>
                  <h1>このGitHubアカウントでは編集できません</h1>
                  <p><a href="/">トップページに戻る</a></p>
                </main>
              </body>
            </html>
          HTML
        }
      end

      session = @session_codec.issue(
        kind: "session",
        attributes: {
          "github_user_id" => user.fetch("id"),
          "login" => user.fetch("login"),
          "csrf_token" => SecureRandom.urlsafe_base64(32),
          "login_at" => @clock.call.iso8601,
        },
        ttl: SESSION_TTL
      )
      redirect_response(
        "#{@frontend_url}#{oauth_session.fetch("return_to")}",
        cookie(AUTH_COOKIE, session, max_age: SESSION_TTL),
        expired_cookie(OAUTH_COOKIE)
      )
    rescue GitHubOAuthError
      oauth_failure_response(
        502, "GitHubでログインできませんでした", "GitHubとの通信に失敗しました。しばらくしてからやり直してください。",
        retry_to: oauth_session&.fetch("return_to", "/")
      )
    end

    def oauth_failure_response(status, heading, detail, retry_to:)
      retry_href = CGI.escapeHTML("/api/auth/github?#{URI.encode_www_form(return_to: retry_to || "/")}")
      {
        statusCode: status,
        headers: { "content-type" => "text/html; charset=utf-8" },
        body: <<~HTML,
          <!doctype html>
          <html lang="ja">
            <head><meta charset="utf-8"><title>ログインできませんでした</title></head>
            <body>
              <main>
                <h1>#{heading}</h1>
                <p>#{detail}</p>
                <p><a href="#{retry_href}">ログインをやり直す</a></p>
                <p><a href="/">トップページに戻る</a></p>
              </main>
            </body>
          </html>
        HTML
      }
    end

    def logout_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      supplied = csrf_token_from(event)
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(session&.fetch("csrf_token", ""), supplied)

      redirect_response(@frontend_url, expired_cookie(AUTH_COOKIE))
    end

    def pages_response(event)
      timings = {} # @type var timings: Hash[String, Float]
      query = event.fetch("queryStringParameters", EMPTY_HASH) # @type var query: Hash[String, untyped]
      payload = page_window(query.to_h, timings:).merge("mode" => "home")
      body = measure(timings, "json") { JSON.generate(payload) }
      { statusCode: 200, headers: JSON_HEADERS.merge("server-timing" => server_timing(timings)), body: }
    end

    def page_window(query, timings: {})
      if query["kind"] == "timeline"
        begin
          window = measure(timings, "db") { HomeTimeline.new(@reader_database).window(query) }
        rescue ArgumentError => error
          raise InputError, error.message
        end
        window["pages"] = measure(timings, "summaries") { window.fetch("pages").map { |page| page_summary(page) } }
        return window
      end
      kind = query["kind"]
      raise InputError, "kindが不正です" unless kind.nil? || %w[diary article].include?(kind)
      before = decode_page_cursor(query["before"])
      after = decode_page_cursor(query["after"])
      before ||= month_boundary(query["month"]) if query["month"]
      raise InputError, "beforeとafterは同時に指定できません" if before && after

      pages = measure(timings, "db") { @reader_database.list_pages(limit: 31, before:, after:, kind:) }
      has_more = pages.length > 30
      pages = pages.first(30)
      {
        "pages" => measure(timings, "summaries") { pages.map { |page| page_summary(page) } },
        "newer_cursor" => pages.empty? ? nil : encode_page_cursor(pages.first, kind:),
        "older_cursor" => pages.empty? ? nil : encode_page_cursor(pages.last, kind:),
        "has_newer" => after ? has_more : newer_pages?(pages, before:, kind:),
        "has_older" => after ? older_pages?(pages, kind:) : has_more,
      }
    end

    def newer_pages?(pages, before:, kind:)
      return false if pages.empty? && before.nil?

      cursor = pages.empty? ? before : page_cursor(pages.first, kind:)
      @reader_database.list_pages(limit: 1, after: cursor, kind:).any?
    end

    def older_pages?(pages, kind:)
      return false if pages.empty?

      @reader_database.list_pages(limit: 1, before: page_cursor(pages.last, kind:), kind:).any?
    end

    def page_cursor(page, kind:)
      { timestamp: kind == "diary" ? page.created_at : page.updated_at, id: page.id }
    end

    def encode_page_cursor(page, kind:)
      cursor = page_cursor(page, kind:)
      Base64.urlsafe_encode64(JSON.generate([cursor.fetch(:timestamp).iso8601(9), page.id]), padding: false)
    end

    def decode_page_cursor(value)
      return nil if value.to_s.empty?

      updated_at, id = JSON.parse(Base64.urlsafe_decode64(value.to_s))
      raise InputError, "カーソルが不正です" unless updated_at.is_a?(String) && id.is_a?(String)
      { timestamp: Time.iso8601(updated_at), id: }
    rescue ArgumentError, JSON::ParserError
      raise InputError, "カーソルが不正です"
    end

    def month_boundary(value)
      match = /\A(\d{4})-(0[1-9]|1[0-2])\z/.match(value.to_s)
      raise InputError, "monthはYYYY-MM形式で指定してください" unless match
      date = Date.new(match[1].to_i, match[2].to_i, 1) >> 1
      { timestamp: Time.new(date.year, date.month, 1, 0, 0, 0, TOKYO_OFFSET), id: "" }
    end

    def tags_response(event)
      timings = {} # @type var timings: Hash[String, Float]
      pages = @reader_database.list_pages(timings:)
      tags = measure(timings, "tag_scan") { recent_tags(pages) }
      timed_json_response(event, timings, { "tags" => tags })
    end

    def archive_response(event)
      timings = {} # @type var timings: Hash[String, Float]
      pages = @reader_database.list_pages(timings:)
      archive = measure(timings, "archive_scan") { archive_years(pages) }
      timed_json_response(event, timings, { "archive" => archive })
    end

    def page_names_response(event)
      entries = WeblogAuthoring.page_name_entries(@reader_database.list_pages)
      conditional_json_response(
        event,
        "names" => entries.map { |entry| entry.fetch("name") },
        "entries" => entries
      )
    end

    def new_editor_response(event)
      return daily_editor_response(event) if event.dig("queryStringParameters", "template") == "daily"

      json_response(200, editor_json(title: "", name: "", body: ""))
    end

    def writing_suggestions_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required") unless session
      return json_response(403, error: "Editing is not allowed") unless allowed_session?(session)
      unless secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
        return json_response(403, error: "CSRF token mismatch")
      end
      payload = parse_json(event)
      json_response(200, WritingSuggestions.new(reader: @reader_database).call(
        text: payload["text"], article_id: payload["article_id"], piece_id: payload["piece_id"]))
    rescue Jev::Unavailable => error
      json_response(503, error: error.message)
    end

    def proofreading_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required") unless session
      return json_response(403, error: "Editing is not allowed") unless allowed_session?(session)
      unless secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
        return json_response(403, error: "CSRF token mismatch")
      end
      proofreader = @proofreader
      return json_response(503, error: "文章を確認できませんでした") unless proofreader
      json_response(200, proofreader.call(parse_json(event)["text"]))
    rescue Proofreading::Unavailable => error
      json_response(503, error: error.message)
    end

    def authoring_mcp_response(event)
      store = @draft_store
      publication = @draft_publication
      site_url = @frontend_url
      unless store && publication && site_url
        return { statusCode: 503, headers: JSON_HEADERS.merge("cache-control" => "private, no-store"), body: JSON.generate("error" => "Drafts are unavailable") }
      end

      AuthoringMcp.new(tokens: AgentTokens.new(store:), drafts: AgentDrafts.new(store:, publication:), site_url:, logger: @logger).call(event)
    end

    def author_session_error(event, method)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "ログインが切れました。GitHubでログインし直してください。") unless session
      return json_response(403, error: "このGitHubアカウントには編集の権限がありません。") unless allowed_session?(session)
      if method != "GET" && !secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
        return json_response(403, error: "ログインの確認が古くなりました。GitHubでログインし直してください。")
      end
      nil
    end

    def agent_tokens_response(event, method, path)
      error = author_session_error(event, method)
      return error if error
      store = @draft_store
      return json_response(503, error: "トークンの管理は有効になっていません。") unless store

      tokens = AgentTokens.new(store:)
      if path == "/api/authoring/agent-tokens"
        return json_response(200, "agent_tokens" => tokens.list) if method == "GET"
        if method == "POST"
          payload = parse_json(event)
          return json_response(201, tokens.issue(name: payload["name"], scopes: payload["scopes"], expires_in_days: payload.fetch("expires_in_days", 90)))
        end
      end
      match = %r{\A/api/authoring/agent-tokens/([^/]+)\z}.match(path)
      return json_response(200, "revoked" => true) if method == "DELETE" && match && tokens.revoke(match[1].to_s)

      json_response(404, error: "Not Found")
    rescue AgentTokens::ValidationError => error
      json_response(422, error: error.message, field: error.field)
    end

    def agent_edits_response(event, method, path)
      error = author_session_error(event, "GET")
      return error if error
      store = @draft_store
      return json_response(503, error: "編集記録は有効になっていません。") unless store
      return json_response(404, error: "Not Found") unless method == "GET"
      if path == "/api/authoring/agent-edits"
        query = event.fetch("queryStringParameters", nil) || {}
        return json_response(200, store.agent_edits(article_id: query["article_id"], cursor: query["cursor"]))
      end
      match = %r{\A/api/authoring/agent-edits/([^/]+)\z}.match(path)
      edit = store.agent_edit(match[1].to_s) if match
      edit ? json_response(200, edit) : json_response(404, error: "Not Found")
    end

    def draft_response(event, method, path)
      store = @draft_store
      return json_response(404, error: "Not Found") unless store
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "ログインが切れました。GitHubでログインし直してください。") unless session
      return json_response(403, error: "このGitHubアカウントには編集の権限がありません。") unless allowed_session?(session)
      if method != "GET" && !secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
        return json_response(403, error: "ログインの確認が古くなりました。GitHubでログインし直してください。")
      end
      if path == "/api/authoring/drafts/cache-usage"
        return json_response(503, error: "キャッシュ使用数の確認は有効になっていません。") unless @public_cache_usage
        return json_response(404, error: "Not Found") unless %w[GET POST].include?(method)
        begin
          usage = method == "POST" ? @public_cache_usage.update : @public_cache_usage.read
          return json_response(200, usage.except("batches"))
        rescue Aws::CloudFront::Errors::ServiceError, Aws::S3::Errors::ServiceError
          return json_response(503, error: "使用数を取得できませんでした。前回の確認結果をご利用ください。")
        end
      end
      if path == "/api/authoring/drafts" || path == "/api/authoring/drafts/daily"
        service = @draft_publication
        return json_response(404, error: "Not Found") unless service
        administration = DraftAdministration.new(store:, publication: service, database: @database)
        if method == "GET" && path == "/api/authoring/drafts"
          query = event["queryStringParameters"] || {}
          return json_response(200, administration.list(query: query.fetch("q", ""), cursor: query.fetch("cursor", "")))
        elsif method == "POST" && path == "/api/authoring/drafts/daily"
          return json_response(200, administration.daily(parse_json(event)["date"]))
        end
        return json_response(404, error: "Not Found")
      end
      migration = %r{\A/api/authoring/drafts/([^/]+)/migration\z}.match(path)
      if migration && method == "POST"
        service = @draft_publication
        return json_response(503, error: "記事の移行を実行できません。") unless service
        return json_response(200, service.migrate_article(migration[1].to_s, parse_json(event)))
      end
      structure = %r{\A/api/authoring/drafts/([^/]+)/structure\z}.match(path)
      if structure && method == "PATCH"
        return json_response(200, store.update_structure(structure[1].to_s, parse_json(event)))
      end
      mentions = %r{\A/api/authoring/drafts/([^/]+)/webmentions\z}.match(path)
      if mentions
        sender = @draft_webmentions
        return json_response(503, error: "Webmentionの送信は停止中です。") unless sender
        id = mentions[1].to_s
        return json_response(200, sender.status(id)) if method == "GET"
        return json_response(202, sender.send_new(id, parse_json(event)["version_id"])) if method == "POST"
        return json_response(404, error: "Not Found")
      end
      publication = %r{\A/api/authoring/drafts/([^/]+)/publications(?:/([^/]+)(?:/(run))?)?\z}.match(path)
      return draft_publication_response(event, method, store, publication) if publication

      match = %r{\A/api/authoring/drafts/([^/]+)(?:/(uploads)(?:/([^/]+)(?:(?:/(chunks)/(\d+))|(?:/(commit)))?)?)?\z}.match(path)
      return json_response(404, error: "Not Found") unless match
      return draft_upload_response(event, method, store, match) if match[2] == "uploads"

      id = match[1].to_s
      payload = if method == "PUT"
                  store.create(id, parse_json(event))
                elsif method == "GET"
                  store.read(id, event["queryStringParameters"] || {})
                elsif method == "DELETE"
                  store.delete_piece_draft(id, parse_json(event))
                else
                  return json_response(404, error: "Not Found")
                end
      json_response(200, payload)
    end

    def draft_publication_response(event, method, store, match)
      service = @draft_publication
      publisher = @draft_publisher
      return json_response(404, error: "Not Found") unless service && publisher
      id = match[1].to_s
      version_id, action = match.captures.drop(1)
      if method == "POST" && version_id.nil?
        accepted = service.accept(id, parse_json(event))
        begin
          job = @draft_jobs&.run(id, accepted.fetch("id"))
          accepted["dispatch"] = job.fetch("dispatch") if job && job["dispatch"]
        rescue StandardError => error
          warn JSON.generate("event" => "draft_publication_dispatch_failed", "article_id" => id, "version_id" => accepted.fetch("id"), "error" => error.class.name)
        end
        json_response(202, accepted)
      elsif method == "POST" && version_id == "prepare" && action.nil?
        json_response(200, service.prepare(id))
      elsif method == "POST" && action == "run" && version_id
        jobs = @draft_jobs
        json_response(200, jobs ? jobs.run(id, version_id, retry_now: true) : publisher.run(id, version_id))
      elsif method == "GET" && version_id && action.nil?
        job = store.publication_job(id, version_id).merge("stages" => store.publication_stages(id, version_id))
        dispatch_id = event.dig("queryStringParameters", "dispatch_id")
        job["dispatch"] = store.publication_dispatch(id, version_id, dispatch_id) if dispatch_id
        json_response(200, job)
      else
        json_response(404, error: "Not Found")
      end
    end

    def draft_upload_response(event, method, store, match)
      id = match[1].to_s
      update_id, chunks, position, commit = match.captures.drop(2)
      payload = if method == "POST" && update_id.nil?
                  store.begin_upload(id, parse_json(event))
                elsif method == "PUT" && update_id && chunks == "chunks"
                  store.upload_chunk(id, update_id, position.to_s, parse_json(event))
                elsif method == "POST" && update_id && commit == "commit"
                  store.commit_upload(id, update_id, parse_json(event))
                else
                  return json_response(404, error: "Not Found")
                end
      json_response(200, payload)
    end

    def daily_editor_response(event)
      date = Time.now.getlocal(TOKYO_OFFSET).to_date # steep:ignore ArgumentTypeMismatch
      title = date.iso8601
      page = @reader_database.find_route(title)
      return page_response(page, event:) unless page.nil?

      links = [
        JAPANESE_WEEKDAYS.fetch(date.wday),
        date.strftime("%Y%m"),
        date.strftime("%m%d"),
        "日記",
      ].map { |name| "[[#{name}]]" }.join(" ")
      json_response(200, editor_json(title:, name: title, body: links))
    end

    def save_response(event, page_id: nil, status: 200)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to edit") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      expected_csrf_token = session.fetch("csrf_token", "")
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(expected_csrf_token, csrf_token_from(event))
      return json_response(404, error: "Page not found") if page_id && @database.find(page_id).nil?

      page = @database.save(save_request(parse_json(event), page_id:))
      notify_search_index
      json_response(status, saved_page_json(page))
    end

    def rename_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to edit") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))

      payload = parse_json(event)
      page_id = optional_string(payload, "page_id")
      name = optional_string(payload, "name")
      raise InputError.new("page_id is required", field: "page_id") if page_id.nil?
      raise InputError.new("name is required", field: "name") if name.nil?
      body = payload["body"]
      raise InputError.new("body must be a string", field: "body") unless body.is_a?(String)
      return json_response(404, error: "Page not found") if @database.find(page_id).nil?

      page = @database.rename(
        page_id, name, body:,
        expected_updated_at: parse_time(optional_string(payload, "expected_updated_at"), "expected_updated_at")
      )
      notify_search_index
      json_response(200, saved_page_json(page))
    end

    def notify_search_index
      return if @search_queue_url.nil? || @sqs_client.nil?

      @sqs_client.send_message(
        queue_url: @search_queue_url,
        message_body: JSON.generate("reason" => "page_saved"),
        message_group_id: "search-index",
        message_deduplication_id: "search-index"
      )
    rescue Aws::SQS::Errors::ServiceError => error
      @logger.puts(JSON.generate(
        "level" => "warn",
        "event" => "search_index_notification_failed",
        "error" => error.class.name,
        "message" => error.message
      ))
    end

    def upload_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to upload") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      expected_csrf_token = session.fetch("csrf_token", "")
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(expected_csrf_token, csrf_token_from(event))

      payload = parse_json(event)
      if payload["action"] == "register_video"
        item = VideoLibrary.new(database: @database, s3_client:, bucket: @asset_bucket).register(payload)
        return json_response(200, "item" => item)
      end
      if payload["content_type"] == "video/mp4" && payload["inbox_date"].nil?
        return json_response(200, VideoUpload.new(s3_client:, bucket: @asset_bucket, clock: @clock).create(size: payload["size"]))
      end
      upload = ImageUpload.new(
        database: @database,
        s3_client:,
        bucket: @asset_bucket,
        clock: @clock
      ).create(
        content_type: payload["content_type"],
        size: payload["size"],
        inbox_date: payload["inbox_date"], width: payload["width"], height: payload["height"]
      )
      json_response(200, upload)
    end

    def issue_mobile_pairing_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to pair a device") if session.nil?
      return json_response(403, error: "Pairing is not allowed for this GitHub account") unless allowed_session?(session)
      expected_csrf_token = session.fetch("csrf_token", "")
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(expected_csrf_token, csrf_token_from(event))

      json_response(201, mobile_upload.issue_pairing)
    end

    def exchange_mobile_pairing_response(event)
      payload = parse_json(event)
      code = optional_string(payload, "code")
      device_name = optional_string(payload, "device_name")
      raise InputError.new("code is required", field: "code") if code.nil?
      raise InputError.new("device_name is required", field: "device_name") if device_name.nil?

      json_response(201, mobile_upload.exchange_pairing(code:, device_name:))
    end

    def mobile_upload
      MobileUpload.new(
        database: @database,
        s3_client:,
        bucket: @asset_bucket,
        development_bucket: @development_asset_bucket,
        thumbnailer: inbox_thumbnail,
        clock: @clock
      )
    end

    def create_mobile_upload_response(event)
      token = bearer_token(event)
      return json_response(401, error: "A valid device token is required") if token.nil?

      result = mobile_upload.create_upload(token:, payload: parse_json(event))
      return json_response(401, error: "A valid device token is required") if result.nil?

      upload, created = result
      json_response(created ? 201 : 200, upload)
    end

    def bearer_token(event)
      headers = event.fetch("headers", EMPTY_HASH) # @type var headers: Hash[String, untyped]
      authorization = headers.to_h.find { |key, _value| key.to_s.downcase == "authorization" }&.last.to_s
      match = /\ABearer ([^\s]+)\z/.match(authorization)
      match&.captures&.first
    end

    def complete_mobile_upload_response(event)
      token = bearer_token(event)
      return json_response(401, error: "A valid device token is required") if token.nil?

      upload_id = event.dig("pathParameters", "upload_id").to_s
      result = mobile_upload.complete_upload(token:, upload_id:)
      return json_response(401, error: "A valid device token is required") if result.nil?

      item, created = result
      json_response(created ? 201 : 200, "item" => inbox_item_json(item))
    end

    def revoke_mobile_device_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to revoke a device") if session.nil?
      return json_response(403, error: "Revocation is not allowed for this GitHub account") unless allowed_session?(session)
      expected_csrf_token = session.fetch("csrf_token", "")
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(expected_csrf_token, csrf_token_from(event))

      revoked = mobile_upload.revoke_device(device_id: event.dig("pathParameters", "device_id").to_s)
      revoked ? json_response(200, "revoked" => true) : json_response(404, error: "Device not found")
    end

    def mobile_devices_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to view devices") if session.nil?
      return json_response(403, error: "Device access is not allowed for this GitHub account") unless allowed_session?(session)

      json_response(200, "devices" => mobile_upload.devices)
    end

    def inbox_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to view the inbox") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)

      query = event.fetch("queryStringParameters", EMPTY_HASH).to_h # @type var query: Hash[String, untyped]
      items = @database.list_inbox_items(source: optional_query(query, "source"), kind: optional_query(query, "kind"))
      usages = @database.list_inbox_item_usages.group_by(&:item_id)
      empty_usages = [] # @type var empty_usages: Array[InboxItemUsage]
      result = items.map { |item| inbox_item_json(item, usages: usages.fetch(item.id, empty_usages)) }
      if [nil, "video"].include?(optional_query(query, "source")) && [nil, "video"].include?(optional_query(query, "kind"))
        result.concat(@database.list_video_materials)
      end
      json_response(200, "items" => result)
    end

    def webmentions_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to view Webmentions") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)

      query = event.fetch("queryStringParameters", EMPTY_HASH).to_h # @type var query: Hash[String, untyped]
      mentions = @database.list_webmentions(
        moderation_status: optional_query(query, "moderation_status"),
        verification_status: optional_query(query, "verification_status")
      )
      json_response(
        200, "mentions" => mentions, "failures" => @database.list_webmention_failures,
        "delivery_failures" => @database.list_webmention_delivery_failures
      )
    end

    def moderate_webmention_response(event)
      session = editable_session(event, action: "moderate Webmentions")
      return session if session.is_a?(Hash) && session.key?(:statusCode)

      payload = parse_json(event)
      decision = optional_string(payload, "decision")
      raise InputError.new("decision is required", field: "decision") if decision.nil?

      id = event.dig("pathParameters", "id").to_s
      mention = @database.moderate_webmention(id:, decision:)
      json_response(200, "mention" => mention)
    rescue KeyError
      json_response(404, error: "Webmention was not found")
    end

    def delete_webmention_response(event)
      session = editable_session(event, action: "delete Webmentions")
      return session if session.is_a?(Hash) && session.key?(:statusCode)

      id = event.dig("pathParameters", "id").to_s
      @database.delete_webmention(id:)
      json_response(200, "deleted" => true)
    rescue KeyError
      json_response(404, error: "Webmention was not found")
    end

    def reverify_webmention_response(event)
      session = editable_session(event, action: "reverify Webmentions")
      return session if session.is_a?(Hash) && session.key?(:statusCode)

      id = event.dig("pathParameters", "id").to_s
      mention = @database.webmention_reverification(id)
      return json_response(404, error: "Webmention was not found") unless mention

      job_id = SecureRandom.uuid
      source = mention.fetch("source")
      target = mention.fetch("target")
      @sqs_client.send_message(
        queue_url: @webmention_queue_url,
        message_body: JSON.generate(
          "job_id" => job_id, "source" => source, "target" => target,
          "target_page_id" => mention.fetch("target_page_id"), "received_at" => @clock.call.iso8601
        ),
        message_group_id: Digest::SHA256.hexdigest("#{source}\0#{target}"),
        message_deduplication_id: job_id
      )
      json_response(202, "status" => "queued")
    end

    def retry_webmention_delivery_response(event)
      session = editable_session(event, action: "retry Webmention deliveries")
      return session if session.is_a?(Hash) && session.key?(:statusCode)

      id = event.dig("pathParameters", "id").to_s
      delivery = @database.webmention_delivery_retry(id)
      return json_response(404, error: "Webmention delivery was not found") unless delivery

      retry_id = SecureRandom.uuid
      source = delivery.fetch("source")
      target = delivery.fetch("target")
      @sqs_client.send_message(
        queue_url: @webmention_queue_url,
        message_body: JSON.generate(delivery.merge("type" => "deliver")),
        message_group_id: Digest::SHA256.hexdigest("#{source}\0#{target}"),
        message_deduplication_id: retry_id
      )
      json_response(202, "status" => "queued")
    end

    def retry_webmention_dead_letters_response(event)
      session = editable_session(event, action: "retry Webmention dead letters")
      return session if session.is_a?(Hash) && session.key?(:statusCode)

      kind = event.dig("pathParameters", "kind").to_s
      source_arn, destination_arn = @webmention_dead_letters.fetch(kind) do
        return json_response(404, error: "Webmention dead-letter queue was not found")
      end
      return json_response(503, error: "Webmention dead-letter retry is unavailable") unless source_arn && destination_arn

      result = @sqs_client.start_message_move_task(source_arn:, destination_arn:)
      json_response(202, "status" => "started", "task_handle" => result.task_handle)
    end

    def editable_session(event, action:)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to #{action}") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))

      session
    end

    def start_inbox_sync_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to sync the inbox") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      expected_csrf_token = session.fetch("csrf_token", "")
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(expected_csrf_token, csrf_token_from(event))

      sources = InboxSync.sources(parse_json(event)["sources"])
      run_id = SecureRandom.uuid.delete("-")
      queued = @database.queue_inbox_sync_run(run_id:, trigger: "manual", queued_at: @clock.call, sources:)
      return json_response(409, error: "Selected inbox sources are already running") unless queued

      lambda_client.invoke(
        function_name: @inbox_sync_function_name,
        invocation_type: "Event",
        payload: JSON.generate("type" => "inbox_sync", "trigger" => "manual", "run_id" => run_id, "sources" => sources)
      )
      json_response(202, "run_id" => run_id, "status" => "queued", "sources" => sources)
    end

    def inbox_sync_status_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to view inbox sync status") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)

      run_id = event.dig("pathParameters", "run_id").to_s
      run = @database.inbox_sync_run(run_id:)
      run ? json_response(200, run) : json_response(404, error: "Inbox sync run was not found")
    end

    def bluesky_oauth_status_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to view Bluesky status") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)

      json_response(200, invoke_bluesky_oauth("action" => "status"))
    end

    def bluesky_oauth_connect_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to connect Bluesky") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      valid_csrf = secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
      return json_response(403, error: "CSRF token mismatch") unless valid_csrf

      json_response(200, invoke_bluesky_oauth("action" => "connect"))
    end

    def bluesky_oauth_refresh_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to refresh Bluesky") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      valid_csrf = secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
      return json_response(403, error: "CSRF token mismatch") unless valid_csrf

      json_response(200, invoke_bluesky_oauth("action" => "refresh"))
    end

    def bluesky_oauth_callback_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to connect Bluesky") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)

      parameters = event.fetch("queryStringParameters", EMPTY_HASH) # @type var parameters: Hash[String, untyped]
      query = URI.encode_www_form(parameters.to_h)
      invoke_bluesky_oauth("action" => "callback", "query" => query)
      redirect_response("#{@frontend_url}/?bluesky=connected")
    end

    def bluesky_oauth_disconnect_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to disconnect Bluesky") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      valid_csrf = secure_equal?(session.fetch("csrf_token", ""), csrf_token_from(event))
      return json_response(403, error: "CSRF token mismatch") unless valid_csrf

      json_response(200, invoke_bluesky_oauth("action" => "disconnect"))
    end

    def invoke_bluesky_oauth(payload)
      response = lambda_client.invoke(
        function_name: @bluesky_oauth_function_name,
        invocation_type: "RequestResponse",
        payload: JSON.generate(payload)
      )
      raise "Bluesky OAuth Lambda failed" unless response.function_error.nil?

      body = response.payload.respond_to?(:read) ? response.payload.read : response.payload.to_s
      JSON.parse(body)
    end

    def search_response(event)
      query = event.fetch("queryStringParameters", EMPTY_HASH).to_h # @type var query: Hash[String, untyped]
      text = query.fetch("q", "").to_s.strip
      limit = Integer(query.fetch("limit", "10").to_s, 10)
      return search_error_response(422, "limit must be between 1 and 20", field: "limit") unless (1..20).cover?(limit)

      return search_json_response(200, "results" => []) if text.empty?

      started_at = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      result = search_index.search(query: text, limit:)
      duration_ms = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started_at) * 1000
      @logger.puts(JSON.generate(
        "event" => "search_completed",
        "duration_ms" => duration_ms.round(1),
        "index_age_seconds" => [(@clock.call - Time.iso8601(result.generated_at)).round, 0].max,
        "result_count" => result.results.length
      ))
      results = result.results
      search_json_response(200, "results" => results)
    rescue ArgumentError
      search_error_response(422, "limit must be between 1 and 20", field: "limit")
    rescue SearchIndex::Unavailable
      search_error_response(503, "Search is temporarily unavailable")
    end

    def search_json_response(status, payload)
      response = json_response(status, payload)
      response[:headers] = response.fetch(:headers).merge("cache-control" => "private, no-store")
      response
    end

    def search_error_response(status, message, field: nil)
      response = json_error(status, message, field:)
      response[:headers] = response.fetch(:headers).merge("cache-control" => "private, no-store")
      response
    end

    def adopt_inbox_response(event)
      session = read_cookie(event, AUTH_COOKIE, kind: "session")
      return json_response(401, error: "GitHub login is required to use the inbox") if session.nil?
      return json_response(403, error: "Editing is not allowed for this GitHub account") unless allowed_session?(session)
      expected_csrf_token = session.fetch("csrf_token", "")
      return json_response(403, error: "CSRF token mismatch") unless secure_equal?(expected_csrf_token, csrf_token_from(event))

      item_id = optional_string(parse_json(event), "item_id")
      raise InputError.new("item_id is required", field: "item_id") if item_id.nil?
      json_response(200, image_inbox.prepare(item_id:))
    end

    def image_inbox
      ImageInbox.new(s3_client:, bucket: @asset_bucket, database: @database)
    end

    def inbox_item_json(item, usages: [])
      {
        "id" => item.id,
        "source" => item.source,
        "kind" => item.kind,
        "source_id" => item.source_id,
        "occurred_at" => item.occurred_at.iso8601,
        "ingested_at" => item.ingested_at.iso8601,
        "expires_at" => item.expires_at.iso8601,
        "payload" => item.payload,
        "used_in_pages" => usages.map { |usage| { "id" => usage.page_id, "route" => usage.page_route } },
      }
    end

    def optional_query(query, key)
      value = query[key].to_s
      value.empty? ? nil : value
    end

    def page_response(page, event:)
      return json_response(404, error: "Page not found") if page.nil?

      conditional_json_response(event, editor_json(page:))
    end

    def diary_navigation_response(event)
      route = event.dig("queryStringParameters", "route").to_s
      conditional_json_response(event, DiaryNavigation.new(@reader_database).neighbors(route))
    end

    def related_pages_response(event)
      timings = {} # @type var timings: Hash[String, Float]
      query = event.fetch("queryStringParameters", EMPTY_HASH).to_h # @type var query: Hash[String, untyped]
      # @type var page: ArticleDocument?
      page = query["excluding_id"].to_s.empty? ? nil : @reader_database.find(query["excluding_id"], timings:)
      result = related_page_result(
        query.fetch("route", ""),
        page&.body || query.fetch("body", ""),
        excluding_id: page&.id,
        offset: Integer(query.fetch("offset", 0)),
        timings:
      )
      timed_json_response(event, timings, result)
    rescue ArgumentError
      timed_json_response(event, timings, { "error" => "Invalid offset" }, status: 422)
    end

    def embed_response(event)
      url = event.dig("queryStringParameters", "url").to_s
      raise InputError.new("url is required", field: "url") if url.empty?

      json_response(200, embed_metadata(url))
    rescue EmbedMetadataFetcher::UnsafeUrlError => error
      json_response(422, error: error.message)
    end

    def embed_metadata(url)
      # @type var key: String
      key = "assets/embed-cache/#{Digest::SHA256.hexdigest(url)}.json"
      cached = read_embed_cache(key, url)
      return cached unless cached.nil?

      metadata = @embed_fetcher.fetch(url)
      write_embed_cache(key, metadata.merge("fetched_at" => @clock.call.iso8601))
    rescue EmbedMetadataFetcher::FetchError
      fallback = {
        "url" => url,
        "canonical_url" => url,
        "title" => URI.parse(url).host || url,
        "description" => nil,
        "image_url" => nil,
        "site_name" => URI.parse(url).host,
        "status" => "fallback",
        "fetched_at" => @clock.call.iso8601,
      }
      write_embed_cache(key, fallback)
    end

    def read_embed_cache(key, url)
      object = s3_client.get_object(bucket: @asset_bucket, key:)
      metadata = JSON.parse(object.body.read)
      return nil unless metadata["url"] == url
      return nil if EmbedMetadataFetcher::SPEAKER_DECK_URL.match?(url) && metadata["status"] == "ready" && !metadata.key?("speakerdeck")

      fetched_at = Time.iso8601(metadata.fetch("fetched_at"))
      ttl = metadata["status"] == "fallback" ? EMBED_FALLBACK_CACHE_TTL : EMBED_CACHE_TTL
      @clock.call - fetched_at <= ttl ? metadata : nil
    rescue Aws::S3::Errors::NoSuchKey, Aws::S3::Errors::NotFound, JSON::ParserError, KeyError, ArgumentError
      nil
    end

    def write_embed_cache(key, metadata)
      s3_client.put_object(
        bucket: @asset_bucket,
        key:,
        body: JSON.generate(metadata),
        content_type: "application/json; charset=utf-8"
      )
      metadata
    end

    def s3_client
      @s3_client = resolve_dependency(@s3_client)
    end

    def inbox_thumbnail
      @inbox_thumbnail ||= InboxThumbnail.new(s3_client:, bucket: @asset_bucket)
    end

    def lambda_client
      @lambda_client = resolve_dependency(@lambda_client)
    end

    def search_index
      return @draft_outputs if @draft_outputs
      @search_index = resolve_dependency(@search_index)
    end

    def resolve_dependency(dependency)
      dependency.respond_to?(:call) ? dependency.call : dependency
    end

    def route_response(event)
      route = event.dig("pathParameters", "route").to_s
      route = URI.decode_www_form_component(route)
      route = WeblogAuthoring.validate_page_name(route)
      resolution = @draft_store&.resolve_published_route(route) || {}
      destination = resolution["redirect"]
      return { statusCode: 301, headers: { "location" => "/api/routes/#{WeblogAuthoring.encoded_route(destination)}", "cache-control" => "no-cache" }, body: "" } if destination
      page = ArticleDocument.from_published_version(resolution["snapshot"])
      page ||= @reader_database.find_route(route)
      return page_response(page, event:) unless page.nil?

      response = json_response(200, editor_json(title: route, name: route, body: "", linked_pages_has_more: true))
      response[:headers] = response.fetch(:headers).merge("cache-control" => "no-store")
      response
    rescue ArgumentError
      json_response(422, error: "Invalid route")
    end

    def page_id_path?(path)
      path.start_with?("/api/pages/")
    end

    def authoring_page_id_path?(path)
      path.start_with?("/api/authoring/pages/")
    end

    def route_path?(path)
      path.start_with?("/api/routes/")
    end

    def page_summary(page)
      {
        "id" => page.id,
        "title" => page.display_title,
        "route" => page.route,
        "created_at" => page.created_at.iso8601(9),
        "updated_at" => page.updated_at.iso8601(9),
        "excerpt" => page_excerpt(page),
        "image_url" => page_image_url(page),
        "is_diary" => page.links.any? { |link| link.name == "日記" },
      }
    end

    def editor_json(page: nil, title: nil, name: nil, body: nil, linked_pages_has_more: nil)
      resolved_name = page.nil? || page.name.to_s.empty? ? name.to_s : page.name.to_s
      resolved_title = page ? page.display_title : title.to_s
      resolved_body = page ? page.body : body.to_s
      empty_values = [] # @type var empty_values: Array[untyped]
      result = {
        "mode" => "editor",
        "page_id" => page&.id.to_s,
        "page_type" => page&.page_type || "named",
        "date" => page&.page_date&.iso8601.to_s,
        "name" => resolved_name,
        "title" => resolved_title,
        "body" => resolved_body,
        "cover_mode" => page&.cover_mode || "auto",
        "cover_image_url" => page&.cover_image_url,
        "resolved_cover_image_url" => page && page_image_url(page),
        "line_updated_at" => page ? line_updated_at(page) : empty_values,
        "expected_updated_at" => page&.updated_at&.iso8601(9).to_s,
        "save_message" => "",
        "linked_pages" => empty_values,
        "linked_pages_has_more" => linked_pages_has_more.nil? ? !page.nil? : linked_pages_has_more,
      }
      if page && @database.respond_to?(:approved_webmentions_for_page)
        result["external_mentions"] = @database.approved_webmentions_for_page(page.id)
      end
      result
    end

    def line_updated_at(page)
      return Array.new(page.body.split("\n", -1).length, page.updated_at.iso8601(9)) if @published_reader
      metadata = @database.scrapbox_line_metadata(page.id)
      return Array.new(page.body.split("\n", -1).length, page.updated_at.iso8601(9)) if metadata.empty?

      metadata.map do |line|
        line.fetch(:updated_at)&.iso8601(9)
      end
    end

    def related_page_result(route, body, excluding_id: nil, offset: 0, timings: {})
      pages = @reader_database.list_pages(timings:)
      outgoing_names, outgoing_urls = measure(timings, "related_input") do
        [WeblogAuthoring.extract_wiki_links(body.to_s).map(&:name).uniq,
         WeblogAuthoring.extract_external_urls(body.to_s),]
      end

      candidates = measure(timings, "related_scan") do
        pages.each_with_index.filter_map do |page, index|
          next if page.id == excluding_id

          page_link_names = page.links.map(&:name)
          related_by = outgoing_names.filter do |name|
            next page.route == name if name == "日記"

            page.route == name || page_link_names.include?(name)
          end
          related_by << route if !route.to_s.empty? && page_link_names.include?(route)
          related_urls = WeblogAuthoring.extract_external_urls(page.body.to_s) & outgoing_urls
          next if related_by.empty? && related_urls.empty?

          direct_link_index = outgoing_names.index(page.route)
          [direct_link_index.nil? ? 1 : 0, direct_link_index || index, page, related_by.uniq, related_urls]
        end
      end
      summarized = measure(timings, "related_summary") do
        candidates.map do |priority, order, page, related_by, related_urls|
          summary = page_summary(page).merge(
            "related_by" => related_by.uniq,
            "related_urls" => related_urls
          )
          [priority, order, summary]
        end
      end
      related = measure(timings, "related_sort") do
        summarized.sort_by { |priority, order, _page| [priority, order] }.map(&:last)
      end

      {
        "pages" => related.slice(offset, RELATED_PAGE_LIMIT) || [],
        "has_more" => offset + RELATED_PAGE_LIMIT < related.length,
      }
    end

    def recent_tags(pages)
      pages.sort_by(&:updated_at).reverse_each.each_with_object([]) do |page, tags|
        names = page.links.map(&:name)
        names.concat(WeblogAuthoring.extract_hashtags(page.body.to_s))
        names.each do |name|
          tag = name.strip
          tags << tag unless tag.empty? || tag == "日記" || JAPANESE_WEEKDAYS.include?(tag) || DIARY_DATE_TAG.match?(tag) || tags.include?(tag)
          return tags if tags.length == 20
        end
      end
    end

    def archive_years(pages)
      # @type var months_by_year: Hash[Integer, Array[Integer]]
      months_by_year = Hash.new { |hash, year| hash[year] = [] }
      pages.each do |page|
        date = Date.iso8601(HomeTimeline.key(page).slice(0, 10).to_s)
        months_by_year[date.year] << date.month unless months_by_year[date.year].include?(date.month)
      end
      return [] if months_by_year.empty?

      newest_year = [Time.now.getlocal(TOKYO_OFFSET).year, months_by_year.keys.max].max # steep:ignore ArgumentTypeMismatch
      newest_year.downto(months_by_year.keys.min).map do |year|
        { "year" => year, "months" => months_by_year.fetch(year, []).sort }
      end
    end

    def page_excerpt(page)
      MarkdownRenderer.excerpt_source(page.body).lines.map(&:strip)
        .reject { |line| line.empty? || line.match?(/\A!\[/) }
        .join(" ")
        .gsub(/\[\[([^\]]+)\]\]/, "\\1")
        .gsub(/(?:\A|\s)#[^\s#\[\]]+/, " ")
        .gsub(/\s+/, " ")
        .strip
        .slice(0, 600).to_s
    end

    def page_image_url(page)
      CoverImage.resolve(page)
    end

    def saved_page_json(page)
      related = related_page_result(page.route, page.body, excluding_id: page.id)
      {
        "id" => page.id,
        "page_type" => page.page_type,
        "date" => page.page_date&.iso8601,
        "name" => page.name,
        "title" => page.title,
        "status" => page.status,
        "updated_at" => page.updated_at.iso8601(9),
        "line_updated_at" => line_updated_at(page),
        "route" => page.route,
        "cover_mode" => page.cover_mode,
        "cover_image_url" => page.cover_image_url,
        "resolved_cover_image_url" => page_image_url(page),
        "linked_pages" => related.fetch("pages"),
        "linked_pages_has_more" => related.fetch("has_more"),
      }
    end

    def parse_json(event)
      headers = event.fetch("headers", EMPTY_HASH) # @type var headers: Hash[String, untyped]
      media_type = headers.to_h.fetch("content-type", "").split(";", 2).first
      unless media_type == "application/json"
        raise InputError.new("Content-Type: application/json is required", status: 415) unless mobile_upload_creation_event?(event)

        raise InputError.new(
          "The request Content-Type must be application/json.",
          status: 415,
          code: "invalid_content_type",
          title: "Invalid request content type"
        )
      end

      body = event.fetch("body", "").to_s
      body = Base64.decode64(body) if event["isBase64Encoded"]
      payload = JSON.parse(body)
      unless payload.is_a?(Hash)
        raise InputError, "JSON body must be an object" unless mobile_upload_creation_event?(event)

        raise InputError.new(
          "The request body must be a JSON object.",
          code: "invalid_json_body",
          title: "Invalid JSON body"
        )
      end

      payload
    rescue JSON::ParserError => error
      raise InputError, "Invalid JSON body: #{error.message}" unless mobile_upload_creation_event?(event)

      raise InputError.new(
        "The request body must be valid JSON.",
        code: "invalid_json_body",
        title: "Invalid JSON body"
      )
    end

    def save_request(payload, page_id: nil)
      # @type var page_type: page_type
      page_type = case optional_string(payload, "page_type") || "named"
                  when "date" then "date"
                  when "named" then "named"
                  else raise InputError.new("Invalid page_type", field: "page_type")
                  end

      body = payload.fetch("body") { raise InputError.new("body is required", field: "body") }
      raise InputError.new("body must be a string", field: "body") unless body.is_a?(String)

      title = optional_string(payload, "title")
      name = optional_string(payload, "name")
      if page_type == "named" && name.nil? && title.nil?
        raise InputError.new("title or name is required", field: "title")
      end

      SaveRequest.new(
        page_type:,
        body:,
        page_id:,
        name:,
        page_date: page_type == "date" ? parse_date(optional_string(payload, "date"), "date") : nil,
        title:,
        expected_updated_at: parse_time(optional_string(payload, "expected_updated_at"), "expected_updated_at"),
        consumed_inbox_item_ids: string_array(payload, "consumed_inbox_item_ids"),
        cover_mode: optional_string(payload, "cover_mode"),
        cover_image_url: optional_string(payload, "cover_image_url")
      )
    end

    def string_array(payload, key)
      value = payload[key]
      return [] if value.nil?
      unless value.is_a?(Array) && value.all? { |item| item.is_a?(String) && !item.empty? }
        raise InputError.new("#{key} must be an array of non-empty strings", field: key)
      end

      value
    end

    def optional_string(payload, key)
      value = payload[key]
      return nil if value.nil?
      raise InputError.new("#{key} must be a string", field: key) unless value.is_a?(String)

      value.empty? ? nil : value
    end

    def parse_date(value, field)
      return nil if value.nil?

      Date.iso8601(value)
    rescue ArgumentError
      raise InputError.new("Invalid #{field}", field:)
    end

    def parse_time(value, field)
      return nil if value.nil?

      Time.iso8601(value)
    rescue ArgumentError
      raise InputError.new("Invalid #{field}", field:)
    end

    def allowed_session?(session)
      return false if session.nil?

      Integer(session.fetch("github_user_id")) == @allowed_github_user_id
    rescue ArgumentError, KeyError, TypeError
      false
    end

    def read_cookie(event, name, kind:)
      cookies = Array(event["cookies"]) # @type var cookies: Array[String]
      raw = cookies.find { |value| value.start_with?("#{name}=") }
      @session_codec&.read(raw.to_s.delete_prefix("#{name}="), kind:)
    end

    def renew_session(response, session)
      now = @clock.call
      login_at = Time.iso8601(session.fetch("login_at"))
      expires_at = Time.iso8601(session.fetch("expires_at"))
      absolute_expiry = login_at + SESSION_ABSOLUTE_TTL
      return if now >= absolute_expiry || expires_at - now > SESSION_RENEWAL_WINDOW

      ttl = [SESSION_TTL, (absolute_expiry - now).to_i].min
      return if ttl <= 0

      attributes = session.reject { |key, _| %w[kind expires_at].include?(key) }
      token = @session_codec.issue(kind: "session", attributes:, ttl:)
      response[:cookies] = [cookie(AUTH_COOKIE, token, max_age: ttl)]
    rescue ArgumentError, KeyError
      nil
    end

    def csrf_token_from(event)
      headers = event.fetch("headers", EMPTY_HASH) # @type var headers: Hash[String, untyped]
      header = headers.to_h.fetch("x-csrf-token", "")
      return header unless header.empty?

      body = event.fetch("body", "").to_s
      body = Base64.decode64(body) if event["isBase64Encoded"]
      URI.decode_www_form(body).to_h.fetch("csrf_token", "")
    rescue ArgumentError
      ""
    end

    def safe_return_to(value)
      candidate = value.to_s
      candidate.start_with?("/") && !candidate.start_with?("//") ? candidate : "/"
    end

    def secure_equal?(expected, supplied)
      expected = expected.to_s
      supplied = supplied.to_s
      return false if expected.empty? || expected.bytesize != supplied.bytesize

      Rack::Utils.secure_compare(expected, supplied)
    end

    def cookie(name, value, max_age:)
      "#{name}=#{value}; Path=/; Max-Age=#{max_age}; Secure; HttpOnly; SameSite=Lax"
    end

    def expired_cookie(name)
      "#{name}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax"
    end

    def redirect_response(location, *cookies)
      {
        statusCode: 302,
        headers: { "location" => location },
        cookies:,
        body: "",
      }
    end

    def json_response(status, payload)
      {
        statusCode: status,
        headers: JSON_HEADERS,
        body: JSON.generate(payload),
      }
    end

    def cache_control_response(event, response)
      method = event.dig("requestContext", "http", "method").to_s
      path = event.fetch("rawPath", "")
      return response if method.empty?
      draft_response = path == "/api/authoring/agent-edits" || path.start_with?("/api/authoring/agent-edits/") || path == "/api/authoring/drafts" || path.start_with?("/api/authoring/drafts/") || path == "/api/authoring/agent-tokens" || path.start_with?("/api/authoring/agent-tokens/")
      authentication_response = draft_response || path == "/api/mentioned-by-days" || path.start_with?("/api/auth/") || path == "/api/inbox/sources/bluesky/callback"
      return response unless authentication_response || !%w[GET HEAD OPTIONS].include?(method)

      existing_headers = response.fetch(:headers, EMPTY_HASH) # @type var existing_headers: Hash[String, String]
      headers = existing_headers.merge("cache-control" => (draft_response || event["rawPath"] == "/api/authoring/mcp") ? "private, no-store" : "no-store")
      if response.key?(:cookies)
        { statusCode: response.fetch(:statusCode), headers:, cookies: response.fetch(:cookies), body: response.fetch(:body) }
      else
        { statusCode: response.fetch(:statusCode), headers:, body: response.fetch(:body) }
      end
    end

    def measure(timings, name)
      started_at = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      result = yield
      timings[name] = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started_at) * 1000).round(1)
      result
    end

    def server_timing(timings)
      timings.map { |name, duration| "#{name};dur=#{duration}" }.join(", ")
    end

    def timed_json_response(event, timings, payload, status: 200)
      body = measure(timings, "json") { JSON.generate(payload) }
      @logger.puts(JSON.generate(
        "event" => "secondary_timing",
        "request_id" => event.dig("requestContext", "requestId"),
        "route" => event.fetch("rawPath", ""),
        "cold" => @cold_start,
        "status" => status,
        "timings" => timings
      ))
      { statusCode: status, headers: JSON_HEADERS.merge("server-timing" => server_timing(timings)), body: }
    end

    def conditional_json_response(event, payload)
      body = JSON.generate(payload)
      etag = %Q("#{Digest::SHA256.hexdigest(body)}")
      headers = JSON_HEADERS.merge("cache-control" => "no-cache", "etag" => etag)
      request_headers = event.fetch("headers", EMPTY_HASH) # @type var request_headers: Hash[String, untyped]
      request_etag = request_headers.to_h["if-none-match"].to_s.delete_prefix("W/")
      return { statusCode: 304, headers:, body: "" } if request_etag == etag

      { statusCode: 200, headers:, body: }
    end

    def json_error(status, message, field: nil)
      json_response(status, error: message, errors: { field || "form" => [message] })
    end

    def mobile_upload_problem_response(event, error)
      request_id = event.dig("requestContext", "requestId").to_s
      request_id = nil if request_id.empty?
      payload = {
        "type" => "https://weblog.ason.as/problems/mobile-upload/#{error.code.tr('_', '-')}",
        "title" => error.title,
        "status" => error.status,
        "detail" => error.detail,
        "code" => error.code,
        "field" => error.field,
        "error" => error.detail,
        "errors" => { error.field || "form" => [error.detail] },
      }.compact
      unless request_id.nil?
        payload["instance"] = "https://weblog.ason.as/problems/instances/#{URI.encode_www_form_component(request_id)}"
        payload["request_id"] = request_id
      end
      log_mobile_upload_rejection(event, error, request_id)
      { statusCode: error.status, headers: PROBLEM_HEADERS, body: JSON.generate(payload) }
    end

    def mobile_upload_creation_event?(event)
      event.fetch("rawPath", "") == "/api/mobile/uploads" &&
        event.dig("requestContext", "http", "method").to_s == "POST"
    end

    def log_mobile_upload_rejection(event, error, request_id)
      @logger.puts(JSON.generate({
        "event" => "mobile_upload_rejected",
        "request_id" => request_id,
        "route" => event.fetch("rawPath", ""),
        "status" => error.status,
        "code" => error.code,
        "field" => error.field,
        **mobile_upload_log_context(event),
      }.compact))
    end

    def mobile_upload_log_context(event)
      body = event.fetch("body", "").to_s
      body = Base64.decode64(body) if event["isBase64Encoded"]
      payload = JSON.parse(body)
      return {} unless payload.is_a?(Hash)

      context = {} # @type var context: Hash[String, untyped]
      client_upload_id = payload["client_upload_id"]
      if client_upload_id.is_a?(String) && MobileUpload::CLIENT_UPLOAD_ID_PATTERN.match?(client_upload_id)
        context["client_upload_id"] = client_upload_id
      end
      content_type = payload["content_type"]
      context["content_type"] = content_type if MobileUpload::CONTENT_TYPES.key?(content_type)
      size = payload["size"]
      context["size"] = size if size.is_a?(Integer)
      source = payload["captured_at_source"]
      context["captured_at_source"] = source if MobileUpload::CAPTURE_SOURCES.include?(source)
      context
    rescue JSON::ParserError
      {}
    end
  end
end
