# frozen_string_literal: true

require_relative "draft_store"

module WeblogAuthoring
  class DraftAdministration
    JAPANESE_WEEKDAYS = %w[日曜日 月曜日 火曜日 水曜日 木曜日 金曜日 土曜日].freeze

    def self.daily_tags(date)
      raise ArgumentError, "日付はYYYY-MM-DDで指定してください。" unless date.is_a?(String) && /\A\d{4}-\d{2}-\d{2}\z/.match?(date)
      parsed = Date.iso8601(date)
      [JAPANESE_WEEKDAYS.fetch(parsed.wday), parsed.strftime("%Y%m"), parsed.strftime("%m%d"), "日記"]
    end

    def initialize(store:, publication:, database:)
      @store = store
      @publication = publication
      @database = database
    end

    def daily(date)
      raise DraftStore::Error, "日付はYYYY-MM-DDで指定してください。" unless date.is_a?(String) && /\A\d{4}-\d{2}-\d{2}\z/.match?(date)
      links = self.class.daily_tags(date)
      draft = @store.daily_draft(date, tags: links)
      initial_body = draft.fetch("format") == "pieces" ? "" : "\n#{links.map { |name| "[[#{name}]]" }.join(' ')}"
      { "id" => draft.fetch("id"), "format" => draft.fetch("format"), "initial_body" => initial_body }
    rescue ArgumentError
      raise DraftStore::Error, "正しい日付を指定してください。"
    end

    def list(query: "", cursor: "")
      needle = query.to_s.downcase
      articles = []
      page_cursor = decode_cursor(cursor)
      last_scanned = nil
      has_more = false
      loop do
        rows = @store.administration_page(page_cursor)
        candidates = rows.first(25).filter_map do |row|
          last_scanned = row
          metadata = row.fetch("metadata").transform_values { |field| field.fetch("value") }
          heading = metadata["diary_heading"] if metadata["page_type"] == "date"
          paths = [DraftStore.working_route(metadata), row["public_route"]].compact.map { |route| "/#{route}" }
          [row, metadata] if [heading, metadata.fetch("title"), *paths].compact.any? { |value| value.downcase.include?(needle) }
        end
        working = candidates.filter_map do |row, _metadata|
          next unless row["public_hash"] && row["working_hash_head"]&.to_i == row.fetch("head")
          [row.fetch("id"), { "through" => row.fetch("head"), "content_hash" => row.fetch("working_hash") }]
        end.to_h
        missing = candidates.filter_map { |row, _metadata| row.fetch("id") if row["public_hash"] && !working.key?(row.fetch("id")) }
        calculated = missing.empty? ? {} : working_content_hashes(missing)
        @store.cache_working_content_hashes(calculated.select { |id, result| result.is_a?(Hash) && candidates.any? { |row, _| row.fetch("id") == id && row.fetch("head") == result["through"] } })
        working.merge!(calculated)
        stopped_midway = false
        candidates.each do |row, metadata|
          articles << article_row(row, metadata, working[row.fetch("id")])
          next unless articles.length == 25

          # Resume after the last row returned, not after the last row scanned.
          last_scanned = row
          stopped_midway = row.fetch("id") != rows.fetch([rows.length, 25].min - 1).fetch("id")
          break
        end
        has_more = rows.length > 25 || stopped_midway
        break if articles.length == 25 || !has_more
        page_cursor = cursor_fields(rows.fetch(24))
      end
      counts = @database.approved_webmention_counts(articles.map { |article| article.fetch("id") })
      articles.each { |article| article["webmention_count"] = counts.fetch(article.fetch("id"), 0) }
      { "articles" => articles, "cursor" => has_more && last_scanned ? encode_cursor(last_scanned) : nil }
    end

    private

    def article_row(row, metadata, working)
      state = "draft"
      error = working.is_a?(DraftStore::Error) ? working.message : nil
      if row["public_hash"]
        if error
          state = "unknown"
        else
          begin
            raise DraftStore::Error.new("一覧の取得中に更新されました。再読み込みしてください。", 409) unless working.fetch("through") == row.fetch("head")
            state = working.fetch("content_hash") == row.fetch("public_hash") ? "public" : "unpublished_changes"
          rescue DraftStore::Error => failure
            state = failure.status == 422 ? "unpublished_changes" : "unknown"
            error = failure.message
          end
        end
      end
      publication = row["latest_id"] && @store.publication_job(row.fetch("id"), row.fetch("latest_id"))
      publication = publication.merge("stages" => @store.publication_stages(row.fetch("id"), row.fetch("latest_id"))) if publication
      row.slice("id", "head", "created_at", "updated_at", "published_at", "public_route", "public_hash").merge("format" => row["format"] || "legacy", "metadata" => metadata, "state" => state, "state_error" => error, "publication" => publication)
    end

    def working_content_hashes(ids)
      @publication.working_content_hashes(ids)
    rescue DraftStore::Error => failure
      ids.to_h { |id| [id, failure] }
    end

    def decode_cursor(cursor)
      return nil if cursor.to_s.empty?
      values = JSON.parse(Base64.urlsafe_decode64(cursor))
      raise DraftStore::Error, "一覧のカーソルが正しくありません。" unless values.is_a?(Array) && values.length == 2 && values.all?(String)
      { "updated_at" => values.fetch(0), "id" => values.fetch(1) }
    rescue ArgumentError, JSON::ParserError
      raise DraftStore::Error, "一覧のカーソルが正しくありません。"
    end

    def encode_cursor(row)
      Base64.urlsafe_encode64(JSON.generate(cursor_fields(row).values), padding: false)
    end

    def cursor_fields(row)
      row.slice("updated_at", "id")
    end
  end
end
