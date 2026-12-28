# frozen_string_literal: true

module WeblogAuthoring
  module AgentDraftCreation
    def agent_create_receipt(agent, request_id, fingerprint)
      @connect.call { |db| previous_agent_create(db, agent, request_id, fingerprint) }
    end

    def save_agent_create(title:, date:, tags:, seed:, fingerprint:, audit:)
      @connect.call do |db|
        db.transaction do
          agent = audit.fetch("agent")
          request_id = audit.fetch("request_id")
          previous = previous_agent_create(db, agent, request_id, fingerprint)
          next previous if previous
          owner = date ? daily_draft_owner(db, date) : published_route_owner(db, title)
          raise DraftStore::AgentEditError.new("already_exists", { "id" => owner }) if owner
          check_agent_edit_limit!(db, audit)
          if date
            draft = insert_daily_draft(db, date, tags:)
            id = draft.fetch("id")
            db.query("UPDATE #{db.prefix}article_structures SET piece_ids = $1 WHERE article_id = $2", [JSON.generate([seed.fetch("piece_id")]), id])
          else
            hex = Digest::SHA256.hexdigest("agent-draft:#{agent.id}:#{request_id}")[0, 32]
            id = [hex[0, 8], hex[8, 4], hex[12, 4], hex[16, 4], hex[20, 12]].join("-")
            if db.query("SELECT article_id FROM #{db.prefix}article_structures WHERE article_id = $1", [id]).any?
              raise DraftStore::AgentEditError, "draft_not_found"
            end
            metadata = DraftStore::DEFAULT_METADATA.merge("title" => title).transform_values { |value| { "value" => value, "revision" => 0 } }
            now = audit.fetch("now").utc.iso8601(6)
            db.query("INSERT INTO #{db.prefix}articles (id, generation, head, metadata, created_at, updated_at) VALUES ($1, 1, 0, $2, $3, $3)", [id, JSON.generate(metadata), now])
            db.query("INSERT INTO #{db.prefix}article_structures (article_id, format, revision, piece_ids, deleted_ids, tags) VALUES ($1, 'pieces', 0, $2, '[]', $3)", [id, JSON.generate([seed.fetch("piece_id")]), JSON.generate(tags)])
          end
          data = decode_update(seed.fetch("data"))
          update_id = "agent-#{Digest::SHA256.hexdigest("#{agent.id}:#{request_id}")}"
          payload = seed.merge("format" => "pieces", "update_id" => update_id)
          receipt = append_data(id, payload, data, connection: db)
          result = { "id" => id, "version" => receipt.fetch("sequence"), "changed_piece_ids" => [], "created_piece_ids" => [seed.fetch("piece_id")] }
          record_agent_edit(db, id, 0, result, {}, nil, audit)
          db.query("INSERT INTO #{db.prefix}agent_draft_requests (token_id, request_id, fingerprint, article_id, receipt, revision) VALUES ($1, $2, $3, $4, $5, 0)", [agent.id, request_id, fingerprint, id, JSON.generate(result)])
          result
        end
      end
    end

    private

    def published_route_owner(db, title)
      row = db.query("SELECT v.article_id FROM #{db.prefix}article_publication_heads h JOIN #{db.prefix}article_published_versions v ON v.id = h.active_id WHERE v.route = $1", [title]).first
      row && row.fetch("article_id")
    end

    def previous_agent_create(db, agent, request_id, fingerprint)
      row = db.query("SELECT fingerprint, article_id, receipt FROM #{db.prefix}agent_draft_requests WHERE token_id = $1 AND request_id = $2", [agent.id, request_id]).first
      return nil unless row
      raise DraftStore::AgentEditError, "request_id_reused" unless row.fetch("fingerprint") == fingerprint
      if db.query("SELECT id FROM #{db.prefix}articles WHERE id = $1", [row.fetch("article_id")]).empty?
        raise DraftStore::AgentEditError, "draft_not_found"
      end
      JSON.parse(row.fetch("receipt"))
    end
  end
end
