# frozen_string_literal: true

require "cgi"
require "kramdown"
require "kramdown-parser-gfm"
require "rouge"
require "uri"

require_relative "links"
require_relative "cover_image"
require_relative "embed_metadata"
require_relative "models"
require_relative "names"
require_relative "markdown_parser"

module WeblogAuthoring
  RenderedMarkdown = Struct.new(:html, :links, :problems, keyword_init: true) do
    def initialize(html:, links:, problems:)
      super(html:, links: Array(links).freeze, problems: Array(problems).freeze)
      freeze
    end
  end

  # 除いた箇所は、タグの文字にも区切りの空白にもならない文字に置き換える。空白にすると [リンク](/a)#続き が新しいタグになる
  HASHTAG_BOUNDARY = "\u{E000}"
  HASHTAG_PATTERN = /(?:\A|\s)#([^\s#\[\]\u{E000}]+)/.freeze
  HASHTAG_SYMBOLS = { apos: "'", quot: '"', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', hellip: "...", mdash: "---", ndash: "--", laquo: "<<", raquo: ">>" }.freeze

  # 平文の「 #タグ」だけを拾う。リンク・画像・コードと[[wiki]]の名前は対象にしない
  def self.extract_hashtags(body)
    source = body.to_s
    return [] unless source.include?("#")

    WeblogAuthoring.extract_wiki_links(source).reverse_each do |link|
      source = "#{source[0...link.start]}#{HASHTAG_BOUNDARY}#{source[link.end..]}"
    end
    text = +""
    visit = lambda do |node|
      case node.type
      when :text then text << node.value
      when :smart_quote, :typographic_sym then text << HASHTAG_SYMBOLS.fetch(node.value, HASHTAG_BOUNDARY)
      when :entity then text << node.options.fetch(:original, HASHTAG_BOUNDARY)
      when :footnote then visit.call(node.value)
      when :html_element
        if node.value == "input" then text << "#{HASHTAG_BOUNDARY} " # GFMのタスクリストは「[ ] 」をまとめてinputにする
        elsif %w[a img].include?(node.value) || node.children.empty? then text << HASHTAG_BOUNDARY
        else node.children.each { |child| visit.call(child) }
        end
      when :root, :footnote_def then node.children.each { |child| visit.call(child) }
      else
        if %i[codeblock codespan a img].include?(node.type) || node.children.empty?
          text << HASHTAG_BOUNDARY
        else
          node.children.each { |child| visit.call(child) }
        end
      end
      text << "\n" if Kramdown::Element.category(node) == :block
    end
    visit.call(Kramdown::Document.new(source, input: "WeblogGFM", parse_block_html: false, parse_span_html: false, smart_quotes: %w[apos apos quot quot]).root)
    text.scan(HASHTAG_PATTERN).flatten
  end

  class MarkdownRenderer
    def self.excerpt_source(body)
      source = body.to_s
      return source unless source.include?("||")

      html = new.render(source, mode: "public", feed: true).html
      CGI.unescapeHTML(html.gsub(/<[^>]*>/, " "))
    end

    WIKI_SENTINEL_PREFIX = "weblog-authoring-wiki://".freeze
    INTERNAL_REL = "noopener noreferrer".freeze
    MODES = %w[local public].freeze
    CONTEXT_KEY = :weblog_authoring_markdown_context

    def initialize(pages: [])
      @pages_by_name = {}

      Array(pages).each do |page|
        next unless page.is_a?(ArticleDocument)
        next unless page.page_type == "named"
        next if page.name.nil?

        @pages_by_name[page.name] = page
      end
    end

    def render(body, mode:, progressive: false, image_dimensions: nil, feed: false)
      validate_mode!(mode)

      source = body.to_s
      links = WeblogAuthoring.extract_wiki_links(source)
      prepared_body, wiki_targets, preparation_problems = prepare_wiki_links(source, links, mode)
      document = Kramdown::Document.new(
        prepared_body,
        input: "WeblogGFM",
        parse_block_html: false,
        parse_span_html: false,
        smart_quotes: %w[apos apos quot quot]
      )

      html, converter_warnings = SafeHtmlConverter.with_context(mode:, wiki_targets:, progressive:, image_dimensions:, image_count: 0, feed:) do
        SafeHtmlConverter.convert(document.root, document.options)
      end

      document_warnings = document.respond_to?(:warnings) ? Array(document.warnings) : []
      problems = preparation_problems + document_warnings + Array(converter_warnings)
      RenderedMarkdown.new(html:, links:, problems:)
    rescue Kramdown::Error => error
      RenderedMarkdown.new(
        html: "<pre><code>#{CGI.escapeHTML(source)}</code></pre>\n",
        links:,
        problems: [error.message]
      )
    end

    def render_page(page, backlinks:, mode:)
      validate_mode!(mode)

      rendered = render(page.body, mode:)
      sections = []
      sections << "<header class=\"page-header\"><h1>#{CGI.escapeHTML(page.display_title.to_s)}</h1></header>"
      sections << render_problems(rendered.problems) unless rendered.problems.empty?
      sections << if page.empty?
                    "<p>まだ内容がありません</p>"
                  else
                    rendered.html.chomp
                  end

      backlinks_html = render_backlinks(Array(backlinks), mode)
      sections << backlinks_html unless backlinks_html.empty?

      "<article class=\"page-view\">\n#{indent_html(sections.join("\n"), 2)}\n</article>\n"
    end

    private

    def validate_mode!(mode)
      return if MODES.include?(mode)

      raise ArgumentError, "unknown render mode: #{mode.inspect}"
    end

    def prepare_wiki_links(body, links, mode)
      prepared = body.dup
      wiki_targets = {}
      problems = []
      replacements = []

      links.each_with_index do |link, index|
        begin
          name = WeblogAuthoring.validate_page_name(link.name)
        rescue ArgumentError => error
          problems << "wiki link omitted: #{error.message}"
          replacements << [link.start, link.end, escape_markdown_text(link.name)]
          next
        end

        route = wiki_route_for(name, mode)

        token = "#{WIKI_SENTINEL_PREFIX}#{index}"
        wiki_targets[token] = { "route" => route, "label" => name, "exists" => @pages_by_name.key?(name) }
        replacements << [link.start, link.end, "[#{escape_markdown_link_label(name)}](#{token})"]
      end

      replacements.reverse_each do |start_offset, end_offset, replacement|
        prepared = "#{prepared[0...start_offset]}#{replacement}#{prepared[end_offset..] || ''}"
      end

      [prepared, wiki_targets.freeze, problems.freeze]
    end

    def wiki_route_for(name, _mode)
      page = @pages_by_name[name]
      return route_href(page.route) unless page.nil?

      "/#{WeblogAuthoring.encoded_route(name)}"
    end

    def render_problems(problems)
      items = problems.map { |problem| "<li>#{CGI.escapeHTML(problem.to_s)}</li>" }.join
      "<section class=\"markdown-problems\"><h2>問題</h2><ul>#{items}</ul></section>"
    end

    def render_backlinks(backlinks, mode)
      return "" if backlinks.empty?

      items = backlinks.map do |backlink|
        "<li>#{internal_link(backlink.display_title, route_href(backlink.route), mode)}</li>"
      end.join
      "<section class=\"backlinks\"><h2>リンク元</h2><ul>#{items}</ul></section>"
    end

    def route_href(route)
      "/#{WeblogAuthoring.encoded_route(route)}"
    end

    def internal_link(text, href, mode)
      attributes = { "href" => href }
      if mode == "local"
        attributes["target"] = "_blank"
        attributes["rel"] = INTERNAL_REL
      end

      "<a#{html_attributes(attributes)}>#{CGI.escapeHTML(text.to_s)}</a>"
    end

    def html_attributes(attributes)
      attributes.each_with_object(+"") do |(name, value), html|
        next if value.nil? || value.to_s.empty?

        html << " #{name}=\"#{CGI.escapeHTML(value.to_s)}\""
      end
    end

    def indent_html(html, spaces)
      prefix = " " * spaces
      html.each_line.map { |line| "#{prefix}#{line.chomp}" }.join("\n")
    end

    def escape_markdown_link_label(text)
      escape_markdown_text(text).gsub("(", "\\(").gsub(")", "\\)")
    end

    def escape_markdown_text(text)
      text.to_s.gsub(/([\\`\[\]()*_{}#+\-!.<>])/, '\\\\\1')
    end

    class SafeHtmlConverter < Kramdown::Converter::Html
      ALLOWED_EXTERNAL_URI = /\A(?:https?:\/\/|mailto:)[^\s]+\z/.freeze
      SAFE_INLINE_HTML = %w[del].freeze
      SAFE_INPUT_ATTRIBUTES = {
        "type" => "checkbox",
        "class" => "task-list-item-checkbox",
        "disabled" => "disabled",
      }.freeze
      SHARED_ATTRIBUTES = %w[class id].freeze
      TAG_ATTRIBUTE_WHITELIST = Hash.new(SHARED_ATTRIBUTES).merge(
        "a" => (SHARED_ATTRIBUTES + %w[href rel target title]).freeze,
        "hr" => SHARED_ATTRIBUTES.freeze,
        "input" => %w[checked class disabled type].freeze,
        "li" => SHARED_ATTRIBUTES.freeze,
        "ol" => (SHARED_ATTRIBUTES + %w[start]).freeze,
        "table" => SHARED_ATTRIBUTES.freeze,
        "td" => (SHARED_ATTRIBUTES + %w[style]).freeze,
        "th" => (SHARED_ATTRIBUTES + %w[style]).freeze
      ).freeze
      SAFE_TEXT_ALIGN_STYLE = /\Atext-align:\s*(left|right|center)\z/.freeze
      SAFE_LIST_START = /\A[1-9]\d*\z/.freeze

      class << self
        def with_context(context)
          previous = Thread.current[MarkdownRenderer::CONTEXT_KEY]
          Thread.current[MarkdownRenderer::CONTEXT_KEY] = context
          yield
        ensure
          Thread.current[MarkdownRenderer::CONTEXT_KEY] = previous
        end

        def context
          Thread.current[MarkdownRenderer::CONTEXT_KEY] || {}
        end
      end

      def convert_p(el, indent)
        if el.children.one? && el.children.first.type == :spoiler
          paragraph = Kramdown::Element.new(:p)
          paragraph.children = el.children.first.children
          return spoiler_html(convert_p(paragraph, indent), block: true)
        end
        standalone_url = standalone_url(el)
        embed_url = explicit_embed_url(standalone_url)
        video = /\A:::video (\/assets\/uploads\/\d{4}\/\d{2}\/[a-f0-9-]+\.mp4)(?: (\/assets\/uploads\/\d{4}\/\d{2}\/[a-f0-9-]+\.mp4))?(?: ([1-9]\d{0,4})x([1-9]\d{0,4}))? :::\z/.match(standalone_url.to_s)
        avc, av1, width, height = video&.captures
        if !avc && el.children.one? && el.children.first.type == :a
          href = el.children.first.attr["href"].to_s
          avc = href if %r{\A/assets/uploads/\d{4}/\d{2}/[a-f0-9-]+\.mp4\z}.match?(href)
        end
        if avc
          dimensions = width ? %( width="#{width}" height="#{height}") : ""
          sources = av1 ? %(<source src="#{av1}#t=0.001" type='video/mp4; codecs="av01.0.08M.08"' />) : ""
          player = %(<video controls playsinline preload="metadata"#{dimensions} style="aspect-ratio: #{width || 16} / #{height || 9}" data-avc="#{avc}"#{av1 ? %( data-av1="#{av1}") : ""}>#{sources}<source src="#{avc}#t=0.001" type="video/mp4" /></video>)
          return %(#{" " * indent}<figure class="article-video">#{player}</figure>\n) if self.class.context[:progressive]

          return %(#{" " * indent}#{player}\n)
        end
        media_url = embed_url || standalone_url
        youtube_id = youtube_video_id(media_url) if media_url
        bluesky_post = bluesky_post_identity(media_url) if media_url
        x_post = x_post_identity(media_url) if media_url
        if el.options[:transparent]
          inner(el, indent)
        elsif media_url && youtube_id
          youtube_player_html(youtube_id, media_url, indent)
        elsif media_url && bluesky_post
          bluesky_player_html(bluesky_post, media_url, indent)
        elsif media_url && x_post
          x_post_html(x_post, media_url, indent)
        elsif media_url && EmbedMetadataFetcher::SPEAKER_DECK_URL.match?(media_url)
          url = CGI.escapeHTML(media_url)
          %(#{" " * indent}<div class="speakerdeck-player" data-speakerdeck-player="#{url}"><a href="#{url}" target="_blank" rel="noreferrer">#{url}</a></div>\n)
        elsif embed_url
          embed_card_html(embed_url, indent)
        else
          context = self.class.context
          context[:standalone_image] = standalone_image?(el)
          begin
            format_as_block_html("p", el.attr, inner(el, indent), indent)
          ensure
            context[:standalone_image] = false
          end
        end
      end

      # 画像だけの段落。公開ページのJSが縦長の判定に使う条件と同じにそろえる
      def standalone_image?(element)
        children = element.children.reject { |child| child.type == :text && child.value.to_s.strip.empty? }
        children.one? && children.first.type == :img
      end

      def convert_spoiler(el, indent)
        spoiler_html(inner(el, indent), block: false)
      end

      def convert_spoiler_block(el, indent)
        spoiler_html(inner(el, indent), block: true)
      end

      def spoiler_html(content, block:)
        return "[スポイラー]" if self.class.context[:feed]

        tag = block ? "div" : "span"
        %(<#{tag} class="article-spoiler" data-spoiler-open="false"><#{tag} class="article-spoiler__content" aria-hidden="true" inert>#{content}</#{tag}><button type="button" class="article-spoiler__toggle" aria-expanded="false" aria-label="スポイラーを表示">クリックして表示</button></#{tag}>)
      end

      def convert_a(el, indent)
        href = el.attr["href"].to_s
        target = self.class.context.fetch(:wiki_targets, {})[href]
        if target
          state = target.fetch("exists") ? "existing" : "missing"
          attributes = { "href" => target.fetch("route"), "class" => "wiki-link wiki-link--#{state}" }
          if self.class.context[:mode] == "local"
            attributes["target"] = "_blank"
            attributes["rel"] = MarkdownRenderer::INTERNAL_REL
          end

          return format_as_span_html("a", attributes, CGI.escapeHTML(target.fetch("label")))
        end

        return format_as_span_html("a", el.attr, inner(el, indent)) if href.match?(ALLOWED_EXTERNAL_URI)

        warning("link omitted: #{href}") unless href.empty?
        inner(el, indent)
      end

      def convert_img(el, _indent)
        src = el.attr["src"].to_s
        alt = el.attr["alt"].to_s
        asset_path = CoverImage.asset_path(src)
        if self.class.context[:mode] == "public" && asset_path
          src = asset_path
          if self.class.context[:progressive]
            self.class.context[:image_count] += 1
            loading = self.class.context[:image_count] == 1 ? "eager" : "lazy"
            width, height = el.attr.values_at("width", "height")
            measured = self.class.context[:image_dimensions]&.call(src)
            width, height = measured if measured
            dimensions = [width, height].all? { |value| value.to_s.match?(/\A[1-9]\d{0,4}\z/) }
            size = dimensions ? %( width="#{width}" height="#{height}") : ""
            # 縦長の本文画像はJSの実行後に回り込むので、寸法が分かる間はHTMLの時点で同じ状態にしておく
            portrait = dimensions && self.class.context[:standalone_image] && height.to_i >= width.to_i * 1.5
            ratio = portrait ? "; --image-ratio: #{(width.to_f / height.to_i).round(5)}" : ""
            style = dimensions ? %( style="--image-width: #{width}px#{ratio}") : ""
            caption = alt.strip.empty? ? "" : %(<span class="article-image__caption">#{CGI.escapeHTML(CGI.unescapeHTML(alt))}</span>)
            return %(<span class="article-image#{portrait ? " article-image--portrait" : ""}"#{style}><img#{html_attributes('src' => src, 'alt' => alt)}#{size} loading="#{loading}" decoding="async" />#{caption}</span>)
          end
          return "<img#{html_attributes('src' => src, 'alt' => alt)} />"
        end

        warning("image omitted: #{src}")
        CGI.escapeHTML(alt.empty? ? "[image omitted]" : "[image omitted: #{alt}]")
      end

      def convert_raw(el, indent)
        warning("raw HTML escaped")

        escaped = CGI.escapeHTML(el.value.to_s)
        el.options[:category] == :block ? "#{' ' * indent}#{escaped}\n" : escaped
      end

      def convert_html_element(el, indent)
        return render_safe_html_element(el) if safe_html_element?(el)

        warning("raw HTML escaped: #{el.value}")

        escaped = CGI.escapeHTML(serialized_html_element(el))
        el.options[:category] == :block ? "#{' ' * indent}#{escaped}\n" : escaped
      end

      def convert_xml_comment(el, indent)
        convert_raw(el, indent)
      end
      alias_method :convert_xml_pi, :convert_xml_comment
      alias_method :convert_comment, :convert_xml_comment

      def convert_codeblock(el, indent)
        attr = el.attr.dup
        language = extract_code_language!(attr) || el.options[:lang]
        highlighted = highlighted_code(el.value.to_s, language)

        return highlighted_block_html(highlighted, language, attr, indent) unless highlighted.nil?

        warning("syntax highlighting fallback: #{language}") unless language.nil? || language.empty?
        fallback_codeblock_html(el.value.to_s, language, attr, indent)
      end

      def convert_codespan(el, _indent)
        format_as_span_html("code", el.attr, CGI.escapeHTML(el.value.to_s))
      end

      def convert_hr(el, indent)
        "#{' ' * indent}<hr#{sanitized_html_attributes('hr', el.attr)} />\n"
      end

      def convert_li(el, indent)
        output = (' ' * indent) << "<#{el.type}" << sanitized_html_attributes(el.type.to_s, el.attr) << ">"
        res = inner(el, indent)
        if el.children.empty? || (el.children.first.type == :p && el.children.first.options[:transparent])
          output << res << (res.match?(/\n\Z/) ? ' ' * indent : '')
        else
          output << "\n" << res << (' ' * indent)
        end
        output << "</#{el.type}>\n"
      end
      alias_method :convert_dd, :convert_li

      def format_as_span_html(name, attr, body)
        "<#{name}#{sanitized_html_attributes(name, attr)}>#{body}</#{name}>"
      end

      def format_as_block_html(name, attr, body, indent)
        "#{' ' * indent}<#{name}#{sanitized_html_attributes(name, attr)}>#{body}</#{name}>\n"
      end

      def format_as_indented_block_html(name, attr, body, indent)
        "#{' ' * indent}<#{name}#{sanitized_html_attributes(name, attr)}>\n#{body}#{' ' * indent}</#{name}>\n"
      end

      private

      def explicit_embed_url(value)
        match = value.to_s.match(/\A\[embed:(https?:\/\/[^\s\]]+)\]\z/)
        return nil unless match

        url = URI.parse(match[1])
        return nil unless %w[http https].include?(url.scheme) && url.host && url.userinfo.nil?

        url.to_s
      rescue URI::InvalidURIError
        nil
      end

      def embed_card_html(url, indent)
        escaped_url = CGI.escapeHTML(url)
        spaces = " " * indent
        %(#{spaces}<a class="embed-card embed-card--loading" data-embed-url="#{escaped_url}" href="#{escaped_url}" target="_blank" rel="noopener noreferrer"><span class="embed-card__url">#{escaped_url}</span></a>\n)
      end

      def standalone_url(element)
        return nil unless element.children.one?

        child = element.children.first
        return child.value.to_s.strip if child.type == :text
        return nil unless child.type == :a

        href = child.attr["href"].to_s
        label = child.children.map { |node| node.value.to_s }.join
        label == href ? href : nil
      end

      def youtube_video_id(raw_url)
        return nil if raw_url.nil? || raw_url.empty?

        url = URI.parse(raw_url)
        hostname = url.host.to_s.downcase.sub(/\Awww\./, "")
        video_id = if hostname == "youtu.be"
                     url.path.split("/").reject(&:empty?).first
                   elsif hostname == "youtube.com" || hostname.end_with?(".youtube.com")
                     if url.path == "/watch"
                       URI.decode_www_form(url.query.to_s).to_h["v"]
                     elsif url.path.match?(%r{\A/(?:shorts|live|embed)/})
                       url.path.split("/").reject(&:empty?)[1]
                     end
                   end
        video_id if video_id&.match?(/\A[A-Za-z0-9_-]{11}\z/)
      rescue URI::InvalidURIError
        nil
      end

      def youtube_player_html(video_id, url, indent)
        spaces = " " * indent
        escaped_url = CGI.escapeHTML(url)
        if self.class.context[:feed]
          thumbnail = "https://i.ytimg.com/vi/#{video_id}/hqdefault.jpg"
          return %(#{spaces}<a href="#{escaped_url}"><img src="#{thumbnail}" alt="YouTubeで動画を見る" loading="lazy"></a>\n)
        end

        src = "https://www.youtube.com/embed/#{video_id}?enablejsapi=1"
        thumbnail = "https://i.ytimg.com/vi/#{video_id}/maxresdefault.jpg"
        fallback_thumbnail = "https://i.ytimg.com/vi/#{video_id}/hqdefault.jpg"
        %(#{spaces}<div class="youtube-player"><iframe src="#{src}" data-youtube-player-frame title="YouTube動画" loading="lazy" allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe><a class="youtube-player__fallback" href="#{escaped_url}" target="_blank" rel="noreferrer" aria-label="YouTubeで動画を見る"><img src="#{thumbnail}" data-youtube-thumbnail-fallback="#{fallback_thumbnail}" alt="" loading="lazy"><span class="youtube-player__brand" aria-hidden="true">YouTube</span><span class="youtube-player__details"><strong>YouTubeで見る</strong><span class="youtube-player__url">#{escaped_url}</span></span></a></div>\n)
      end

      def bluesky_post_identity(raw_url)
        return nil if raw_url.nil? || raw_url.empty?

        url = URI.parse(raw_url)
        return nil unless url.scheme == "https" && url.host == "bsky.app" && url.query.nil? && url.fragment.nil?

        match = url.path.match(%r{\A/profile/(did:plc:[a-z0-9]+)/post/([a-z0-9]+)\z})
        match && [match[1], match[2]]
      rescue URI::InvalidURIError
        nil
      end

      def bluesky_player_html(identity, url, indent)
        did, rkey = identity
        spaces = " " * indent
        embed_id = "#{did}-#{rkey}"
        src = "https://embed.bsky.app/embed/#{did}/app.bsky.feed.post/#{rkey}?id=#{embed_id}"
        escaped_url = CGI.escapeHTML(url)
        %(#{spaces}<div class="bluesky-player"><iframe src="#{src}" data-bluesky-id="#{embed_id}" title="Bluesky投稿" loading="lazy" scrolling="no"></iframe><a href="#{escaped_url}" target="_blank" rel="noreferrer">#{escaped_url}</a></div>\n)
      end

      def x_post_identity(raw_url)
        return nil if raw_url.nil? || raw_url.empty?

        url = URI.parse(raw_url)
        hostname = url.host.to_s.downcase.sub(/\Awww\./, "")
        return nil unless url.scheme == "https" && %w[x.com twitter.com].include?(hostname)

        match = url.path.match(%r{\A/[A-Za-z0-9_]+/status/(\d+)/?\z})
        match && match[1]
      rescue URI::InvalidURIError
        nil
      end

      def x_post_html(post_id, url, indent)
        spaces = " " * indent
        escaped_url = CGI.escapeHTML(url)
        %(#{spaces}<div class="x-post" data-x-post-id="#{post_id}" data-x-post-url="#{escaped_url}"><a href="#{escaped_url}" target="_blank" rel="noopener noreferrer">#{escaped_url}</a></div>\n)
      end

      def safe_html_element?(el)
        return true if SAFE_INLINE_HTML.include?(el.value) && el.attr.empty?
        return false unless el.value == "input"
        return false unless el.options[:is_closed]

        allowed_attributes = SAFE_INPUT_ATTRIBUTES.dup
        checked = el.attr["checked"] == "checked"
        attributes = el.attr.dup
        attributes.delete("checked") if checked

        attributes == allowed_attributes
      end

      def serialized_html_element(el)
        opening = +"<#{el.value}"
        el.attr.each do |name, value|
          opening << %( #{name}="#{value}")
        end

        if el.options[:is_closed] && el.children.empty?
          "#{opening} />"
        else
          inner_markup = el.children.map { |child| serialized_child_markup(child) }.join
          "#{opening}>#{inner_markup}</#{el.value}>"
        end
      end

      def serialized_child_markup(child)
        case child.type
        when :raw, :text
          child.value.to_s
        when :html_element
          serialized_html_element(child)
        else
          child.children.map { |inner_child| serialized_child_markup(inner_child) }.join
        end
      end

      def render_safe_html_element(el)
        case el.value
        when "del"
          format_as_span_html("del", el.attr, inner(el, indent_for_inline_html))
        when "input"
          "<input#{sanitized_html_attributes('input', el.attr)} />"
        else
          raise ArgumentError, "unsupported safe html element: #{el.value}"
        end
      end

      def indent_for_inline_html
        0
      end

      def sanitized_html_attributes(tag_name, attributes)
        sanitized = sanitize_attributes(tag_name.to_s, attributes)
        html_attributes(sanitized)
      end

      def sanitize_attributes(tag_name, attributes)
        return {} if attributes.nil? || attributes.empty?

        allowed_names = TAG_ATTRIBUTE_WHITELIST.fetch(tag_name, SHARED_ATTRIBUTES)
        sanitized = {}

        attributes.each do |name, value|
          next if value.nil? || value.to_s.empty?

          unless allowed_names.include?(name)
            warning("attribute omitted from <#{tag_name}>: #{name}")
            next
          end

          sanitized_value = sanitize_attribute_value(tag_name, name, value.to_s)
          if sanitized_value.nil?
            warning("attribute omitted from <#{tag_name}>: #{name}")
            next
          end

          sanitized[name] = sanitized_value
        end

        sanitized
      end

      def sanitize_attribute_value(tag_name, name, value)
        case name
        when "href"
          sanitize_href(value)
        when "rel"
          value == MarkdownRenderer::INTERNAL_REL ? value : nil
        when "target"
          value == "_blank" ? value : nil
        when "type"
          tag_name == "input" && value == "checkbox" ? value : nil
        when "disabled"
          tag_name == "input" && value == "disabled" ? value : nil
        when "checked"
          tag_name == "input" && value == "checked" ? value : nil
        when "style"
          sanitize_style(tag_name, value)
        when "start"
          tag_name == "ol" && value.match?(SAFE_LIST_START) ? value : nil
        else
          value
        end
      end

      def sanitize_href(value)
        return value if value.start_with?("/")
        return value if value.match?(ALLOWED_EXTERNAL_URI)

        nil
      end

      def sanitize_style(tag_name, value)
        return nil unless %w[td th].include?(tag_name)
        return value if value.match?(SAFE_TEXT_ALIGN_STYLE)

        nil
      end

      def highlighted_code(text, language)
        return nil if language.nil? || language.empty?

        lexer = Rouge::Lexer.find_fancy(language, text)
        return nil if lexer.nil? || lexer.tag == "plaintext"

        Rouge::Formatters::HTML.new.format(lexer.lex(text))
      rescue ArgumentError, EncodingError, Rouge::Guesser::Ambiguous, Rouge::RegexLexer::InvalidRegex
        nil
      end

      def highlighted_block_html(highlighted, language, attr, indent)
        classes = [attr["class"], "language-#{language}", "highlighter-rouge"].compact.reject(&:empty?).join(" ")
        attr = attr.merge("class" => classes)
        code_attr = { "class" => "highlight" }

        "#{' ' * indent}<div#{sanitized_html_attributes('div', attr)}><pre#{sanitized_html_attributes('pre', code_attr)}><code>#{highlighted}</code></pre></div>\n"
      end

      def fallback_codeblock_html(text, language, attr, indent)
        code_attr = {}
        code_attr["class"] = "language-#{language}" unless language.nil? || language.empty?
        escaped = CGI.escapeHTML(text)

        "#{' ' * indent}<pre#{sanitized_html_attributes('pre', attr)}><code#{sanitized_html_attributes('code', code_attr)}>#{escaped}</code></pre>\n"
      end
    end
  end
end
