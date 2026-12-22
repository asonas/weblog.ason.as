# frozen_string_literal: true

require "cgi"
require "digest"
require "erb"
require "json"
require "securerandom"
require "time"
require "uri"

require_relative "markdown"
require_relative "cover_image"
require_relative "cover_variants"
require_relative "og_image"
require_relative "names"

module WeblogAuthoring
  class WebmentionSitePublisher
    FEEDBACK_ADDRESS = "asonas@muse.ai"
    TOKYO_OFFSET = "+09:00"

    def initialize(database:, s3_client:, sqs_client:, site_bucket:, delivery_queue_url:, sender_enabled: true)
      @database = database
      @s3_client = s3_client
      @sqs_client = sqs_client
      @site_bucket = site_bucket
      @delivery_queue_url = delivery_queue_url
      @sender_enabled = sender_enabled
    end

    def call(event)
      outboxes = if event.key?("Records")
                   event.fetch("Records").map do |record|
                     payload = JSON.parse(record.fetch("body"))
                     @database.webmention_outbox(payload.fetch("outbox_id"))
                   end.compact
                 else
                   @database.pending_webmention_outbox(limit: 100)
                 end
      outboxes.each { |outbox| publish(outbox) }
    end

    def publish(outbox)
      page = @database.find(outbox.fetch("page_id"))
      raise KeyError, "Webmention outbox page not found" unless page
      desired_updated_at = outbox.dig("payload", "desired_updated_at")
      return if desired_updated_at && page.updated_at.to_i != Time.iso8601(desired_updated_at).to_i

      old_route = previous_route(outbox.fetch("payload"), current_route: page.route)
      unless page.status == "published" && !page.empty?
        routes = [page.route, old_route].compact.uniq
        routes.each { |route| @s3_client.delete_object(bucket: @site_bucket, key: route) }
        completed = @database.complete_webmention_outbox(
          outbox.fetch("id"), revision: outbox.dig("payload", "revision")
        )
        enqueue_deliveries(outbox) if completed && @sender_enabled
        return
      end

      shell = site_shell
      CoverVariants.new(s3_client: @s3_client, bucket: @site_bucket).create(CoverImage.resolve(page))
      html = render_document(page, shell:, source_url: outbox.fetch("payload").fetch("source_url"))

      @s3_client.put_object(
        bucket: @site_bucket, key: page.route, body: html,
        content_type: "text/html; charset=utf-8", cache_control: "public, max-age=0, must-revalidate"
      )
      @s3_client.delete_object(bucket: @site_bucket, key: old_route) if old_route
      publish_linked_hubs(page)
      completed = @database.complete_webmention_outbox(
        outbox.fetch("id"), revision: outbox.dig("payload", "revision")
      )
      enqueue_deliveries(outbox) if completed && @sender_enabled
    rescue StandardError
      @database.fail_webmention_outbox(outbox.fetch("id"))
      raise
    end

    def render_document(page, shell:, source_url:)
      body = render_page(page, source_url:)
      html = shell.sub('<div id="authoring-root"></div>') { %(<div id="authoring-root">#{body}</div>) }
      raise "site shell does not contain authoring-root" if html == shell
      html.sub(/<title>.*?<\/title>/m, "")
        .sub("</head>") { "#{page_metadata(page, source_url)}</head>" }
    end

    def render_page_mentions(id)
      render_mentions(@database.approved_webmentions_for_page(id))
    end

    def render_linked_page(route)
      WeblogAuthoring.validate_page_name(route)
      pages = @database.list_pages.select { |page| page.links.any? { |link| link.name == route } }
      return nil if pages.empty?

      shell = yield

      title = CGI.escapeHTML(route)
      links = pages.map do |page|
        %(<li><a href="/#{WeblogAuthoring.encoded_route(page.route)}">#{CGI.escapeHTML(page.display_title)}</a></li>)
      end.join
      universe = CGI.escapeHTML(JSON.generate({ route:, id: "", wiki: [], urls: [] }))
      body = <<~HTML
        <article class="article-workspace article-workspace--reading" data-public-article="1" data-editing-href="/draft-editor?title=#{WeblogAuthoring.encoded_route(route)}">
          <header class="article-reading-header"><h1 class="p-name">#{title}</h1></header>
          <div class="editor-canvas"><section class="public-article-body" aria-labelledby="related-pages-heading">
            <h2 id="related-pages-heading">関連する記事</h2><ul>#{links}</ul>
          </section></div>
          <div data-public-universe="#{universe}"></div>
        </article>
      HTML
      shell.sub('<div id="authoring-root"></div>') { %(<div id="authoring-root">#{body}</div>) }
        .sub(/<title>.*?<\/title>/m) { "<title>#{title} | weblog.ason.as</title>" }
    rescue ArgumentError
      nil
    end

    private

    def publish_linked_hubs(page)
      saved_routes = @database.list_pages.reject(&:empty?).map(&:route)
      names = WeblogAuthoring.extract_wiki_links(page.body).filter_map do |link|
        WeblogAuthoring.validate_page_name(link.name)
      rescue ArgumentError
        nil
      end.uniq - saved_routes
      return [] if names.empty?

      shell = @s3_client.get_object(bucket: @site_bucket, key: "index.html").body.read
      names.each do |name|
        @s3_client.put_object(
          bucket: @site_bucket, key: name, body: shell,
          content_type: "text/html; charset=utf-8", cache_control: "public, max-age=0, must-revalidate",
          if_none_match: "*"
        )
      rescue Aws::S3::Errors::PreconditionFailed
        # A saved article or an existing hub must not be overwritten.
        next
      end
    end

    def site_shell
      @s3_client.get_object(bucket: @site_bucket, key: "static/authoring/public.html").body.read
    end

    def previous_route(payload, current_route:)
      source = payload["previous_source_url"]
      return nil if source.to_s.empty?

      route = URI.decode_www_form_component(URI.parse(source).path.sub(%r{\A/}, ""))
      route.empty? || route == current_route ? nil : route
    rescue URI::InvalidURIError, ArgumentError
      nil
    end

    def render_page(page, source_url:)
      dimensions = {}
      names = WeblogAuthoring.extract_wiki_links(page.body).map(&:name).uniq
      rendered = MarkdownRenderer.new(pages: @database.find_pages_by_routes(names)).render(
        page.body, mode: "public", progressive: true,
        image_dimensions: ->(src) { dimensions.fetch(src) { dimensions[src] = @database.find_image_dimensions(src) } }
      )
      body_html = rendered.html.chomp
      if page.pieces
        renderer = MarkdownRenderer.new(pages: @database.find_pages_by_routes(names))
        body_html = page.pieces.map do |piece|
          piece_html = renderer.render(piece.fetch("body"), mode: "public", progressive: true, image_dimensions: ->(src) { dimensions.fetch(src) { dimensions[src] = @database.find_image_dimensions(src) } }).html
          %(<section class="article-piece" id="piece-#{CGI.escapeHTML(piece.fetch('id'))}">#{piece_html}</section>)
        end.join("\n<hr>\n")
        tags = Array(page.tags).map { |tag| "[[#{tag}]]" }.join(" ")
        body_html += renderer.render(tags, mode: "public", progressive: true).html unless tags.empty?
      end
      mentions = @database.approved_webmentions_for_page(page.id)
      escaped_source_url = CGI.escapeHTML(source_url)
      author_url = CGI.escapeHTML(URI.join(source_url, "/").to_s)
      editing_href = CGI.escapeHTML("/draft-editor?id=#{WeblogAuthoring.encoded_route(page.id)}&state=public")
      cover = CoverImage.resolve(page)
      cover_html = cover ? %(<img src="#{CGI.escapeHTML(cover)}" alt="" fetchpriority="high" />) : ""
      <<~HTML
        <article class="article-workspace article-workspace--reading webmention-static-page h-entry" data-public-article="1" data-editing-href="#{editing_href}">
          <header class="article-reading-header#{cover ? ' article-reading-header--covered' : ''}">
            #{cover_html}
            #{render_heading(page)}
            <a class="u-url" href="#{escaped_source_url}" hidden="">記事のパーマリンク</a>
            <span class="p-author h-card" hidden=""><a class="p-name u-url" href="#{author_url}">asonas</a></span>
          </header>
          #{render_dates(page)}
          <div class="editor-canvas"#{body_html.empty? ? ' hidden=""' : ''}><div class="e-content ProseMirror public-article-body">
            #{body_html}
          </div>
          </div>
          #{render_feedback(page, source_url)}
          #{page.page_type == "date" ? '<div class="diary-navigation-slot"></div>' : ""}
          #{render_mentions(mentions)}
          <div data-public-universe="#{CGI.escapeHTML(JSON.generate({ route: page.route, id: page.id, wiki: rendered.links.map(&:name).uniq, urls: WeblogAuthoring.extract_external_urls(page.body.to_s) }))}"></div>
        </article>
      HTML
    end

    def render_heading(page)
      title = %(<h1 class="p-name">#{CGI.escapeHTML(page.display_title.to_s)}</h1>)
      return title unless page.page_type == "date" && !page.heading.to_s.empty?

      day = CGI.escapeHTML(page.route)
      %(<div class="article-reading-title"><time class="article-reading-day" datetime="#{day}">#{day}</time>#{title}</div>)
    end

    def page_metadata(page, source_url)
      title = CGI.escapeHTML(page.display_title.to_s)
      # feed: true keeps text hidden with || || out of previews and search snippets.
      rendered = MarkdownRenderer.new.render(page.body, mode: "public", feed: true)
      description = CGI.escapeHTML(CGI.unescapeHTML(rendered.html.gsub(/<[^>]*>/, " ")).gsub(/\s+/, " ").strip[0, 160])
      url = CGI.escapeHTML(source_url)
      cover = CoverImage.resolve(page)
      image = URI.join(source_url, cover || "/#{OgImage.key(page.display_title)}").to_s
      # The generated title image has a known size. A cover's size is not looked up here.
      dimensions = cover ? "" : %(<meta property="og:image:width" content="#{OgImage::WIDTH}" />\n<meta property="og:image:height" content="#{OgImage::HEIGHT}" />)
      <<~HTML
        <title>#{title} | weblog.ason.as</title>
        <meta name="description" content="#{description}" />
        <link rel="canonical" href="#{url}" />
        <meta property="og:type" content="article" />
        <meta property="og:site_name" content="weblog.ason.as" />
        <meta property="og:title" content="#{title}" />
        <meta property="og:description" content="#{description}" />
        <meta property="og:url" content="#{url}" />
        <meta property="og:image" content="#{CGI.escapeHTML(image)}" />
        #{dimensions}
        <meta name="twitter:card" content="summary_large_image" />
        #{structured_data(page, source_url, CGI.unescapeHTML(description), image)}
      HTML
    end

    def structured_data(page, source_url, description, image)
      data = {
        "@context" => "https://schema.org", "@type" => "BlogPosting",
        "headline" => page.display_title.to_s, "description" => description, "url" => source_url,
        "mainEntityOfPage" => source_url, "inLanguage" => "ja",
        "datePublished" => (page.published_at || page.created_at)&.iso8601,
        "dateModified" => (page.updated_at || page.published_at || page.created_at)&.iso8601,
        "image" => image,
        "author" => { "@type" => "Person", "name" => "asonas", "url" => "https://ason.as" },
      }.compact
      # JSONの中の</script>でscript要素が閉じないよう、<をエスケープする
      %(<script type="application/ld+json">#{JSON.generate(data).gsub("<") { "\\" + "u003c" }}</script>)
    end

    # 日記は日付がタイトルなので繰り返さない。日付は読者の暦（日本時間）で表す
    def render_dates(page)
      return "" if page.page_type == "date"

      published = page.published_at || page.created_at
      return "" unless published

      html = date_element(published, "dt-published")
      updated = page.updated_at
      if updated && updated.getlocal(TOKYO_OFFSET).to_date != published.getlocal(TOKYO_OFFSET).to_date
        html += %( <span class="article-reading-dates__updated">更新 #{date_element(updated, "dt-updated")}</span>)
      end
      %(<p class="article-reading-dates">#{html}</p>)
    end

    def date_element(time, css_class)
      local = time.getlocal(TOKYO_OFFSET)
      %(<time class="#{css_class}" datetime="#{local.iso8601}">#{local.year}年#{local.month}月#{local.day}日</time>)
    end

    # RFC 6068のmailtoは空白を+ではなく%20で、改行をCRLFで表す
    def render_feedback(page, source_url)
      subject = ERB::Util.url_encode("「#{page.display_title}」の感想")
      body = ERB::Util.url_encode("#{source_url}\r\n\r\n")
      href = CGI.escapeHTML("mailto:#{FEEDBACK_ADDRESS}?subject=#{subject}&body=#{body}")
      %(<p class="article-feedback"><a href="#{href}">この記事の感想をメールで送る</a>。<small>届いたメールはasonasと、AIアシスタントのmuseが読みます。</small></p>)
    end

    def render_mentions(mentions)
      return "" if mentions.empty?

      items = mentions.map do |mention|
        title = mention["title"].to_s.empty? ? mention.fetch("source_url") : mention.fetch("title")
        site = mention["site_name"].to_s
        <<~HTML.chomp
          <li><a href="#{CGI.escapeHTML(mention.fetch('source_url'))}">#{CGI.escapeHTML(title)}</a>#{site.empty? ? '' : "<small>#{CGI.escapeHTML(site)}</small>"}</li>
        HTML
      end.join("\n")
      <<~HTML
        <section class="external-mentions" aria-labelledby="external-mentions-heading">
          <h2 id="external-mentions-heading">外部からの言及</h2>
          <ul>#{items}</ul>
        </section>
      HTML
    end

    def enqueue_deliveries(outbox)
      payload = outbox.fetch("payload")
      current_source = payload.fetch("source_url")
      previous_source = payload["previous_source_url"] || current_source
      return if previous_source == current_source &&
                payload.fetch("previous_targets").sort == payload.fetch("current_targets").sort

      deliveries = payload.fetch("previous_targets").map { |target| [previous_source, target] }
      deliveries.concat(payload.fetch("current_targets").map { |target| [current_source, target] })
      deliveries.uniq.each do |source, target|
        delivery_id = SecureRandom.uuid
        @sqs_client.send_message(
          queue_url: @delivery_queue_url,
          message_body: JSON.generate(
            "type" => "deliver", "delivery_id" => delivery_id,
            "page_id" => outbox.fetch("page_id"), "source" => source, "target" => target
          ),
          message_group_id: Digest::SHA256.hexdigest("#{source}\0#{target}"),
          message_deduplication_id: delivery_id
        )
      end
    end
  end
end
