# frozen_string_literal: true

module WeblogAuthoring
  module AgentEditStore
    def agent_edits(article_id: nil, cursor: nil)
      position = decode_agent_edit_cursor(cursor)
      @connect.call do |db|
        values = []
        conditions = []
        if article_id
          values << article_id
          conditions << "e.article_id = $#{values.length}"
        end
        if position
          values.concat(position)
          conditions << "(e.created_at < $#{values.length - 1} OR (e.created_at = $#{values.length - 1} AND e.id < $#{values.length}))"
        end
        sql = agent_edit_select(db)
        sql += " WHERE #{conditions.join(' AND ')}" unless conditions.empty?
        rows = db.query("#{sql} ORDER BY e.created_at DESC, e.id DESC LIMIT 26", values)
        page = rows.first(25)
        next_cursor = rows.length > 25 ? Base64.urlsafe_encode64(JSON.generate(page.last.values_at("created_at", "id"))) : nil
        { "agent_edits" => page.map { |row| agent_edit_summary(row) }, "cursor" => next_cursor }
      end
    end

    def agent_edit(id)
      @connect.call do |db|
        row = db.query("#{agent_edit_select(db)} WHERE e.id = $1", [id]).first
        next nil unless row
        before = row["before_state"] ? JSON.parse(row.fetch("before_state")) : {}
        pieces = db.query("SELECT piece_id, body FROM #{db.prefix}agent_edit_bodies WHERE edit_id = $1 ORDER BY piece_id", [id])
        if before.key?("piece_ids")
          order = before.fetch("piece_ids")
          pieces = pieces.sort_by { |piece| [order.index(piece.fetch("piece_id")) || order.length, piece.fetch("piece_id")] }
        end
        agent_edit_summary(row).merge("before" => before, "pieces" => pieces)
      end
    end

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

    def decode_agent_edit_cursor(cursor)
      return nil if cursor.nil?
      position = JSON.parse(Base64.urlsafe_decode64(cursor))
      unless position.is_a?(Array) && position.length == 2 && position.all? { |value| value.is_a?(String) && !value.empty? }
        raise ArgumentError
      end
      Time.iso8601(position.first)
      position
    rescue ArgumentError, JSON::ParserError
      raise DraftStore::Error.new("Invalid cursor", 422)
    end

    def agent_edit_select(db)
      "SELECT e.id, e.agent_name, e.tool, e.article_id, e.version_before, e.version_after, e.created_at, e.before_state, a.metadata FROM #{db.prefix}agent_edits e LEFT JOIN #{db.prefix}articles a ON a.id = e.article_id"
    end

    def agent_edit_summary(row)
      summary = row.slice("id", "agent_name", "tool", "article_id", "created_at")
      summary["article_title"] = row["metadata"] ? JSON.parse(row.fetch("metadata")).dig("title", "value").to_s : nil
      %w[version_before version_after].each { |key| summary[key] = row.fetch(key).to_i }
      summary
    end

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
