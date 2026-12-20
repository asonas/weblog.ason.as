# frozen_string_literal: true

require "openssl"

ENV["PGSSLROOTCERT"] ||= OpenSSL::X509::DEFAULT_CERT_FILE

require "aurora_dsql_pg"

module WeblogAuthoring
  class DsqlInvestigationAccess
    DATABASE_ROLE = "weblog_investigator"
    SCHEMA = "weblog_authoring"

    # Aurora DSQLにはALTER DEFAULT PRIVILEGESが無いので、テーブルを足すbootstrapのたびに付与し直す。
    def self.grant_read(connection)
      return unless role_exists?(connection)

      connection.exec("GRANT USAGE ON SCHEMA #{SCHEMA} TO #{DATABASE_ROLE}")
      connection.exec("GRANT SELECT ON ALL TABLES IN SCHEMA #{SCHEMA} TO #{DATABASE_ROLE}")
    end

    def self.role_exists?(connection)
      connection.exec_params("SELECT 1 FROM pg_roles WHERE rolname = $1", [DATABASE_ROLE]).ntuples.positive?
    end

    def initialize(host:, iam_role_arn:, connector: AuroraDsql::Pg)
      @host = host
      @iam_role_arn = iam_role_arn
      @connector = connector
    end

    def run
      connection = @connector.connect(host: @host)
      connection.exec("CREATE ROLE #{DATABASE_ROLE} WITH LOGIN") unless self.class.role_exists?(connection)
      grant_iam_role(connection)
      self.class.grant_read(connection)
    ensure
      connection&.close
    end

    private

    def grant_iam_role(connection)
      return if connection.exec_params(
        "SELECT 1 FROM sys.iam_pg_role_mappings WHERE pg_role_name = $1 AND arn = $2",
        [DATABASE_ROLE, @iam_role_arn]
      ).ntuples.positive?

      connection.exec("AWS IAM GRANT #{DATABASE_ROLE} TO #{connection.escape_literal(@iam_role_arn)}")
    end
  end
end
