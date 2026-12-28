# frozen_string_literal: true

module WeblogAuthoring
  module AgentTokenStore
    def self.schema(prefix)
      "CREATE TABLE IF NOT EXISTS #{prefix}agent_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_digest TEXT NOT NULL, scopes TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)"
    end

    def create_agent_token(row)
      @connect.call do |db|
        db.query("INSERT INTO #{db.prefix}agent_tokens (id, name, token_digest, scopes, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)", row.values_at("id", "name", "token_digest", "scopes", "created_at", "expires_at"))
      end
    end

    def agent_tokens
      @connect.call { |db| db.query("SELECT * FROM #{db.prefix}agent_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC") }
    end

    def revoke_agent_token(id, now:)
      @connect.call do |db|
        db.query("UPDATE #{db.prefix}agent_tokens SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL RETURNING id", [now, id]).any?
      end
    end

    def find_agent_token(digest, now:)
      @connect.call do |db|
        db.query("SELECT * FROM #{db.prefix}agent_tokens WHERE token_digest = $1 AND revoked_at IS NULL AND expires_at > $2", [digest, now]).first
      end
    end

    def touch_agent_token(id, now:, before:)
      @connect.call do |db|
        db.query("UPDATE #{db.prefix}agent_tokens SET last_used_at = $1 WHERE id = $2 AND revoked_at IS NULL AND expires_at > $1 AND (last_used_at IS NULL OR last_used_at < $3)", [now, id, before])
      end
    end
  end
end
