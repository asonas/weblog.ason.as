# frozen_string_literal: true

require_relative "../test_helper"
require "weblog_authoring/dsql_bootstrap"

class DsqlBootstrapTest < Minitest::Test
  Result = Data.define(:ntuples)

  class Connection
    attr_reader :statements

    def initialize(role_exists: false, mapping_exists: false, old_tables: false, investigator_exists: false)
      @results = [
        Result.new(old_tables ? 1 : 0),
        Result.new(role_exists ? 1 : 0),
        Result.new(mapping_exists ? 1 : 0),
        Result.new(investigator_exists ? 1 : 0),
      ]
      @statements = []
    end

    def exec(statement)
      @statements << statement.strip
    end

    def exec_params(statement, params)
      @statements << [statement, params]
      @results.shift
    end

    def escape_literal(value)
      "'#{value.gsub("'", "''")}'"
    end

    def close
      @statements << :closed
    end
  end

  class Connector
    def initialize(connection)
      @connection = connection
    end

    def connect(host:)
      raise "missing host" if host.empty?

      @connection
    end
  end

  def test_creates_role_mapping_schema_and_tables
    connection = Connection.new
    bootstrap(connection).run

    assert_includes connection.statements, "CREATE ROLE weblog_authoring WITH LOGIN"
    assert(connection.statements.any? { |statement| statement.to_s.start_with?("AWS IAM GRANT") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.pages") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.links") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.scrapbox_line_metadata") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.inbox_items") })
    assert(connection.statements.any? { |statement| statement.to_s.start_with?("CREATE TABLE IF NOT EXISTS weblog_authoring.video_materials") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.consumed_inbox_items") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.inbox_item_usages") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.mobile_pairings") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.mobile_devices") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.agent_tokens") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.mobile_uploads") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.inbox_source_sync_states") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.inbox_sync_runs") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.inbox_sync_run_sources") })
    %w[
      articles
      draft_working_hashes
      draft_updates
      draft_chunks
      draft_uploads
      draft_upload_chunks
      draft_checkpoint_heads
      draft_checkpoints
      draft_checkpoint_chunks
      article_atom_ids
      agent_edits
      agent_edit_bodies
      agent_draft_requests
    ].each do |table|
      assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.#{table}") })
    end
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_relations") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_snapshots") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_attempts") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_page_targets") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_page_publications") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_outbox") })
    assert(connection.statements.any? { |statement| statement.to_s.include?("weblog_authoring.webmention_deliveries") })
    assert_equal :closed, connection.statements.last
  end

  def test_preserves_existing_role_and_mapping
    connection = Connection.new(role_exists: true, mapping_exists: true)
    bootstrap(connection).run

    refute_includes connection.statements, "CREATE ROLE weblog_authoring WITH LOGIN"
    refute(connection.statements.any? { |statement| statement.to_s.start_with?("AWS IAM GRANT") })
  end

  def test_grants_read_on_new_tables_to_an_existing_investigation_role
    connection = Connection.new(investigator_exists: true)
    bootstrap(connection).run

    assert_includes connection.statements,
                    "GRANT SELECT ON ALL TABLES IN SCHEMA weblog_authoring TO weblog_investigator"
  end

  def test_grants_nothing_to_a_missing_investigation_role
    connection = Connection.new
    bootstrap(connection).run

    refute(connection.statements.any? { |statement| statement.to_s.end_with?("TO weblog_investigator") })
  end

  def test_refuses_old_article_tables_before_any_ddl
    connection = Connection.new(old_tables: true)
    assert_raises(RuntimeError) { bootstrap(connection).run }
    assert_equal 2, connection.statements.length
    assert_equal :closed, connection.statements.last
  end

  def test_adds_cover_mode_with_dsql_supported_statements
    connection = Connection.new
    bootstrap(connection).run

    unsupported = connection.statements.any? { |statement|
      statement == "ALTER TABLE weblog_authoring.pages ADD COLUMN IF NOT EXISTS cover_mode TEXT NOT NULL DEFAULT 'auto'"
    }
    refute unsupported
    assert_includes connection.statements,
                    "ALTER TABLE weblog_authoring.pages ADD COLUMN IF NOT EXISTS cover_mode TEXT"
    assert_includes connection.statements,
                    "ALTER TABLE weblog_authoring.pages ALTER COLUMN cover_mode SET DEFAULT 'auto'"
    assert_includes connection.statements,
                    "UPDATE weblog_authoring.pages SET cover_mode = 'auto' WHERE cover_mode IS NULL"
  end

  private

  def bootstrap(connection)
    WeblogAuthoring::DsqlBootstrap.new(
      host: "cluster.dsql.ap-northeast-1.on.aws",
      runtime_role_arn: "arn:aws:iam::123456789012:role/runtime",
      connector: Connector.new(connection)
    )
  end
end
