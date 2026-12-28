# frozen_string_literal: true

require_relative "draft_publication"
require_relative "draft_administration"

module WeblogAuthoring
  class AgentDrafts
    def initialize(store:, publication:, clock: Time.method(:now))
      @store = store
      @publication = publication
      @clock = clock
    end

    def list(query: nil, cursor: nil)
      guard do
        invalid!("query") unless query.nil? || query.is_a?(String)
        page_cursor = decode_cursor(cursor)
        drafts = []
        needle = query.to_s.downcase
        loop do
          rows = @store.administration_page(page_cursor)
          rows.first(25).each_with_index do |row, index|
            page_cursor = row.slice("updated_at", "id")
            metadata = row.fetch("metadata").transform_values { |field| field.fetch("value") }
            values = [metadata.fetch("title"), row["public_route"] && "/#{row.fetch('public_route')}"]
            values << metadata["diary_heading"] if metadata["page_type"] == "date"
            next unless values.compact.any? { |value| value.downcase.include?(needle) }
            drafts << { "id" => row.fetch("id"), "title" => metadata.fetch("title"), "version" => row.fetch("head"), "updated_at" => row.fetch("updated_at"), "published" => !row["published_at"].nil? }
            next unless drafts.length == 25
            more = index + 1 < rows.length
            return({ "drafts" => drafts, "cursor" => more ? encode_cursor(page_cursor) : nil })
          end
          break if rows.length <= 25
        end
        { "drafts" => drafts, "cursor" => nil }
      end
    end

    def get(id)
      guard do
        validate_id!(id)
        2.times do
          job = @store.checkpoint_job(id)
          begin
            result = @publication.agent_content(job)
          rescue DraftStore::Error => error
            next if error.status == 409
            raise
          end
          next unless result.fetch("through") == job.fetch("through")
          metadata = job.fetch("metadata").transform_values { |field| field.fetch("value") }
          pieces = if job["format"] == "pieces"
                     result.fetch("pieces").map { |piece| { "piece_id" => piece.fetch("id"), "body" => piece.fetch("body") } }
                   else
                     [{ "piece_id" => "body", "body" => result.fetch("markdown") }]
                   end
          return { "id" => id, "version" => job.fetch("through"), "title" => metadata.fetch("title"), "diary_date" => metadata["page_type"] == "date" ? metadata["page_date"] : nil,
                   "format" => job.fetch("format", "legacy"), "published" => !@store.published_snapshot(id).nil?, "tags" => job.dig("structure", "tags") || [], "updated_at" => job.fetch("updated_at"), "pieces" => pieces, }
        end
        raise DraftStore::AgentEditError, "busy"
      end
    end

    def create(agent:, request_id:, body:, title: nil, date: nil, tags: [])
      guard do
        validate_request_id!(request_id)
        invalid!("format") unless @store.pieces_enabled?
        fingerprint = Digest::SHA256.hexdigest(JSON.generate(DraftPublication.stable_agent_request({ "body" => body, "title" => title, "date" => date, "tags" => tags })))
        previous = @store.agent_create_receipt(agent, request_id, fingerprint)
        return previous if previous
        invalid!("body") unless body.is_a?(String) && body.valid_encoding? && !body.match?(/\A[[:space:]]*\z/)
        invalid!("title") if title.nil? == date.nil?
        invalid!("tags") unless tags.is_a?(Array)
        if !date.nil?
          begin
            tags = (DraftAdministration.daily_tags(date) + tags).uniq
          rescue ArgumentError
            invalid!("date")
          end
        else
          title = validated_title(title)
        end
        seed = @publication.agent_create(body:, tags:)
        tags = seed.dig("structure", "tags") || []
        @store.save_agent_create(title:, date:, tags:, seed:, fingerprint:, audit: audit(agent, request_id, "create"))
      end
    end

    def update(agent:, request_id:, id:, expected_version:, changes: [], title: nil, tags: nil)
      guard do
        validate_request_id!(request_id)
        validate_id!(id)
        invalid!("changes") unless changes.is_a?(Array)
        invalid!("changes") if changes.empty? && title.nil? && tags.nil?
        title = validated_title(title, id:) unless title.nil?
        update_id = "agent-#{Digest::SHA256.hexdigest("#{agent.id}:#{request_id}")}"
        @publication.agent_edit(id, update_id:, expected_version:, changes:, title:, tags:, audit: audit(agent, request_id, "update")).merge("id" => id)
      end
    end

    private

    def guard
      yield
    rescue DraftStore::AgentEditError
      raise
    rescue DraftStore::BusyError
      raise DraftStore::AgentEditError, "busy"
    rescue DraftStore::Error => error
      raise DraftStore::AgentEditError, "draft_not_found" if error.status == 404
      raise DraftStore::AgentEditError, "busy" if error.status == 503
      raise DraftStore::AgentEditError.new("invalid_request", { "reason" => error.message })
    rescue ArgumentError, TypeError, EncodingError, JSON::GeneratorError
      raise DraftStore::AgentEditError, "invalid_request"
    end

    def invalid!(field)
      raise DraftStore::AgentEditError.new("invalid_request", { "field" => field })
    end

    def validated_title(title, id: nil)
      title = begin
        DraftPublication.validated_route(title)
      rescue DraftStore::Error => error
        raise DraftStore::AgentEditError.new("invalid_title", { "reason" => error.message })
      end
      if WeblogAuthoring::DATE_NAME.match?(title) && (id.nil? || @store.checkpoint_job(id).dig("metadata", "title", "value") != title)
        raise DraftStore::AgentEditError.new("invalid_title", { "reason" => "日記は title ではなく date で作ってください。" })
      end
      title
    end

    def validate_request_id!(request_id)
      invalid!("request_id") unless request_id.is_a?(String) && request_id.valid_encoding? && !request_id.strip.empty? && request_id.bytesize <= 4096
    end

    def validate_id!(id)
      invalid!("id") unless id.is_a?(String) && id.valid_encoding? && /\A(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\z/.match?(id)
    end

    def audit(agent, request_id, tool)
      { "agent" => agent, "request_id" => request_id, "tool" => tool, "now" => @clock.call }
    end

    def decode_cursor(cursor)
      return nil if cursor.nil?
      invalid!("cursor") unless cursor.is_a?(String) && !cursor.empty?
      values = JSON.parse(Base64.urlsafe_decode64(cursor))
      invalid!("cursor") unless values.is_a?(Array) && values.length == 2 && values.all?(String)
      { "updated_at" => values.fetch(0), "id" => values.fetch(1) }
    rescue ArgumentError, JSON::ParserError
      invalid!("cursor")
    end

    def encode_cursor(cursor)
      Base64.urlsafe_encode64(JSON.generate(cursor.values_at("updated_at", "id")), padding: false)
    end
  end
end
