# frozen_string_literal: true

require_relative "../test_helper"
require "rexml/document"
require "weblog_authoring/models"
require "weblog_authoring/webmention_site_publisher"

class WebmentionSitePublisherTest < Minitest::Test
  Body = Data.define(:body)

  class Database
    attr_reader :completed, :completed_revision, :failed

    def initialize(page:, outbox:, pages: [page])
      @page = page
      @outbox = outbox
      @pages = pages
    end

    def find(id)
      @page if id == @page.id
    end

    def list_pages
      @pages
    end

    def find_pages_by_routes(routes)
      @pages.select { |page| routes.include?(page.route) }
    end

    def find_image_dimensions(url)
      (@dimensions ||= {})[url]
    end

    def save_image_dimensions(url, width:, height:)
      (@dimensions ||= {})[url] = [width, height]
    end

    def approved_webmentions_for_page(_id)
      [{
        "id" => "mention-id", "source_url" => "https://mention.example/post",
        "title" => "Mention", "site_name" => "Mention Site", "first_verified_at" => nil,
      }]
    end

    def webmention_outbox(id)
      @outbox if id == @outbox.fetch("id")
    end

    def complete_webmention_outbox(id, revision: nil)
      @completed = id
      @completed_revision = revision
      true
    end

    def fail_webmention_outbox(id)
      @failed = id
    end
  end

  class Services
    attr_reader :puts, :deletes, :messages

    def initialize
      @puts = []
      @deletes = []
      @messages = []
    end

    def get_object(bucket:, key:)
      return Body.new(StringIO.new('<html><body><div id="authoring-root"></div><script src="/static/authoring/app.js"></script></body></html>')) if bucket == "site" && key == "index.html"
      raise "unexpected shell" unless bucket == "site" && key == "static/authoring/public.html"

      Body.new(StringIO.new('<html><head><title>weblog.ason.as</title><link rel="webmention" href="/api/webmentions" /></head><body><div id="authoring-root"></div></body></html>'))
    end

    def put_object(**request)
      puts << request
    end

    def head_object(**)
      {}
    end

    def delete_object(**request)
      deletes << request
    end

    def send_message(**request)
      messages << request
    end
  end

  def microformat_element(root, class_name)
    REXML::XPath.each(root, ".//*[@class]").find do |element|
      element.attributes.fetch("class").value.split.include?(class_name)
    end
  end

  def microformat_text(element)
    REXML::XPath.match(element, ".//text()").map(&:value).join
  end

  def test_publishes_uncreated_hubs_without_overwriting_articles
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "article", page_date: nil, title: nil,
      status: "published", created_at: Time.now, updated_at: Time.now, published_at: Time.now,
      path: Pathname("content/pages/article.md"), body: "[[sub]] [[KORG multi/poly]] [[article]]", links: []
    )
    outbox = { "id" => "outbox-id", "page_id" => page.id, "payload" => {
      "source_url" => "https://weblog.ason.as/article", "previous_targets" => [], "current_targets" => [],
    }, }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue"
    )
    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])
    article, *hubs = services.puts
    assert_equal "article", article.fetch(:key)
    assert_includes article.fetch(:body), 'href="/sub"'
    assert_includes article.fetch(:body), 'multi%2Fpoly'
    assert_equal(["sub", "KORG multi/poly"], hubs.map { |hub| hub.fetch(:key) })
    hubs.each do |hub|
      assert_equal "*", hub.fetch(:if_none_match)
      assert_includes hub.fetch(:body), '/static/authoring/app.js'
    end
  end

  def test_publishes_verifiable_html_before_queuing_the_target_union
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "記事", page_date: nil, title: nil,
      status: "published", created_at: Time.now, updated_at: Time.now, published_at: Time.now,
      path: Pathname("content/pages/article.md"), body: "[Target](https://target.example/post)", links: []
    )
    outbox = {
      "id" => "outbox-id", "page_id" => page.id,
      "payload" => {
        "source_url" => "https://weblog.ason.as/%E8%A8%98%E4%BA%8B",
        "previous_source_url" => "https://weblog.ason.as/old-route",
        "previous_targets" => ["https://old.example/post"],
        "current_targets" => ["https://target.example/post"],
      },
    }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue"
    )

    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])
    html = services.puts.fetch(0).fetch(:body)
    head = REXML::Document.new(html[/<head>.*<\/head>/m]).root
    assert_equal "記事 | weblog.ason.as", head.elements["title"].text
    assert_equal "記事", head.elements["meta[@property='og:title']"].attributes["content"]
    assert_equal "Target", head.elements["meta[@name='description']"].attributes["content"]
    assert_equal "https://weblog.ason.as/%E8%A8%98%E4%BA%8B", head.elements["link[@rel='canonical']"].attributes["href"]
    assert_equal "https://weblog.ason.as/#{WeblogAuthoring::OgImage.key('記事')}", head.elements["meta[@property='og:image']"].attributes["content"]
    assert_equal "summary_large_image", head.elements["meta[@name='twitter:card']"].attributes["content"]
    assert_includes html, 'data-public-article="1"'
    assert_includes html, 'data-editing-href="/draft-editor?id=page-id&amp;state=public"'
    refute_includes html, "この記事を編集"
    article = REXML::Document.new(html[/<article\b.*<\/article>/m]).root
    jobs = services.messages.map { |message| JSON.parse(message.fetch(:message_body)) }
    targets = jobs.map { |job| job.fetch("target") }

    assert_includes article.attributes.fetch("class").value.split, "h-entry"
    assert_equal "記事", microformat_element(article, "p-name").text
    assert_includes microformat_text(microformat_element(article, "e-content")), "Target"
    assert_equal "https://weblog.ason.as/%E8%A8%98%E4%BA%8B",
                 microformat_element(article, "u-url").attributes.fetch("href").value
    author = microformat_element(article, "p-author")
    assert_includes author.attributes.fetch("class").value.split, "h-card"
    assert_equal "asonas", microformat_element(author, "p-name").text
    assert_includes html, '<a href="https://target.example/post">Target</a>'
    assert_includes html, '<link rel="webmention" href="/api/webmentions" />'
    assert_includes html, "外部からの言及"
    assert_equal ["https://old.example/post", "https://target.example/post"], targets
    assert_equal "https://weblog.ason.as/old-route", jobs.fetch(0).fetch("source")
    assert_equal "https://weblog.ason.as/%E8%A8%98%E4%BA%8B", jobs.fetch(1).fetch("source")
    assert_equal({ bucket: "site", key: "old-route" }, services.deletes.fetch(0))
    assert_equal "outbox-id", database.completed
    assert_nil database.failed
  end

  def test_publishes_when_desired_update_matches_at_database_precision
    updated_at = Time.iso8601("2026-09-05T14:07:20.000000000+00:00")
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "2026-09-05", page_date: nil, title: nil,
      status: "published", created_at: updated_at, updated_at:, published_at: updated_at,
      path: Pathname("content/pages/2026-09-05.md"),
      body: "[Webmention Rocks](https://webmention.rocks/test/1)", links: []
    )
    outbox = {
      "id" => "outbox-id", "page_id" => page.id,
      "payload" => {
        "desired_updated_at" => "2026-09-05T23:07:20.570575534+09:00",
        "source_url" => "https://weblog.ason.as/2026-09-05",
        "previous_source_url" => nil, "previous_targets" => [],
        "current_targets" => ["https://webmention.rocks/test/1"],
      },
    }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue"
    )

    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])

    assert_equal 1, services.puts.length
    assert_equal 1, services.messages.length
    assert_equal "outbox-id", database.completed
  end

  def test_public_article_keeps_media_and_escaped_metadata_without_editor_data
    page = WeblogAuthoring::ArticleDocument.new(
      id: "public-media", page_type: "named", name: '画像 & "動画"', title: nil,
      status: "published", created_at: Time.now, updated_at: Time.now, published_at: Time.now,
      path: Pathname("content/pages/media.md"),
      body: "読むための本文。\n\n![写真](/assets/photo.webp)\n\n![次の写真](/assets/other.webp)\n\n:::video /assets/uploads/2026/09/abc.mp4 1080x1920 :::\n\nhttps://speakerdeck.com/asonas/example", links: []
    )
    outbox = { "id" => "media", "page_id" => page.id, "payload" => { "source_url" => "https://weblog.ason.as/Media" } }
    services = Services.new
    database = Database.new(page:, outbox:)
    database.save_image_dimensions("/assets/photo.webp", width: 48, height: 32)
    WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services,
      sqs_client: services, site_bucket: "site",
      delivery_queue_url: "queue", sender_enabled: false
    ).publish(outbox)
    html = services.puts.fetch(0).fetch(:body)
    assert_includes html, '<meta property="og:title" content="画像 &amp; &quot;動画&quot;" />'
    assert_includes html, '<meta property="og:image" content="https://weblog.ason.as/assets/photo.webp" />'
    assert_includes html, 'fetchpriority="high"'
    assert_includes html, 'loading="eager"'
    assert_includes html, 'loading="lazy"'
    assert_match(/style="--image-width: 48px".*width="48" height="32"/, html)
    assert_includes html, 'class="article-reading-header article-reading-header--covered"'
    refute_includes html, 'class="article-image" style="aspect-ratio: 16 / 9"'
    universe = REXML::Document.new(html[/<div data-public-universe="[^"]*"><\/div>/]).root
    assert_equal page.route, JSON.parse(universe.attributes["data-public-universe"]).fetch("route")
    assert_includes html, 'width="1080" height="1920"'
    assert_includes html, 'href="https://speakerdeck.com/asonas/example"'
    assert_includes html, "読むための本文。"
    refute_includes html, "authoring-data"
    # メーラーは+を空白に戻さないので、件名の空白は%20でなければならない
    href = REXML::Document.new(html[%r{<p class="article-feedback">.*?</p>}]).root.elements["a"].attributes["href"]
    address, query = href.split("?", 2)
    assert_equal "mailto:asonas@muse.ai", address
    refute_includes query, "+"
    fields = URI.decode_www_form(query).to_h
    assert_equal "「画像 & \"動画\"」の感想", fields.fetch("subject")
    assert_equal "https://weblog.ason.as/Media\r\n\r\n", fields.fetch("body")
  end

  def test_structured_data_cannot_close_its_script_element
    now = Time.iso8601("2026-09-01T00:00:00Z")
    page = WeblogAuthoring::ArticleDocument.new(
      id: "structured", page_type: "named", name: "Structured", title: nil,
      status: "published", created_at: now, updated_at: now, published_at: now,
      path: Pathname("content/pages/structured.md"),
      body: "`</script><script>alert(1)</script>` と書く", links: []
    )
    outbox = { "id" => "structured", "page_id" => page.id, "payload" => { "source_url" => "https://weblog.ason.as/Structured" } }
    services = Services.new
    WeblogAuthoring::WebmentionSitePublisher.new(
      database: Database.new(page:, outbox:), s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue", sender_enabled: false
    ).publish(outbox)

    json = services.puts.fetch(0).fetch(:body)[%r{<script type="application/ld\+json">(.*?)</script>}m, 1]
    refute_includes json, "<"
    data = JSON.parse(json)
    assert_equal "BlogPosting", data.fetch("@type")
    assert_includes data.fetch("description"), "</script><script>alert(1)</script>"
    assert_equal "2026-09-01T00:00:00Z", data.fetch("datePublished")
  end

  def test_metadata_does_not_expose_spoiler_text
    now = Time.iso8601("2026-09-01T00:00:00Z")
    page = WeblogAuthoring::ArticleDocument.new(
      id: "spoiler", page_type: "named", name: "Spoiler", title: nil,
      status: "published", created_at: now, updated_at: now, published_at: now,
      path: Pathname("content/pages/spoiler.md"),
      body: "前置き ||犯人は執事|| 後書き\n\n||\n隠した段落\n||", links: []
    )
    outbox = { "id" => "spoiler", "page_id" => page.id, "payload" => { "source_url" => "https://weblog.ason.as/Spoiler" } }
    services = Services.new
    WeblogAuthoring::WebmentionSitePublisher.new(
      database: Database.new(page:, outbox:), s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue", sender_enabled: false
    ).publish(outbox)

    html = services.puts.fetch(0).fetch(:body)
    head = REXML::Document.new(html[/<head>.*<\/head>/m]).root
    json = JSON.parse(html[%r{<script type="application/ld\+json">(.*?)</script>}m, 1])
    descriptions = [
      head.elements["meta[@name='description']"].attributes["content"],
      head.elements["meta[@property='og:description']"].attributes["content"],
      json.fetch("description"),
    ]
    descriptions.each do |description|
      assert_includes description, "前置き"
      refute_includes description, "犯人"
      refute_includes description, "隠した"
      refute_includes description, "クリックして表示"
    end
    assert_includes html, "犯人は執事", "the article body itself keeps the hidden text for the reader to reveal"
  end

  def test_diary_heading_is_text_and_the_permalink_and_edit_target_are_unchanged
    heading = '表題 </script> "犬" & 猫 \& \1 #?'
    page = WeblogAuthoring::ArticleDocument.new(
      id: "diary", page_type: "date", page_date: Date.new(2026, 9, 1), title: "2026-09-01",
      heading:, status: "published", created_at: Time.iso8601("2026-09-01T03:00:00Z"),
      body: "本文 [[別の話題]]", links: []
    )
    html = publish_page(page)
    escaped = CGI.escapeHTML(heading)
    assert_includes html, %(<title>#{escaped} | weblog.ason.as</title>)
    assert_includes html, %(<meta property="og:title" content="#{escaped}" />)
    assert_includes html, '<time class="article-reading-day" datetime="2026-09-01">2026-09-01</time>'
    assert_includes html, %(<h1 class="p-name">#{escaped}</h1>)
    assert_includes html, '<link rel="canonical" href="https://weblog.ason.as/2026-09-01" />'
    assert_includes html, 'data-editing-href="/draft-editor?id=diary&amp;state=public"'
    data = JSON.parse(html[%r{<script type="application/ld\+json">(.*?)</script>}m, 1])
    assert_equal heading, data.fetch("headline")
    assert_equal "https://weblog.ason.as/2026-09-01", data.fetch("url")
  end

  def test_article_shows_publish_and_update_dates_in_japan_time
    published = Time.iso8601("2026-09-01T16:30:00Z")
    updated = Time.iso8601("2026-10-05T01:00:00Z")
    page = WeblogAuthoring::ArticleDocument.new(
      id: "dated", page_type: "named", name: "Dated", title: nil,
      status: "published", created_at: published, updated_at: updated, published_at: published,
      path: Pathname("content/pages/dated.md"), body: "本文", links: []
    )
    html = publish_page(page)

    # 16:30 UTC is already the next morning in Japan.
    assert_includes html, '<time class="dt-published" datetime="2026-09-02T01:30:00+09:00">2026年9月2日</time>'
    assert_includes html, '更新 <time class="dt-updated" datetime="2026-10-05T10:00:00+09:00">2026年10月5日</time>'
    assert_operator html.index("</header>"), :<, html.index("article-reading-dates")
  end

  def test_article_omits_update_date_on_the_publish_day_and_for_diaries
    day = Time.iso8601("2026-09-01T03:00:00Z")
    named = WeblogAuthoring::ArticleDocument.new(
      id: "same-day", page_type: "named", name: "SameDay", title: nil,
      status: "published", created_at: day, updated_at: day + 3600, published_at: day,
      path: Pathname("content/pages/same-day.md"), body: "本文", links: []
    )
    html = publish_page(named)
    assert_includes html, 'class="dt-published"'
    refute_includes html, "dt-updated"

    diary = WeblogAuthoring::ArticleDocument.new(
      id: "diary", page_type: "date", name: nil, page_date: Date.new(2026, 9, 1), title: nil,
      status: "published", created_at: day, updated_at: day, published_at: day,
      path: Pathname("content/pages/diary.md"), body: "本文", links: []
    )
    diary_html = publish_page(diary)
    assert_includes diary_html, '<h1 class="p-name">2026-09-01</h1>'
    refute_includes diary_html, 'class="article-reading-day"'
    refute_includes diary_html, "article-reading-dates"
    # Diary navigation arrives after the page; the slot keeps its space from the first paint.
    assert_includes diary_html, '<div class="diary-navigation-slot"></div>'
    refute_includes html, "diary-navigation-slot"
  end

  def publish_page(page)
    outbox = { "id" => page.id, "page_id" => page.id, "payload" => { "source_url" => "https://weblog.ason.as/#{page.route}" } }
    services = Services.new
    WeblogAuthoring::WebmentionSitePublisher.new(
      database: Database.new(page:, outbox:), s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue", sender_enabled: false
    ).publish(outbox)
    services.puts.fetch(0).fetch(:body)
  end

  def test_public_article_resolves_existing_and_missing_wiki_links
    now = Time.iso8601("2026-09-01T00:00:00Z")
    page = WeblogAuthoring::ArticleDocument.new(
      id: "source", page_type: "named", name: "Source", title: nil,
      status: "published", created_at: now, updated_at: now, published_at: now,
      path: Pathname("content/pages/source.md"),
      body: "[[KORG multi/poly]] [[未作成]]", links: []
    )
    target = WeblogAuthoring::ArticleDocument.new(
      id: "target", page_type: "named", name: "KORG multi/poly", title: nil,
      status: "published", created_at: now, updated_at: now, published_at: now,
      path: Pathname("content/pages/target.md"), body: "公開本文", links: []
    )
    outbox = { "id" => "wiki", "page_id" => page.id, "payload" => { "source_url" => "https://weblog.ason.as/Source" } }
    services = Services.new
    database = Database.new(page:, outbox:, pages: [page, target])

    WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue", sender_enabled: false
    ).publish(outbox)

    html = services.puts.fetch(0).fetch(:body)
    baseline = Database.new(page:, outbox:, pages: [page, target])
    baseline.define_singleton_method(:find_pages_by_routes) { |_routes| list_pages }
    baseline_html = WeblogAuthoring::WebmentionSitePublisher.new(
      database: baseline, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue", sender_enabled: false
    ).render_document(page, shell: services.get_object(bucket: "site", key: "static/authoring/public.html").body.read,
      source_url: "https://weblog.ason.as/Source")
    assert_equal baseline_html, html
    assert_match(%r{<a href="/KORG%20multi%2Fpoly" class="wiki-link wiki-link--existing">KORG multi/poly</a>}, html)
    assert_match(%r{<a href="/%E6%9C%AA%E4%BD%9C%E6%88%90" class="wiki-link wiki-link--missing">未作成</a>}, html)
    assert_includes html, '<meta property="og:title" content="Source" />'
  end

  def test_skips_an_outbox_for_an_older_page_update
    updated_at = Time.iso8601("2026-09-05T14:07:21+00:00")
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "2026-09-05", page_date: nil, title: nil,
      status: "published", created_at: updated_at, updated_at:, published_at: updated_at,
      path: Pathname("content/pages/2026-09-05.md"),
      body: "[Webmention Rocks](https://webmention.rocks/test/1)", links: []
    )
    outbox = {
      "id" => "outbox-id", "page_id" => page.id,
      "payload" => {
        "desired_updated_at" => "2026-09-05T23:07:20.570575534+09:00",
        "source_url" => "https://weblog.ason.as/2026-09-05",
        "previous_source_url" => nil, "previous_targets" => [],
        "current_targets" => ["https://webmention.rocks/test/1"],
      },
    }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue"
    )

    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])

    assert_empty services.puts
    assert_empty services.messages
    assert_nil database.completed
  end

  def test_unpublished_page_removes_static_routes_and_queues_removal_deliveries
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "記事", page_date: nil, title: nil,
      status: "published", created_at: Time.now, updated_at: Time.now, published_at: Time.now,
      path: Pathname("content/pages/article.md"), body: "", links: []
    )
    outbox = {
      "id" => "outbox-id", "page_id" => page.id,
      "payload" => {
        "source_url" => "https://weblog.ason.as/%E8%A8%98%E4%BA%8B",
        "previous_source_url" => "https://weblog.ason.as/old-route",
        "previous_targets" => ["https://old.example/post"], "current_targets" => [],
      },
    }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue"
    )

    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])

    assert_empty services.puts
    assert_equal(
      [{ bucket: "site", key: "記事" }, { bucket: "site", key: "old-route" }], services.deletes
    )
    jobs = services.messages.map { |message| JSON.parse(message.fetch(:message_body)) }
    assert_equal [{
      "type" => "deliver", "delivery_id" => jobs.fetch(0).fetch("delivery_id"),
      "page_id" => "page-id", "source" => "https://weblog.ason.as/old-route",
      "target" => "https://old.example/post",
    }], jobs
    assert_equal "outbox-id", database.completed
    assert_nil database.failed
  end

  def test_sender_can_remain_stopped_while_static_publishing_is_enabled
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "記事", page_date: nil, title: nil,
      status: "published", created_at: Time.now, updated_at: Time.now, published_at: Time.now,
      path: Pathname("content/pages/article.md"), body: "[Target](https://target.example/post)", links: []
    )
    outbox = {
      "id" => "outbox-id", "page_id" => page.id,
      "payload" => {
        "source_url" => "https://weblog.ason.as/%E8%A8%98%E4%BA%8B",
        "previous_source_url" => nil, "previous_targets" => [],
        "current_targets" => ["https://target.example/post"],
      },
    }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue",
      sender_enabled: false
    )

    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])

    assert_equal 1, services.puts.length
    assert_empty services.messages
    assert_equal "outbox-id", database.completed
  end

  def test_body_only_refresh_with_the_same_targets_does_not_queue_deliveries
    page = WeblogAuthoring::ArticleDocument.new(
      id: "page-id", page_type: "named", name: "記事", page_date: nil, title: nil,
      status: "published", created_at: Time.now, updated_at: Time.now, published_at: Time.now,
      path: Pathname("content/pages/article.md"), body: "本文", links: []
    )
    outbox = {
      "id" => "outbox-id", "page_id" => page.id,
      "payload" => {
        "source_url" => "https://weblog.ason.as/%E8%A8%98%E4%BA%8B",
        "previous_source_url" => "https://weblog.ason.as/%E8%A8%98%E4%BA%8B",
        "previous_targets" => ["https://target.example/post"],
        "current_targets" => ["https://target.example/post"],
      },
    }
    database = Database.new(page:, outbox:)
    services = Services.new
    publisher = WeblogAuthoring::WebmentionSitePublisher.new(
      database:, s3_client: services, sqs_client: services,
      site_bucket: "site", delivery_queue_url: "queue"
    )

    publisher.call("Records" => [{ "body" => JSON.generate("outbox_id" => "outbox-id") }])

    assert_empty services.messages
    assert_equal "outbox-id", database.completed
  end
end
