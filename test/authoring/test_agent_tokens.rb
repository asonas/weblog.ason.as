# frozen_string_literal: true

require_relative "../test_helper"
require "weblog_authoring/agent_tokens"
require "weblog_authoring/draft_store"
require "weblog_authoring/development_database"
require "weblog_authoring/lambda_api"
require "weblog_authoring/lambda_session"
require "stringio"

class AgentTokensTest < Minitest::Test
  def setup
    @root = Pathname(Dir.mktmpdir("agent-tokens"))
    @store = WeblogAuthoring::DraftStore.sqlite(@root.join("drafts.sqlite3"))
    @store.setup!
    @now = Time.utc(2026, 12, 28)
    @tokens = WeblogAuthoring::AgentTokens.new(store: @store, clock: -> { @now })
    @database = WeblogAuthoring::DevelopmentDatabase.new(@root.join("public.sqlite3"), content_dir: @root.join("content"))
    @database.setup!
    @codec = WeblogAuthoring::LambdaSession.new(secret: "s" * 64)
    @cookie = cookie(630_181)
    @log = StringIO.new
    @api = WeblogAuthoring::LambdaApi.new(database: @database, draft_store: @store, session_codec: @codec, allowed_github_user_id: 630_181, logger: @log)
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_issue_authenticate_and_private_storage
    issued = issue
    value = issued.fetch("token")
    assert_match(/\Awla_[A-Za-z0-9_-]{43}\z/, value)
    principal = @tokens.authenticate(value)
    assert_equal "assistant", principal.name
    assert principal.allowed?("drafts:write")
    refute principal.allowed?("articles:publish")
    assert_equal %w[drafts:read drafts:write], principal.scopes
    assert_equal "active", @tokens.list.first.fetch("status")
    refute @tokens.list.first.key?("token_digest")
    db = SQLite3::Database.new(@root.join("drafts.sqlite3").to_s)
    db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").flatten.each do |table|
      db.execute("SELECT * FROM \"#{table}\"").flatten.compact.each do |cell|
        refute_includes cell.to_s, value
        refute_includes cell.to_s, value.delete_prefix("wla_")
      end
    end
  ensure
    db&.close
  end

  def test_expiration_revocation_and_invalid_formats
    issued = issue
    value = issued.fetch("token")
    @now += 90 * 86400
    assert_nil @tokens.authenticate(value)
    assert_equal "expired", @tokens.list.first.fetch("status")
    assert @tokens.revoke(issued.fetch("agent_token").fetch("id"))
    assert_empty @tokens.list
    fresh = issue
    assert @tokens.revoke(fresh.fetch("agent_token").fetch("id"))
    assert_nil @tokens.authenticate(fresh.fetch("token"))
    refute @tokens.revoke("missing")
    invalid = WeblogAuthoring::AgentTokens.new(store: Object.new)
    [nil, 42, "bad", "a" * 43, "wla_#{'a' * 42}", "wla_#{'a' * 43}\n"].each { |value| assert_nil invalid.authenticate(value) }
  end

  def test_validation
    [{ scopes: ["drafts:write"] }, { scopes: ["articles:publish"] }, { scopes: ["unknown"] }, { scopes: [] },
     { name: " " }, { name: "a\nb" }, { name: "a" * 81 }, { expires_in_days: 366 }, { expires_in_days: 1.0 },].each do |attributes|
      error = assert_raises(WeblogAuthoring::AgentTokens::ValidationError) { issue(**attributes) }
      assert_equal attributes.keys.first.to_s, error.field
    end
    row = issue(name: " assistant ", scopes: %w[drafts:read drafts:read]).fetch("agent_token")
    assert_equal "assistant", row.fetch("name")
    assert_equal ["drafts:read"], row.fetch("scopes")
  end

  def test_last_used_update_is_throttled
    value = issue.fetch("token")
    @tokens.authenticate(value)
    first = @tokens.list.first.fetch("last_used_at")
    @now += 300
    @tokens.authenticate(value)
    assert_equal first, @tokens.list.first.fetch("last_used_at")
    @now += 0.001
    @tokens.authenticate(value)
    assert_equal @now.iso8601(6), @tokens.list.first.fetch("last_used_at")
  end

  def test_api_session_csrf_lifecycle_and_no_token_logging
    assert_equal 401, call("GET", cookie: nil)[:statusCode]
    assert_equal 403, call("GET", cookie: cookie(1))[:statusCode]
    assert_equal 403, call("POST", csrf: "wrong")[:statusCode]
    invalid = call("POST", payload: { name: "", scopes: ["drafts:read"] })
    assert_equal 422, invalid[:statusCode]
    assert_equal "name", JSON.parse(invalid[:body]).fetch("field")
    response = call("POST", payload: { name: "agent", scopes: ["drafts:read"] })
    assert_equal 201, response[:statusCode], response[:body]
    issued = JSON.parse(response[:body])
    value = issued.fetch("token")
    listing = call("GET")
    assert_equal 200, listing[:statusCode]
    assert_equal "private, no-store", listing[:headers].fetch("cache-control")
    refute_includes listing[:body], value
    refute_includes listing[:body], "token_digest"
    assert_equal 401, call("GET", cookie: nil, authorization: "Bearer #{value}")[:statusCode]
    id = issued.fetch("agent_token").fetch("id")
    assert_equal 200, call("DELETE", suffix: "/#{id}")[:statusCode]
    assert_equal 404, call("DELETE", suffix: "/#{id}")[:statusCode]
    refute_includes @log.string, value
    @api = WeblogAuthoring::LambdaApi.new(database: @database, session_codec: @codec, allowed_github_user_id: 630_181)
    assert_equal 503, call("GET")[:statusCode]
  end

  private

  def issue(**attributes)
    @tokens.issue(**{ name: "assistant", scopes: %w[drafts:read drafts:write] }.merge(attributes))
  end

  def cookie(id)
    @codec.issue(kind: "session", attributes: { "github_user_id" => id, "csrf_token" => "csrf" }, ttl: 3600)
  end

  def call(method, suffix: "", payload: {}, cookie: @cookie, csrf: "csrf", authorization: "")
    @api.call("rawPath" => "/api/authoring/agent-tokens#{suffix}", "requestContext" => { "http" => { "method" => method } },
              "cookies" => cookie ? ["#{WeblogAuthoring::LambdaApi::AUTH_COOKIE}=#{cookie}"] : [],
              "headers" => { "content-type" => "application/json", "x-csrf-token" => csrf, "authorization" => authorization }, "body" => JSON.generate(payload))
  end
end
