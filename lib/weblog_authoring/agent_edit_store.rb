# frozen_string_literal: true

module WeblogAuthoring
  module AgentEditStore
    def self.schema(prefix)
      [
        "CREATE TABLE IF NOT EXISTS #{prefix}agent_edits (token_id TEXT NOT NULL, created_at TEXT NOT NULL, id TEXT NOT NULL, agent_name TEXT NOT NULL, tool TEXT NOT NULL, article_id TEXT NOT NULL, version_before INTEGER NOT NULL, version_after INTEGER NOT NULL, request_id TEXT NOT NULL, before_state TEXT, PRIMARY KEY (token_id, created_at, id))",
        "CREATE TABLE IF NOT EXISTS #{prefix}agent_edit_bodies (edit_id TEXT NOT NULL, piece_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (edit_id, piece_id))",
        "CREATE TABLE IF NOT EXISTS #{prefix}agent_draft_requests (token_id TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, article_id TEXT NOT NULL, receipt TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (token_id, request_id))",
      ]
    end

    def cleanup_agent_edit_bodies(now:)
      @connect.call do |db|
        edits = db.query("SELECT DISTINCT e.id FROM #{db.prefix}agent_edits e JOIN #{db.prefix}agent_edit_bodies b ON b.edit_id = e.id WHERE e.created_at < $1 ORDER BY e.id LIMIT 100", [(now - (90 * 86_400)).utc.iso8601(6)])
        edits.each do |row|
          db.transaction { db.query("DELETE FROM #{db.prefix}agent_edit_bodies WHERE edit_id = $1", [row.fetch("id")]) }
        end
        edits.length
      end
    end

    private

    def check_agent_edit_limit!(db, audit)
      token = audit.fetch("agent").id
      now = audit.fetch("now")
      # The sentinel serializes a token's writes under DSQL's snapshot isolation.
      db.query("INSERT INTO #{db.prefix}agent_draft_requests (token_id, request_id, fingerprint, article_id, receipt, revision) VALUES ($1, '', '', '', '{}', 0) ON CONFLICT (token_id, request_id) DO NOTHING", [token])
      db.query("UPDATE #{db.prefix}agent_draft_requests SET revision = revision + 1 WHERE token_id = $1 AND request_id = ''", [token])
      waits = [[3600, 60], [86_400, 200]].filter_map do |seconds, limit|
        rows = db.query("SELECT created_at FROM #{db.prefix}agent_edits WHERE token_id = $1 AND created_at > $2 ORDER BY created_at DESC LIMIT $3", [token, (now - seconds).utc.iso8601(6), limit])
        (Time.iso8601(rows.last.fetch("created_at")) + seconds - now).ceil if rows.length == limit
      end
      raise DraftStore::AgentEditError.new("rate_limited", { "retry_after_seconds" => [waits.max, 1].max }) unless waits.empty?
    end

    def agent_before_state(current, metadata, seed)
      before = {}
      before["title"] = current.dig("metadata", "title", "value") if metadata.key?("title")
      if seed["structure"]
        %w[tags piece_ids].each do |key|
          old = current.fetch("structure").fetch(key)
          before[key] = old if old != seed.fetch("structure").fetch(key)
        end
      end
      before.empty? ? nil : before
    end

    def record_agent_edit(db, id, version, result, seed, before, audit)
      edit_id = SecureRandom.uuid
      agent = audit.fetch("agent")
      db.query("INSERT INTO #{db.prefix}agent_edits (token_id, created_at, id, agent_name, tool, article_id, version_before, version_after, request_id, before_state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)", [agent.id, audit.fetch("now").utc.iso8601(6), edit_id, agent.name, audit.fetch("tool"), id, version, result.fetch("version"), audit.fetch("request_id"), before && JSON.generate(before)])
      seed.fetch("before", {}).each do |piece_id, body|
        db.query("INSERT INTO #{db.prefix}agent_edit_bodies (edit_id, piece_id, body) VALUES ($1, $2, $3)", [edit_id, piece_id, body])
      end
    end
  end
end
