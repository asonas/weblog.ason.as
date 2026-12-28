# frozen_string_literal: true

module WeblogAuthoring
  module DraftAgentEdits
    def agent_edit_receipt(id, update_id, fingerprint)
      validate_scope!(id, { "protocol" => 1, "generation" => 1 })
      validate_update_id!(update_id)
      @connect.call { |db| previous_agent_edit(db, id, update_id, fingerprint) }
    end

    def save_agent_edit(id, update_id:, expected_version:, fingerprint:, seed:, title:, audit: nil)
      validate_scope!(id, { "protocol" => 1, "generation" => 1 })
      validate_update_id!(update_id)
      @connect.call do |db|
        db.transaction do
          save_agent_edit_in_transaction(db, id, update_id:, expected_version:, fingerprint:, seed:, title:, audit:)
        end
      end
    rescue DraftStore::Error => error
      raise DraftStore::AgentEditError, "draft_not_found" if error.status == 404
      raise
    end

    private

    def save_agent_edit_in_transaction(db, id, update_id:, expected_version:, fingerprint:, seed:, title:, audit:)
      previous = previous_agent_edit(db, id, update_id, fingerprint)
      return previous if previous
      current = document(db, id)
      unless current.fetch("head") == expected_version && current.fetch("head") == seed.fetch("source_head")
        raise DraftStore::AgentEditError.new("version_conflict", { "version" => current.fetch("head") })
      end
      metadata = {}
      if !title.nil? && title != current.dig("metadata", "title", "value")
        if current.dig("metadata", "page_type", "value") == "date" || db.query("SELECT article_id FROM #{db.prefix}article_publication_heads WHERE article_id = $1 AND published_at IS NOT NULL", [id]).any?
          raise DraftStore::AgentEditError, "title_not_editable"
        end
        metadata["title"] = { "value" => title, "expected_revision" => current.fetch("metadata").fetch("title").fetch("revision") }
      end
      if seed["unchanged"] && metadata.empty?
        return({ "version" => current.fetch("head"), "changed_piece_ids" => [], "created_piece_ids" => [] })
      end
      check_agent_edit_limit!(db, audit) if audit
      before_state = agent_before_state(current, metadata, seed)
      structure = seed["structure"]
      if structure
        raise DraftStore::AgentEditError, "legacy_draft" unless current["format"] == "pieces"
        ids, tags = validate_structure!(structure.fetch("piece_ids"), structure.fetch("tags"))
        old = current.fetch("structure")
        unless (old.fetch("piece_ids") - ids).empty? && (ids & old.fetch("deleted_ids")).empty?
          raise DraftStore::AgentEditError, "invalid_request"
        end
        db.query("UPDATE #{db.prefix}article_structures SET revision = revision + 1, piece_ids = $1, tags = $2 WHERE article_id = $3", [JSON.generate(ids), JSON.generate(tags), id])
      end
      data = seed["unchanged"] ? "\0\0" : decode_update(seed.fetch("data"))
      payload = seed.merge("format" => current.fetch("format"), "update_id" => update_id, "metadata" => metadata)
      payload.merge!("digest" => Digest::SHA256.hexdigest(data), "body_bytes" => 0) if seed["unchanged"]
      receipt = append_data(id, payload, data, connection: db)
      result = { "version" => receipt.fetch("sequence"), "changed_piece_ids" => seed.fetch("changed_piece_ids", []), "created_piece_ids" => seed.fetch("created_piece_ids", []) }
      receipt.merge!(result)
      db.query("UPDATE #{db.prefix}draft_updates SET fingerprint = $1, receipt = $2 WHERE article_id = $3 AND update_id = $4", [fingerprint, JSON.generate(receipt), id, update_id])
      db.query("DELETE FROM #{db.prefix}draft_working_hashes WHERE article_id = $1", [id])
      record_agent_edit(db, id, current.fetch("head"), result, seed, before_state, audit) if audit
      result
    end

    def previous_agent_edit(db, id, update_id, fingerprint)
      previous = db.query("SELECT fingerprint, receipt FROM #{db.prefix}draft_updates WHERE article_id = $1 AND update_id = $2", [id, update_id]).first
      return nil unless previous
      raise DraftStore::AgentEditError, "request_id_reused" unless previous.fetch("fingerprint") == fingerprint
      receipt = JSON.parse(previous.fetch("receipt"))
      receipt.slice("version", "changed_piece_ids", "created_piece_ids")
    end
  end
end
