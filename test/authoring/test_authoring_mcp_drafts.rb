# frozen_string_literal: true

require_relative "../test_helper"
require "weblog_authoring/lambda_api"
require "stringio"

class AuthoringMcpDraftsTest < Minitest::Test
  def setup
    @root = Dir.mktmpdir("authoring-mcp-drafts")
    @store = WeblogAuthoring::DraftStore.sqlite(File.join(@root, "drafts.sqlite3"), pieces_enabled: true)
    @store.setup!
    tokens = WeblogAuthoring::AgentTokens.new(store: @store)
    @writer = tokens.issue(name: "writer", scopes: %w[drafts:read drafts:write]).fetch("token")
    @reader = tokens.issue(name: "reader", scopes: ["drafts:read"]).fetch("token")
    @log = StringIO.new
    @api = WeblogAuthoring::LambdaApi.new(database: Object.new, draft_store: @store,
      draft_publication: WeblogAuthoring::DraftPublication.local(store: @store), frontend_url: "https://weblog.ason.as", logger: @log)
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_real_drafts_through_http_mcp
    arguments = { "request_id" => "create-1", "title" => "記事", "body" => "変更前の本文" }
    created = value(tool("create_draft", arguments))
    id = created.fetch("id")
    assert_includes value(tool("list_drafts", {})).fetch("drafts").map { |draft| draft.fetch("id") }, id
    draft = value(tool("get_draft", { "id" => id }))
    piece_id = draft.fetch("pieces").first.fetch("piece_id")
    changes = { "request_id" => "update-1", "id" => id, "expected_version" => draft.fetch("version"),
                "changes" => [{ "piece_id" => piece_id, "old_text" => "変更前", "new_text" => "変更後" }, { "body" => "追加のかけら", "after" => piece_id }], }
    updated = value(tool("update_draft", changes))
    assert_operator updated.fetch("version"), :>, draft.fetch("version")
    assert_equal updated, value(tool("update_draft", changes))
    after = value(tool("get_draft", { "id" => id }))
    assert_equal(%w[変更後の本文 追加のかけら], after.fetch("pieces").map { |piece| piece.fetch("body") })

    conflict = tool("update_draft", changes.merge("request_id" => "stale"))
    assert_error conflict, "version_conflict"
    assert_equal after.fetch("version"), value(conflict).fetch("version")
    assert_equal after, value(tool("get_draft", { "id" => id }))
    assert_equal id, value(tool("create_draft", arguments)).fetch("id")

    ["a?b", "2026-12-28"].each do |title|
      response = tool("create_draft", arguments.merge("request_id" => "invalid", "title" => title))
      assert_error response, "invalid_title"
      refute_empty value(response).fetch("reason")
      response = tool("update_draft", { "request_id" => "invalid-update", "id" => id, "expected_version" => after.fetch("version"), "title" => title })
      assert_error response, "invalid_title"
      refute_empty value(response).fetch("reason")
    end
    before = value(tool("list_drafts", {}))
    forbidden = tool("create_draft", arguments.merge("request_id" => "forbidden", "title" => "別の記事"), token: @reader)
    assert_equal 403, forbidden.fetch(:statusCode)
    assert_equal before, value(tool("list_drafts", {}))
  end

  private

  def tool(name, arguments, token: @writer)
    event = { "rawPath" => "/api/authoring/mcp", "requestContext" => { "http" => { "method" => "POST" } },
              "headers" => { "content-type" => "application/json", "authorization" => "Bearer #{token}" },
              "body" => JSON.generate("jsonrpc" => "2.0", "id" => 1, "method" => "tools/call", "params" => { "name" => name, "arguments" => arguments }), }
    response = @api.call(event)
    [@writer, @reader].each do |secret|
      refute_includes JSON.generate(response), secret
      refute_includes @log.string, secret
    end
    assert_equal 200, response.fetch(:statusCode) unless token == @reader
    response
  end

  def value(response)
    JSON.parse(JSON.parse(response.fetch(:body)).fetch("result").fetch("content").first.fetch("text"))
  end

  def assert_error(response, code)
    assert JSON.parse(response.fetch(:body)).fetch("result").fetch("isError")
    assert_equal code, value(response).fetch("error")
  end
end
