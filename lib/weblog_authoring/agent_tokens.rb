# frozen_string_literal: true

require "base64"
require "digest"
require "json"
require "securerandom"
require "time"

module WeblogAuthoring
  class AgentTokens
    class ValidationError < ArgumentError
      attr_reader :field

      def initialize(message, field:)
        super(message)
        @field = field
      end
    end

    DRAFTS_READ = "drafts:read"
    DRAFTS_WRITE = "drafts:write"
    ARTICLES_PUBLISH = "articles:publish"
    ISSUABLE_SCOPES = [DRAFTS_READ, DRAFTS_WRITE].freeze
    Principal = Data.define(:id, :name, :scopes) do
      def allowed?(scope)
        scopes.include?(scope)
      end
    end

    def initialize(store:, clock: Time.method(:now), random_bytes: SecureRandom.method(:random_bytes))
      @store = store
      @clock = clock
      @random_bytes = random_bytes
    end

    def issue(name:, scopes:, expires_in_days: 90)
      unless name.is_a?(String) && !name.match?(/[[:cntrl:]]/) && name.strip.length.between?(1, 80)
        raise ValidationError.new("名前は制御文字を含まない1から80文字で指定してください。", field: "name")
      end
      unless scopes.is_a?(Array) && !scopes.empty? && (scopes - ISSUABLE_SCOPES).empty? && (!scopes.include?(DRAFTS_WRITE) || scopes.include?(DRAFTS_READ))
        raise ValidationError.new("有効な権限を指定してください。書き込みには読み取りの権限も必要です。", field: "scopes")
      end
      unless expires_in_days.is_a?(Integer) && expires_in_days.between?(1, 365)
        raise ValidationError.new("有効期間は1から365日の整数で指定してください。", field: "expires_in_days")
      end
      now = @clock.call.getutc
      token = "wla_#{Base64.urlsafe_encode64(@random_bytes.call(32), padding: false)}"
      row = { "id" => SecureRandom.uuid, "name" => name.strip, "token_digest" => Digest::SHA256.hexdigest(token),
              "scopes" => JSON.generate(scopes.uniq), "created_at" => now.iso8601(6), "expires_at" => (now + (expires_in_days * 86400)).iso8601(6), "last_used_at" => nil, }
      @store.create_agent_token(row)
      { "token" => token, "agent_token" => serialize(row, now) }
    end

    def list
      now = @clock.call.getutc
      @store.agent_tokens.map { |row| serialize(row, now) }
    end

    def revoke(id)
      @store.revoke_agent_token(id, now: @clock.call.getutc.iso8601(6))
    end

    def authenticate(value)
      return nil unless value.is_a?(String) && /\Awla_[A-Za-z0-9_-]{43}\z/.match?(value)

      now = @clock.call.getutc
      row = @store.find_agent_token(Digest::SHA256.hexdigest(value), now: now.iso8601(6))
      return nil unless row

      @store.touch_agent_token(row.fetch("id"), now: now.iso8601(6), before: (now - 300).iso8601(6))
      Principal.new(id: row.fetch("id"), name: row.fetch("name"), scopes: JSON.parse(row.fetch("scopes")).freeze)
    end

    private

    def serialize(row, now)
      row.slice("id", "name", "created_at", "expires_at", "last_used_at").merge(
        "scopes" => JSON.parse(row.fetch("scopes")), "status" => Time.iso8601(row.fetch("expires_at")) <= now ? "expired" : "active"
      )
    end
  end
end
