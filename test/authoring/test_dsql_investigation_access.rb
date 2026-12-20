# frozen_string_literal: true

require_relative "../test_helper"
require "weblog_authoring/dsql_investigation_access"

class DsqlInvestigationAccessTest < Minitest::Test
  Result = Data.define(:ntuples)
  ROLE_ARN = "arn:aws:iam::123456789012:role/aws-reserved/sso.amazonaws.com/ap-northeast-1/AWSReservedSSO_weblog-investigation-production_0123456789abcdef"

  class Connection
    attr_reader :statements

    def initialize(role_exists:, mapping_exists:)
      @role_exists = role_exists
      @mapping_exists = mapping_exists
      @statements = []
    end

    def exec(statement)
      @role_exists = true if statement.start_with?("CREATE ROLE")
      @statements << statement
    end

    def exec_params(statement, _params)
      found = statement.include?("pg_roles") ? @role_exists : @mapping_exists
      Result.new(found ? 1 : 0)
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

  def test_creates_a_select_only_role_mapped_to_the_iam_role
    connection = Connection.new(role_exists: false, mapping_exists: false)
    access(connection).run

    assert_equal(
      [
        "CREATE ROLE weblog_investigator WITH LOGIN",
        "AWS IAM GRANT weblog_investigator TO '#{ROLE_ARN}'",
        "GRANT USAGE ON SCHEMA weblog_authoring TO weblog_investigator",
        "GRANT SELECT ON ALL TABLES IN SCHEMA weblog_authoring TO weblog_investigator",
        :closed,
      ],
      connection.statements
    )
  end

  def test_keeps_an_existing_role_and_mapping
    connection = Connection.new(role_exists: true, mapping_exists: true)
    access(connection).run

    assert_equal(
      [
        "GRANT USAGE ON SCHEMA weblog_authoring TO weblog_investigator",
        "GRANT SELECT ON ALL TABLES IN SCHEMA weblog_authoring TO weblog_investigator",
        :closed,
      ],
      connection.statements
    )
  end

  def test_grant_read_skips_a_database_without_the_role
    connection = Connection.new(role_exists: false, mapping_exists: false)
    WeblogAuthoring::DsqlInvestigationAccess.grant_read(connection)

    assert_empty connection.statements
  end

  private

  def access(connection)
    WeblogAuthoring::DsqlInvestigationAccess.new(
      host: "cluster.dsql.ap-northeast-1.on.aws",
      iam_role_arn: ROLE_ARN,
      connector: Connector.new(connection)
    )
  end
end
