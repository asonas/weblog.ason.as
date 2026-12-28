# frozen_string_literal: true

require_relative "../test_helper"
require "weblog_authoring/agent_drafts"
require "weblog_authoring/agent_tokens"
require "weblog_authoring/development_database"
require "weblog_authoring/lambda_api"
require "weblog_authoring/lambda_session"
require "weblog_authoring/development_app"
require "rack/mock"

class AgentEditsApiTest < Minitest::Test
  def setup
    @root = Pathname(Dir.mktmpdir("agent-edits-api"))
    @store = WeblogAuthoring::DraftStore.sqlite(@root.join("drafts.sqlite3"), pieces_enabled: true)
    @store.setup!
    @now = Time.now.utc
    @tokens = WeblogAuthoring::AgentTokens.new(store: @store)
    @agents = %w[first second].map do |name|
      @tokens.authenticate(@tokens.issue(name:, scopes: %w[drafts:read drafts:write]).fetch("token"))
    end
    @service = WeblogAuthoring::AgentDrafts.new(store: @store, publication: WeblogAuthoring::DraftPublication.local(store: @store), clock: -> { @now })
    @database = WeblogAuthoring::DevelopmentDatabase.new(@root.join("public.sqlite3"), content_dir: @root.join("content"))
    @database.setup!
    @codec = WeblogAuthoring::LambdaSession.new(secret: "s" * 64)
    @cookie = cookie(630_181)
    @api = api(@store)
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_history_details_cleanup_and_deleted_article
    created = create
    id = created.fetch("id")
    piece_id = @service.get(id).fetch("pieces").first.fetch("piece_id")
    @now += 1
    @service.update(agent: @agents.last, request_id: "update", id:, expected_version: 1,
                    title: "new", tags: ["new-tag"], changes: [{ piece_id:, body: "new body" }, { body: "added" }])
    rows = body(call).fetch("agent_edits")
    assert_equal(%w[second first], rows.map { |row| row.fetch("agent_name") })
    assert_equal(%w[update create], rows.map { |row| row.fetch("tool") })
    assert_equal(%w[new new], rows.map { |row| row.fetch("article_title") })
    detail = body(call(suffix: "/#{rows.first.fetch('id')}"))
    assert_equal({ "title" => "old", "tags" => ["old-tag"], "piece_ids" => [piece_id] }, detail.fetch("before"))
    assert_equal [{ "piece_id" => piece_id, "body" => "old body" }], detail.fetch("pieces")
    initial = body(call(suffix: "/#{rows.last.fetch('id')}"))
    assert_equal({}, initial.fetch("before"))
    assert_empty initial.fetch("pieces")
    @store.cleanup_agent_edit_bodies(now: @now + (91 * 86_400))
    assert_empty body(call(suffix: "/#{detail.fetch('id')}" )).fetch("pieces")
    job = @store.checkpoint_job(id)
    @store.delete_piece_draft(id, { "protocol" => 1, "generation" => 1, "format" => "pieces", "head" => job.fetch("through"), "structure_revision" => job.dig("structure", "revision") })
    deleted = body(call).fetch("agent_edits")
    assert_equal 2, deleted.length
    assert(deleted.all? { |row| row.fetch("article_title").nil? })
  end

  def test_pagination_same_timestamp_and_article_filter
    ids = Array.new(28) { |index| create(request_id: "create-#{index}").fetch("id") }
    first = body(call)
    assert_equal 25, first.fetch("agent_edits").length
    second = body(call(query: { "cursor" => first.fetch("cursor") }))
    assert_equal 3, second.fetch("agent_edits").length
    assert_nil second.fetch("cursor")
    combined = first.fetch("agent_edits") + second.fetch("agent_edits")
    assert_equal ids.sort, combined.map { |row| row.fetch("article_id") }.sort
    assert_equal(combined.map { |row| row.fetch("id") }.sort.reverse, combined.map { |row| row.fetch("id") })
    filtered = body(call(query: { "article_id" => ids.first })).fetch("agent_edits")
    assert_equal([ids.first], filtered.map { |row| row.fetch("article_id") })
    ["", "broken", Base64.urlsafe_encode64('{}'), Base64.urlsafe_encode64('["bad","id"]')].each do |cursor|
      assert_equal 422, call(query: { "cursor" => cursor })[:statusCode]
    end
  end

  def test_authentication_methods_and_unavailable_store
    ["", "/missing"].each do |suffix|
      assert_equal 401, call(suffix:, cookie: nil)[:statusCode]
      assert_equal 403, call(suffix:, cookie: cookie(1))[:statusCode]
      token = @tokens.issue(name: "bearer", scopes: ["drafts:read"]).fetch("token")
      assert_equal 401, call(suffix:, cookie: nil, authorization: "Bearer #{token}")[:statusCode]
      %w[POST PUT PATCH DELETE HEAD].each { |method| assert_equal 404, call(suffix:, method:)[:statusCode] }
      assert_equal "private, no-store", call(suffix:)[:headers].fetch("cache-control")
    end
    assert_equal 404, call(suffix: "/missing")[:statusCode]
    @api = api(nil)
    assert_equal 503, call[:statusCode]
  end

  def test_development_routes_and_session_authentication
    create
    application = Class.new(WeblogAuthoring::DevelopmentApp)
    application.set :draft_store, @store
    application.set :authentication_required, true
    application.set :allowed_github_user_id, 630_181
    client = Rack::MockRequest.new(application)
    path = "/api/authoring/agent-edits"
    request = ->(method, url, session) { client.request(method, "http://127.0.0.1:8000#{url}", "rack.session" => session) }
    assert_equal 401, request.call("GET", path, {}).status
    assert_equal 403, request.call("GET", path, { github_user: { "id" => 1 } }).status
    session = { github_user: { "id" => 630_181 } }
    listing = request.call("GET", path, session)
    assert_equal 200, listing.status, listing.body
    assert_equal "private, no-store", listing.headers.fetch("cache-control")
    id = JSON.parse(listing.body).fetch("agent_edits").first.fetch("id")
    assert_equal 200, request.call("GET", "#{path}/#{id}", session).status
    assert_equal 404, request.call("GET", "#{path}/missing", session).status
    assert_equal 422, request.call("GET", "#{path}?cursor=broken", session).status
    %w[POST PUT PATCH DELETE HEAD].each { |method| assert_equal 404, request.call(method, path, session).status }
    application.set :draft_store, nil
    assert_equal 503, request.call("GET", path, session).status
  end

  def test_piece_order_without_structure_change_and_blank_title
    created = create
    id = created.fetch("id")
    original = @service.get(id).fetch("pieces").first.fetch("piece_id")
    added = @service.update(agent: @agents.last, request_id: "add", id:, expected_version: 1, changes: [{ body: "second" }])
    pieces = @service.get(id).fetch("pieces")
    @now += 1
    @service.update(agent: @agents.last, request_id: "change", id:, expected_version: added.fetch("version"),
                    changes: pieces.reverse.map { |piece| { piece_id: piece.fetch("piece_id"), body: "changed" } })
    edit = body(call).fetch("agent_edits").first
    detail = body(call(suffix: "/#{edit.fetch('id')}"))
    assert_equal({}, detail.fetch("before"))
    assert_equal(pieces.map { |piece| piece.fetch("piece_id") }.sort, detail.fetch("pieces").map { |piece| piece.fetch("piece_id") })
    @now += 1
    @service.update(agent: @agents.last, request_id: "structure", id:, expected_version: 3,
                    changes: [{ piece_id: original, body: "changed again" }, { piece_id: pieces.last.fetch("piece_id"), body: "changed again" }, { body: "third" }])
    edit = body(call).fetch("agent_edits").first
    detail = body(call(suffix: "/#{edit.fetch('id')}"))
    assert_equal(pieces.map { |piece| piece.fetch("piece_id") }, detail.fetch("pieces").map { |piece| piece.fetch("piece_id") })
    db = SQLite3::Database.new(@root.join("drafts.sqlite3").to_s)
    metadata = JSON.parse(db.get_first_value("SELECT metadata FROM articles WHERE id = ?", [id]))
    metadata.fetch("title")["value"] = ""
    db.execute("UPDATE articles SET metadata = ? WHERE id = ?", [JSON.generate(metadata), id])
    assert(body(call).fetch("agent_edits").all? { |row| row.fetch("article_title") == "" })
  ensure
    db&.close
  end

  private

  def api(store)
    WeblogAuthoring::LambdaApi.new(database: @database, draft_store: store, session_codec: @codec, allowed_github_user_id: 630_181)
  end

  def create(request_id: "create")
    @service.create(agent: @agents.first, request_id:, title: "old", body: "old body", tags: ["old-tag"])
  end

  def cookie(id)
    @codec.issue(kind: "session", attributes: { "github_user_id" => id, "csrf_token" => "csrf" }, ttl: 3600)
  end

  def call(suffix: "", method: "GET", query: {}, cookie: @cookie, authorization: "")
    @api.call("rawPath" => "/api/authoring/agent-edits#{suffix}", "requestContext" => { "http" => { "method" => method } },
              "queryStringParameters" => query, "cookies" => cookie ? ["#{WeblogAuthoring::LambdaApi::AUTH_COOKIE}=#{cookie}"] : [],
              "headers" => { "authorization" => authorization })
  end

  def body(response)
    assert_equal 200, response[:statusCode], response[:body]
    JSON.parse(response[:body])
  end
end
