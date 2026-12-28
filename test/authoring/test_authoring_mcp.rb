# frozen_string_literal: true

require_relative "../test_helper"
require "weblog_authoring/authoring_mcp"
require "weblog_authoring/lambda_api"
require "weblog_authoring/development_app"
require "weblog_authoring/draft_cutover_api"
require "rack/mock"
require "stringio"

class AuthoringMcpTest < Minitest::Test
  class Drafts
    attr_reader :calls
    attr_accessor :error

    def initialize
      @calls = []
    end

    def list(**arguments)
      record(:list, arguments)
      { "drafts" => [{ "id" => "a/b 日本語" }], "cursor" => nil }
    end

    def get(id)
      record(:get, id)
      { "id" => id, "version" => 7, "pieces" => [] }
    end

    def create(**arguments)
      record(:create, arguments)
      result
    end

    def update(**arguments)
      record(:update, arguments)
      result
    end

    def record(name, arguments)
      @calls << [name, arguments]
      raise error if error
    end

    def result
      { "id" => "a/b 日本語", "version" => 8, "changed_piece_ids" => [], "created_piece_ids" => [] }
    end
  end

  def setup
    @root = Pathname(Dir.mktmpdir("authoring-mcp"))
    @store = WeblogAuthoring::DraftStore.sqlite(@root.join("drafts.sqlite3"))
    @store.setup!
    @now = Time.now.utc
    @tokens = WeblogAuthoring::AgentTokens.new(store: @store, clock: -> { @now })
    @token = @tokens.issue(name: "assistant", scopes: %w[drafts:read drafts:write]).fetch("token")
    @drafts = Drafts.new
    @log = StringIO.new
    @server = WeblogAuthoring::AuthoringMcp.new(tokens: @tokens, drafts: @drafts, site_url: "https://weblog.ason.as", logger: @log)
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_authentication_precedes_body_and_ignores_other_credentials
    [nil, "wrong", "Basic #{@token}", "Bearer wrong", "Bearer #{@token}\n"].each do |authorization|
      request = event.merge("body" => -> { flunk "read unauthenticated body" }, "cookies" => ["weblog_authoring_session=valid"], "rawQueryString" => "token=#{@token}")
      request["headers"]["authorization"] = authorization if authorization
      response = @server.call(request)
      assert_equal 401, response[:statusCode]
      assert_equal 'Bearer realm="weblog.ason.as"', response[:headers]["www-authenticate"]
    end
    @now += 91 * 86400
    assert_equal 401, rpc("tools/list")[:statusCode]
    @now -= 91 * 86400
    @tokens.revoke(@tokens.list.first.fetch("id"))
    assert_equal 401, rpc("tools/list")[:statusCode]
    assert_empty @drafts.calls
  end

  def test_read_scope_filters_tools_and_blocks_writes
    @token = @tokens.issue(name: "reader", scopes: ["drafts:read"]).fetch("token")
    assert_equal(%w[list_drafts get_draft], parsed(rpc("tools/list")).dig("result", "tools").map { |tool| tool["name"] })
    response = tool("update_draft", update_arguments)
    assert_equal 403, response[:statusCode]
    assert_equal 'Bearer error="insufficient_scope", scope="drafts:write"', response[:headers]["www-authenticate"]
    assert parsed(response)["error"]
    assert_empty @drafts.calls
  end

  def test_tools_forward_arguments_and_add_urls
    assert_equal "https://weblog.ason.as/draft-editor?id=a%2Fb+%E6%97%A5%E6%9C%AC%E8%AA%9E", value(tool("list_drafts", { "query" => "title", "cursor" => "next" })).fetch("drafts").first.fetch("edit_url")
    assert_equal [:list, { query: "title", cursor: "next" }], @drafts.calls.last
    assert_equal 7, value(tool("get_draft", { "id" => "a/b 日本語" }))["version"]
    assert_equal [:get, "a/b 日本語"], @drafts.calls.last
    assert value(tool("create_draft", { "request_id" => "create-1", "body" => "body", "date" => "2026-12-28", "tags" => ["diary"] }))["edit_url"]
    args = @drafts.calls.last.last
    assert_equal "body", args[:body]
    assert_equal "2026-12-28", args[:date]
    assert_nil args[:title]
    assert_equal ["diary"], args[:tags]
    assert_equal @tokens.authenticate(@token), args[:agent]
    assert value(tool("update_draft", update_arguments))["edit_url"]
    assert_equal @tokens.authenticate(@token), @drafts.calls.last.last[:agent]
    assert_equal 7, @drafts.calls.last.last[:expected_version]
    assert_equal [], @drafts.calls.last.last[:changes]
    assert_equal "new title", @drafts.calls.last.last[:title]
  end

  def test_validation_never_calls_drafts
    invalid = [
      ["list_drafts", { "extra" => true }], ["list_drafts", { "query" => "" }], ["list_drafts", { "query" => "a" * 201 }],
      ["create_draft", { "request_id" => "a", "body" => "text" }],
      ["create_draft", { "request_id" => "a", "body" => "text", "title" => "title", "date" => "2026-12-28" }],
      ["update_draft", update_arguments.merge("expected_version" => "7")],
      ["update_draft", update_arguments.merge("changes" => Array.new(101) { { "body" => "x" } })],
      ["update_draft", update_arguments.merge("request_id" => "bad value")],
      ["update_draft", update_arguments.merge("changes" => [{ "piece_id" => "p", "old_text" => "x" }])],
      ["update_draft", update_arguments.except("title")],
    ]
    invalid.each { |name, arguments| assert_equal "invalid_request", value(tool(name, arguments))["error"] }
    request = event
    request["headers"]["authorization"] = "Bearer #{@token}"
    request["body"] = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_draft","arguments":{"id":"\ud800"}}}'
    response = @server.call(request)
    assert_equal 400, response[:statusCode]
    assert_equal(-32700, parsed(response).dig("error", "code"))
    request["body"] = "{"
    assert_equal(-32700, parsed(@server.call(request)).dig("error", "code"))
    assert_empty @drafts.calls
  end

  def test_errors_preserve_details_and_hide_secrets
    @drafts.error = WeblogAuthoring::DraftStore::AgentEditError.new("invalid_title", { "reason" => "reserved_title" })
    assert_equal "reserved_title", value(tool("update_draft", update_arguments))["reason"]
    @drafts.error = WeblogAuthoring::DraftStore::AgentEditError.new("version_conflict", { "version" => 9 })
    result = value(tool("update_draft", update_arguments))
    assert_equal 9, result["version"]
    assert_includes result["message"], "get_draft"
    @drafts.error = ArgumentError.new("secret body #{@token}")
    response = tool("update_draft", update_arguments)
    assert_equal "internal_error", value(response)["error"]
    assert parsed(response).dig("result", "isError")
    assert_equal "ArgumentError tool=update_draft\n", @log.string
    refute_includes response[:body], @token
    @drafts.error = WeblogAuthoring::DraftStore::Error.new("private", 503)
    assert_equal "unavailable", value(tool("get_draft", { "id" => "x" }))["error"]
    @drafts.error = WeblogAuthoring::DraftStore::Error.new("private", 422)
    assert_equal "invalid_request", value(tool("get_draft", { "id" => "x" }))["error"]
  end

  def test_change_shapes_and_annotations
    changes = [{ "piece_id" => "p", "old_text" => "before", "new_text" => "after" },
               { "piece_id" => "p", "body" => "whole piece" }, { "body" => "append" },
               { "body" => "prepend", "after" => nil }, { "body" => "insert", "after" => "p" },]
    response = tool("update_draft", update_arguments.merge("changes" => changes, "tags" => ["tag"]))
    refute parsed(response).dig("result", "isError")
    assert_equal changes, @drafts.calls.last.last[:changes]
    assert_equal ["tag"], @drafts.calls.last.last[:tags]
    parsed(rpc("tools/list")).dig("result", "tools").each do |definition|
      name = definition.fetch("name")
      assert_equal %w[additionalProperties properties required type], definition.fetch("inputSchema").keys.sort
      assert_equal({ "readOnlyHint" => %w[list_drafts get_draft].include?(name), "destructiveHint" => name == "update_draft", "idempotentHint" => true, "openWorldHint" => false }, definition.fetch("annotations"))
      refute_includes JSON.generate(definition), "oneOf"
    end
  end

  def test_public_discovery_does_not_advertise_authoring
    api = WeblogAuthoring::LambdaApi.new(database: Object.new, draft_store: @store, draft_outputs: Object.new, frontend_url: "https://weblog.ason.as")
    response = api.call(event.merge("rawPath" => "/api/agents", "requestContext" => { "http" => { "method" => "GET" } }))
    assert_equal 200, response[:statusCode]
    refute_includes response[:body], "/api/authoring/mcp"
    assert_equal ["https://weblog.ason.as/api/mcp"], (parsed(response).fetch("services").map { |service| service.fetch("url") })
  end

  def test_protocol_versions_and_size_limits
    [false, true].each do |modern|
      response = rpc("initialize", { "protocolVersion" => "2025-11-25", "capabilities" => {}, "clientInfo" => {} }, modern:)
      if modern
        assert_equal(-32601, parsed(response).dig("error", "code"))
      else
        assert_nil parsed(response).dig("error", "code")
      end
      assert_equal 4, parsed(rpc("tools/list", {}, modern:)).dig("result", "tools").length
      assert_equal 7, value(tool("get_draft", { "id" => "x" }, modern:))["version"]
    end
    assert_equal "complete", parsed(rpc("server/discover", {}, modern: true)).dig("result", "resultType")
    response = tool("create_draft", { "request_id" => "large", "body" => "x" * 700_000, "title" => "title" })
    refute parsed(response).dig("result", "isError")
    assert_equal 413, tool("create_draft", { "request_id" => "large", "body" => "x" * 1_048_576, "title" => "title" })[:statusCode]
    assert_equal 403, rpc("tools/list", headers: { "origin" => "https://elsewhere.example" })[:statusCode]
  end

  def test_lambda_and_development_routes
    api = WeblogAuthoring::LambdaApi.new(database: Object.new, draft_store: @store, draft_publication: Object.new, frontend_url: "https://weblog.ason.as")
    original = WeblogAuthoring::AgentDrafts.method(:new)
    drafts = @drafts
    WeblogAuthoring::AgentDrafts.define_singleton_method(:new) { |**| drafts }
    begin
      response = api.call(event.merge("body" => JSON.generate("jsonrpc" => "2.0", "id" => 1, "method" => "tools/list")))
      assert_equal 401, response[:statusCode]
      assert_equal "private, no-store", response[:headers]["cache-control"]
      request = event
      request["headers"]["authorization"] = "Bearer #{@token}"
      request["body"] = JSON.generate("jsonrpc" => "2.0", "id" => 1, "method" => "tools/list")
      assert_equal 4, parsed(api.call(request)).dig("result", "tools").length
      app = WeblogAuthoring::DevelopmentApp.application(root: @root, drafts_enabled: true, oauth_client: Object.new, inbox_sources: {})
      client = Rack::MockRequest.new(app)
      dev_store = WeblogAuthoring::DraftStore.sqlite(@root.join("data/development/drafts.sqlite3"))
      token = WeblogAuthoring::AgentTokens.new(store: dev_store).issue(name: "dev", scopes: %w[drafts:read drafts:write]).fetch("token")
      response = client.post("/api/authoring/mcp", "HTTP_HOST" => "127.0.0.1", "CONTENT_TYPE" => "application/json", "HTTP_AUTHORIZATION" => "Bearer #{token}", input: request["body"])
      assert_equal 200, response.status
      assert_equal 4, JSON.parse(response.body).dig("result", "tools").length
    end
    unavailable = WeblogAuthoring::LambdaApi.new(database: Object.new).call(event)
    assert_equal 503, unavailable[:statusCode]
    assert_equal "private, no-store", unavailable[:headers]["cache-control"]
  ensure
    WeblogAuthoring::AgentDrafts.define_singleton_method(:new, original)
  end

  def test_paused_cutover_blocks_mcp
    @store.setup_cutover!
    database = SQLite3::Database.new(@root.join("drafts.sqlite3").to_s)
    database.execute("UPDATE draft_cutover_state SET phase = 'paused' WHERE id = 1")
    database.close
    api = WeblogAuthoring::DraftCutoverApi.new(store: @store, legacy: Object.new, published: Object.new)
    assert_equal 503, api.call(event)[:statusCode]
  end

  private

  def update_arguments
    { "request_id" => "edit-1", "id" => "a/b 日本語", "expected_version" => 7, "title" => "new title" }
  end

  def event
    { "rawPath" => "/api/authoring/mcp", "headers" => { "content-type" => "application/json" }, "body" => "{}", "requestContext" => { "http" => { "method" => "POST" } } }
  end

  def tool(name, arguments, modern: false)
    rpc("tools/call", { "name" => name, "arguments" => arguments }, modern:)
  end

  def rpc(method, params = {}, modern: false, headers: {})
    request = event
    request["headers"]["authorization"] = "Bearer #{@token}"
    if modern
      params["_meta"] = { "io.modelcontextprotocol/protocolVersion" => "2026-07-28", "io.modelcontextprotocol/clientInfo" => {}, "io.modelcontextprotocol/clientCapabilities" => {} }
      request["headers"].merge!("mcp-protocol-version" => "2026-07-28", "mcp-method" => method, "mcp-name" => params["name"])
    end
    request["headers"].merge!(headers)
    @server.call(request.merge("body" => JSON.generate("jsonrpc" => "2.0", "id" => 1, "method" => method, "params" => params)))
  end

  def parsed(response)
    JSON.parse(response.fetch(:body))
  end

  def value(response)
    JSON.parse(parsed(response).dig("result", "content", 0, "text"))
  end
end
