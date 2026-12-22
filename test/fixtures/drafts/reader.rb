# frozen_string_literal: true

# Render the built shell through the actual publisher using isolated snapshots.
require_relative "../../../lib/weblog_authoring/webmention_site_publisher"

class ReaderFixtureDatabase
  def approved_webmentions_for_page(_id)
    []
  end

  def find_pages_by_routes(_routes)
    [WeblogAuthoring::ArticleDocument.new(id: "park", page_type: "named", name: "公園", status: "published")]
  end

  def find_image_dimensions(_url)
    [2560, 1707]
  end
end

route = "2026-09-25"
tags = %w[金曜日 202609 0925 日記]
parts = [
  "週末の [[公園]] と [[散歩]] について。\n\n[公式サイト](https://example.org/park) で開園時間を調べた。\n\n![](https://weblog.ason.as/assets/opening.webp)",
  "## 帰り道\n\n歩きながら考えたことをメモに残した。\n\n![](/assets/after.webp)\n\n次は朝のうちに歩きたい。",
].map.with_index { |body, index| { "id" => "part-#{index}", "body" => body } }
body = parts.map { |part| part.fetch("body") }.join("\n\n---\n\n") + "\n\n" + tags.map { |tag| "[[#{tag}]]" }.join(" ")
publisher = WeblogAuthoring::WebmentionSitePublisher.new(database: ReaderFixtureDatabase.new,
  s3_client: nil, sqs_client: nil, site_bucket: nil, delivery_queue_url: nil)
shell = File.read("dist/site/public.html")
result = { "date" => nil, "titled" => "帰り道の公園", "long" => "散歩と小さな発見の記録" * 6, "plain" => "午前中の散歩" }.transform_values do |heading|
  page = WeblogAuthoring::ArticleDocument.from_published_version(
    "article_id" => "fixture-diary", "route" => route, "article_created_at" => "2026-09-25T08:00:00Z",
    "created_at" => "2026-09-25T08:10:00Z", "body" => body,
    "metadata" => { "page_type" => "date", "title" => route, "diary_heading" => heading,
                    "content" => { "pieces" => parts, "tags" => tags },
                    "cover_mode" => heading == "午前中の散歩" ? "none" : "auto", }
  )
  publisher.render_document(page, shell:, source_url: "https://weblog.ason.as/#{route}")
end
puts JSON.generate(result)
