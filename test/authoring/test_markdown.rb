# frozen_string_literal: true

require_relative "../test_helper"
require_relative "../../lib/weblog_authoring/markdown"

class TestMarkdown < Minitest::Test
  def test_canonical_uploads_use_local_dimensions_and_are_not_external_topics
    path = "/assets/uploads/2026/09/park.webp"
    body = "![散歩](https://weblog.ason.as#{path})\n\n![外部](https://weblog.ason.as.example#{path})"
    seen = []
    rendered = WeblogAuthoring::MarkdownRenderer.new.render(body, mode: "public", progressive: true,
      image_dimensions: ->(src) { seen << src; [800, 600] })
    assert_equal [path], seen
    assert_includes rendered.html, %(src="#{path}" alt="散歩" width="800" height="600")
    assert_includes rendered.html, "[image omitted: 外部]"
    assert_equal ["https://weblog.ason.as.example#{path}"], WeblogAuthoring.extract_external_urls(body)
  end

  def test_hashtags_come_only_from_plain_text
    body = <<~MARKDOWN
      #開発 [[Wiki #見出し]] [[記録 `flag` #内部]] **#強調** #O'Reilly #R&amp;D
      [設定 `flag` #内部](/settings) [公演 #42](/show "詳細") [公演 #43](/show_(live)) [公演 #44][ref]
      ![写真 #画像](/assets/a.webp) `例 #コード` [リンク](/a)#続き \\[例 #公開](/x)

      | 記事 | メモ |
      | --- | --- |
      | [高専DJ部 #42でマシンライブをしてきた](https://weblog.ason.as/2026-06-15-kosendj-42) | #表 |

      - [ ] #買い物
      - [[開始
      - #リスト
      - 終了]]

      ~~過去の #取り消し~~ 本文[^1]

      ```sample
      #フェンス内
      ```
      #フェンス後

          #字下げ

      #末尾

      [ref]: /ref
      [^1]: 補足 #脚注
    MARKDOWN

    assert_equal %w[開発 強調 O'Reilly R&amp;D 公開 表 買い物 リスト 取り消し 脚注 フェンス後 末尾], WeblogAuthoring.extract_hashtags(body)
  end

  def test_spoilers_hide_inline_text_and_media_but_leave_code_and_escaped_markers_literal
    renderer = WeblogAuthoring::MarkdownRenderer.new
    body = "前 ||秘密 **強調**|| 後\n\n||![写真](/assets/hidden.webp)||\n\n||\n[動画](/assets/uploads/2026/10/abc-123.mp4)\n||"
    html = renderer.render(body, mode: "public", progressive: true).html
    assert_equal 3, html.scan('class="article-spoiler"').length
    assert_equal 3, html.scan('aria-expanded="false"').length
    assert_equal 3, html.scan('aria-hidden="true" inert').length
    assert_includes html, "<strong>強調</strong>"
    assert_includes html, 'src="/assets/hidden.webp"'
    assert_includes html, "<video controls"
    assert_empty renderer.render(body, mode: "public").problems
    literal = renderer.render("`||code||`\n\n```\n||fenced||\n```\n\n\\|\\|escaped||\n\n||unclosed", mode: "public").html
    refute_includes literal, 'class="article-spoiler"'
    feed = renderer.render(body, mode: "public", feed: true).html
    refute_includes feed, "秘密"
    refute_includes feed, "hidden.webp"
    refute_includes feed, "abc-123.mp4"
    excerpt = WeblogAuthoring::MarkdownRenderer.excerpt_source(body)
    refute_includes excerpt, "秘密"
    refute_includes excerpt, "hidden.webp"
    assert_includes excerpt, "前"
    assert_equal "普通の **本文**", WeblogAuthoring::MarkdownRenderer.excerpt_source("普通の **本文**")
  end

  FIXED_TIME = Time.iso8601("2026-01-01T00:00:00+09:00")

  def test_uploaded_video_links_render_as_players_without_changing_inline_links_or_code
    path = "/assets/uploads/2026/10/abc-123.mp4"
    source = "[clip.MOV](#{path})"
    renderer = WeblogAuthoring::MarkdownRenderer.new
    %w[local public].each do |mode|
      html = renderer.render(source, mode:).html
      assert_includes html, '<video controls playsinline preload="metadata"'
      assert_includes html, %(src="#{path}#t=0.001")
      refute_includes renderer.render("Download #{source}", mode:).html, "<video"
      refute_includes renderer.render("```\n#{source}\n```", mode:).html, "<video"
      refute_includes renderer.render("[clip](https://example.com/clip.mp4)", mode:).html, "<video"
    end
  end

  def test_public_render_links_bare_urls
    url = "https://jnbk.app/topics/%E6%97%A5%E8%A8%98%E3%81%AEInbox%E6%A9%9F%E8%83%BD"
    renderer = WeblogAuthoring::MarkdownRenderer.new
    assert_includes renderer.render(url, mode: "public").html, %(<a href="#{url}">#{url}</a>)

    html = renderer.render("参照：https://example.com/a_b?q=1&x=2。\n\nSee (http://example.com/a_(b)).", mode: "public").html
    assert_includes html, '<a href="https://example.com/a_b?q=1&amp;x=2">https://example.com/a_b?q=1&amp;x=2</a>。'
    assert_includes html, '(<a href="http://example.com/a_(b)">http://example.com/a_(b)</a>).'
  end

  def test_bare_urls_do_not_create_links_inside_code_or_existing_links
    url = "https://example.com/path"
    html = WeblogAuthoring::MarkdownRenderer.new.render(
      "`#{url}`\n\n```\n#{url}\n```\n\n[#{url}](https://example.org/)\n\n<#{url}>", mode: "public"
    ).html
    assert_includes html, "<code>#{url}</code>"
    assert_includes html, "<pre><code>#{url}\n</code></pre>"
    assert_includes html, %(<a href="https://example.org/">#{url}</a>)
    assert_equal 2, html.scan("<a ").length
  end

  def test_renders_uploaded_video_with_av1_and_h264_without_autoplay
    avc = "/assets/uploads/2026/09/11111111-2222-3333-4444-555555555555.mp4"
    av1 = "/assets/uploads/2026/09/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.mp4"
    renderer = WeblogAuthoring::MarkdownRenderer.new
    html = renderer.render(":::video #{avc} #{av1} :::", mode: "public").html
    assert_includes html, '<video controls playsinline preload="metadata"'
    assert_includes html, 'style="aspect-ratio: 16 / 9"'
    assert_includes html, av1 + '#t=0.001'
    portrait = renderer.render(":::video #{avc} 1080x1920 :::", mode: "public").html
    assert_includes portrait, 'width="1080" height="1920"'
    assert_includes portrait, 'style="aspect-ratio: 1080 / 1920"'
    assert_operator html.index(av1), :<, html.index('<source src="' + avc)
    refute_includes html, "autoplay"
    refute_includes html, "動画をダウンロード"
    refute_includes html, "<a "
    progressive_html = renderer.render(":::video #{avc} :::", mode: "public", progressive: true).html
    refute_includes progressive_html, "動画をダウンロード"
    refute_includes progressive_html, "<figcaption>"
    assert_includes renderer.render(":::video #{avc} :::", mode: "public").html, '<source src="' + avc
    refute_includes renderer.render(":::video https://evil.example/a.mp4 :::", mode: "public").html, "<video"
    refute_includes renderer.render("```\n:::video #{avc} :::\n```", mode: "public").html, "<video"
  end

  def test_local_render_supports_gfm_extensions_and_highlighted_wiki_links
    renderer = WeblogAuthoring::MarkdownRenderer.new(pages: [named_page("page-a")])
    rendered = renderer.render(
      <<~MARKDOWN,
        | A | B |
        | --- | --- |
        | 1 | 2 |

        - [x] done

        ~~old~~

        ```ruby
        puts 1
        ```

        [[page-a]]
      MARKDOWN
      mode: "local"
    )

    assert_equal ["page-a"], rendered.links.map(&:name)
    assert_includes rendered.html, "<table>"
    assert_includes rendered.html, 'type="checkbox"'
    assert_includes rendered.html, "<del>old</del>"
    assert_includes rendered.html, 'class="language-ruby highlighter-rouge"'
    assert_includes rendered.html, '<span class="nb">puts</span>'
    assert_includes rendered.html, 'href="/page-a"'
    assert_includes rendered.html, 'class="wiki-link wiki-link--existing"'
    assert_includes rendered.html, 'target="_blank"'
    assert_includes rendered.html, 'rel="noopener noreferrer"'
  end

  def test_marks_missing_wiki_links_separately
    rendered = WeblogAuthoring::MarkdownRenderer.new.render("[[missing]]", mode: "public")

    assert_includes rendered.html, 'href="/missing"'
    assert_includes rendered.html, 'class="wiki-link wiki-link--missing"'
  end

  def test_unknown_code_language_falls_back_to_escaped_code_block
    renderer = WeblogAuthoring::MarkdownRenderer.new

    rendered = renderer.render("```unknown\n<hi>\n```\n", mode: "local")

    assert_includes rendered.html, "<pre><code class=\"language-unknown\">"
    assert_includes rendered.html, "&lt;hi&gt;"
    refute_includes rendered.html, "highlighter-rouge"
    assert_includes rendered.problems, "syntax highlighting fallback: unknown"
  end

  def test_standalone_youtube_url_renders_as_a_player
    renderer = WeblogAuthoring::MarkdownRenderer.new

    rendered = renderer.render("https://youtu.be/dQw4w9WgXcQ\n", mode: "public")

    assert_includes rendered.html, 'class="youtube-player"'
    assert_includes rendered.html, 'src="https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1"'
    assert_includes rendered.html, 'class="youtube-player__fallback"'
    assert_includes rendered.html, 'href="https://youtu.be/dQw4w9WgXcQ"'
    assert_includes rendered.html, '>YouTubeで見る<'
    assert_includes rendered.html, 'aria-label="YouTubeで動画を見る"'
    assert_includes rendered.html, 'src="https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg"'
    assert_includes rendered.html, 'data-youtube-thumbnail-fallback="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"'
    assert_includes rendered.html, "allowfullscreen"
  end

  def test_standalone_speakerdeck_url_renders_a_player_placeholder_with_its_original_link
    renderer = WeblogAuthoring::MarkdownRenderer.new
    url = "https://speakerdeck.com/asonas/module-synths-end"

    %w[local public].each do |mode|
      rendered = renderer.render("#{url}\n", mode:)
      assert_includes rendered.html, %(data-speakerdeck-player="#{url}")
      assert_includes rendered.html, %(href="#{url}")
      assert_includes rendered.html, %(#{url}</a>)
    end

    ["See #{url}", "`#{url}`", "https://speakerdeck.com.evil.example/asonas/module-synths-end"].each do |body|
      refute_includes renderer.render(body, mode: "public").html, "data-speakerdeck-player"
    end
  end

  def test_explicit_embed_tag_renders_a_metadata_card_placeholder
    renderer = WeblogAuthoring::MarkdownRenderer.new
    url = "https://listen.style/p/juneboku-life/ep218"

    rendered = renderer.render("[embed:#{url}]\n", mode: "public")

    assert_includes rendered.html, 'class="embed-card embed-card--loading"'
    assert_includes rendered.html, %(data-embed-url="#{url}")
    assert_includes rendered.html, %(href="#{url}")
    assert_includes rendered.html, %(>#{url}</span>)
  end

  def test_standalone_x_url_renders_an_official_post_placeholder
    renderer = WeblogAuthoring::MarkdownRenderer.new
    url = "https://x.com/juneboku/status/2100598719246999748"

    rendered = renderer.render("#{url}\n", mode: "public")

    assert_includes rendered.html, 'class="x-post"'
    assert_includes rendered.html, 'data-x-post-id="2100598719246999748"'
    assert_includes rendered.html, %(data-x-post-url="#{url}")
    refute_includes rendered.html, "embed-card"
  end

  def test_embed_tag_is_only_recognized_as_a_standalone_http_url
    renderer = WeblogAuthoring::MarkdownRenderer.new

    inline = renderer.render("本文 [embed:https://example.com] 続き\n", mode: "public")
    unsafe = renderer.render("[embed:javascript:alert(1)]\n", mode: "public")

    refute_includes inline.html, "data-embed-url"
    refute_includes unsafe.html, "data-embed-url"
  end

  def test_standalone_bluesky_post_url_renders_as_an_official_embed
    renderer = WeblogAuthoring::MarkdownRenderer.new
    url = "https://bsky.app/profile/did:plc:nzhcpsryikfegc27zbimbwhq/post/3mexample"

    rendered = renderer.render("#{url}\n", mode: "public")

    assert_includes rendered.html, 'class="bluesky-player"'
    assert_includes rendered.html,
                    'src="https://embed.bsky.app/embed/did:plc:nzhcpsryikfegc27zbimbwhq/app.bsky.feed.post/3mexample?id=did:plc:nzhcpsryikfegc27zbimbwhq-3mexample"'
    assert_includes rendered.html, 'data-bluesky-id="did:plc:nzhcpsryikfegc27zbimbwhq-3mexample"'
    assert_includes rendered.html, 'title="Bluesky投稿"'
    assert_includes rendered.html, "#{url}</a>"
  end

  def test_raw_html_images_and_unsafe_links_are_not_emitted
    renderer = WeblogAuthoring::MarkdownRenderer.new

    rendered = renderer.render(
      <<~MARKDOWN,
        <script>alert(1)</script>

        ![alt](x.png)

        [attachment](./report.pdf)

        [bad](javascript:alert(1))
      MARKDOWN
      mode: "local"
    )

    refute_includes rendered.html, "<script>"
    assert_includes rendered.html, "&lt;script&gt;alert(1)&lt;/script&gt;"
    refute_includes rendered.html, "<img"
    refute_includes rendered.html, 'href="./report.pdf"'
    refute_includes rendered.html, 'href="javascript:alert(1)"'
    assert_includes rendered.html, "[image omitted: alt]"
    assert_includes rendered.problems, "image omitted: x.png"
    assert_includes rendered.problems, "link omitted: ./report.pdf"
    assert_includes rendered.problems, "link omitted: javascript:alert(1)"
  end

  def test_public_output_emits_only_local_asset_images
    renderer = WeblogAuthoring::MarkdownRenderer.new

    rendered = renderer.render(
      <<~MARKDOWN,
        ![photo & view](/assets/uploads/2026/09/example.webp)

        ![external](https://example.com/image.jpg)

        ![protocol-relative](//example.com/image.jpg)

        ![relative](../image.jpg)

        ![data](data:image/png;base64,abc)
      MARKDOWN
      mode: "public"
    )

    assert_includes rendered.html,
                    '<img src="/assets/uploads/2026/09/example.webp" alt="photo &amp; view" />'
    refute_includes rendered.html, 'src="https://example.com/image.jpg"'
    assert_includes rendered.html, "[image omitted: external]"
    assert_includes rendered.problems, "image omitted: https://example.com/image.jpg"
    assert_includes rendered.problems, "image omitted: //example.com/image.jpg"
    assert_includes rendered.problems, "image omitted: ../image.jpg"
    assert_includes rendered.problems, "image omitted: data:image/png;base64,abc"
  end

  def test_progressive_images_use_alt_as_escaped_caption_and_skip_empty_alt
    html = WeblogAuthoring::MarkdownRenderer.new.render(
      "![左手 &lt;device&gt; & 写真](/assets/photo.jpg)\n\n![](/assets/empty.jpg)",
      mode: "public", progressive: true
    ).html
    assert_includes html, 'alt="左手 &lt;device&gt; &amp; 写真"'
    assert_includes html, '<span class="article-image__caption">左手 &lt;device&gt; &amp; 写真</span>'
    assert_equal 1, html.scan('class="article-image__caption"').length
  end

  def test_standalone_portrait_images_are_marked_in_the_html_when_their_size_is_known
    sizes = { "/assets/tall.webp" => [1200, 2600], "/assets/wide.webp" => [2560, 1707], "/assets/inline.webp" => [1200, 2600], "/assets/linked.webp" => [1200, 2600] }
    html = WeblogAuthoring::MarkdownRenderer.new.render(
      "![](/assets/tall.webp)\n\n![](/assets/wide.webp)\n\n文の途中に ![](/assets/inline.webp) を置く\n\n[![](/assets/linked.webp)](https://example.com/)\n\n![](/assets/unknown.webp)",
      mode: "public", progressive: true, image_dimensions: ->(src) { sizes[src] }
    ).html
    spans = html.scan(%r{<span class="(article-image[^"]*)"([^>]*)><img[^>]*src="([^"]+)"}).to_h { |css, style, src| [src, [css, style]] }

    assert_equal "article-image article-image--portrait", spans.fetch("/assets/tall.webp").first
    assert_includes spans.fetch("/assets/tall.webp").last, "--image-ratio: 0.46154"
    assert_equal "article-image", spans.fetch("/assets/wide.webp").first
    assert_equal "article-image", spans.fetch("/assets/inline.webp").first
    assert_equal "article-image", spans.fetch("/assets/linked.webp").first
    assert_equal "article-image", spans.fetch("/assets/unknown.webp").first
  end

  def test_attribute_injection_is_stripped_across_block_inline_table_and_code_paths
    renderer = WeblogAuthoring::MarkdownRenderer.new

    rendered = renderer.render(
      <<~MARKDOWN,
        hello
        {: onclick="alert(1)"}

        [safe](https://example.com){: title="A \\"quote\\" & more" onclick="alert(2)"}

        | A |
        | --- |
        | 1 |
        {: onclick="alert(3)"}

        ```ruby
        puts 1
        ```
        {: onclick="alert(4)"}
      MARKDOWN
      mode: "local"
    )

    refute_includes rendered.html, "onclick="
    assert_includes rendered.html, "<p>hello</p>"
    assert_includes rendered.html, 'href="https://example.com"'
    assert_includes rendered.html, 'title="A &quot;quote&quot; &amp; more"'
    assert_includes rendered.html, "<table>"
    assert_includes rendered.html, 'class="language-ruby highlighter-rouge"'
    assert_includes rendered.problems, "attribute omitted from <p>: onclick"
    assert_includes rendered.problems, "attribute omitted from <a>: onclick"
    assert_includes rendered.problems, "attribute omitted from <table>: onclick"
    assert_includes rendered.problems, "attribute omitted from <div>: onclick"
  end

  def test_aligned_table_keeps_safe_alignment_style
    renderer = WeblogAuthoring::MarkdownRenderer.new

    rendered = renderer.render(
      <<~MARKDOWN,
        | Left | Right |
        | :-- | --: |
        | a | b |
      MARKDOWN
      mode: "local"
    )

    assert_includes rendered.html, 'style="text-align: left"'
    assert_includes rendered.html, 'style="text-align: right"'
    refute_includes rendered.html, "onclick="
    assert_empty rendered.problems
  end

  def test_public_render_links_saved_pages_and_uncreated_hubs
    renderer = WeblogAuthoring::MarkdownRenderer.new(pages: [named_page("page-a")])

    rendered = renderer.render("[[page-a]] [[draft page]] [[KORG multi/poly]]", mode: "public")

    assert_includes rendered.html, 'href="/page-a"'
    refute_includes rendered.html, 'target="_blank"'
    assert_includes rendered.html, 'href="/draft%20page"'
    assert_includes rendered.html, 'href="/KORG%20multi%2Fpoly"'
    assert_includes rendered.html, "draft page"
    assert_empty rendered.problems
  end

  def test_public_render_encodes_named_routes_for_wikilinks_and_backlinks
    named = named_page("Page-A")
    date = date_page("2026-01-01")
    renderer = WeblogAuthoring::MarkdownRenderer.new(pages: [named, date])

    rendered = renderer.render("[[Page-A]]", mode: "public")
    local_rendered = renderer.render("[[Page-A]]", mode: "local")
    page_html = renderer.render_page(named_page("page-b"), backlinks: [named, date], mode: "public")

    assert_includes rendered.html, 'href="/Page-A"'
    refute_includes rendered.html, 'href="/%50age-%41"'
    assert_includes local_rendered.html, 'href="/Page-A"'
    assert_includes page_html, 'href="/Page-A"'
    assert_includes page_html, 'href="/2026-01-01"'
    refute_includes page_html, 'target="_blank"'
  end

  def test_wiki_links_escape_html_in_text_and_href
    tricky = named_page('quote " & name')
    renderer = WeblogAuthoring::MarkdownRenderer.new(pages: [tricky])

    rendered = renderer.render('[[quote " & name]]', mode: "local")

    assert_includes rendered.html, 'href="/quote%20%22%20%26%20name"'
    assert_includes rendered.html, 'quote &quot; &amp; name</a>'
  end

  def test_render_page_shows_empty_message_and_backlinks
    page = named_page("page-a", body: "")
    backlink = named_page("page-b")
    renderer = WeblogAuthoring::MarkdownRenderer.new(pages: [page, backlink])

    html = renderer.render_page(page, backlinks: [backlink], mode: "local")

    assert_includes html, "<article"
    assert_includes html, "まだ内容がありません"
    assert_includes html, "リンク元"
    assert_includes html, 'href="/page-b"'
    assert_includes html, 'target="_blank"'
  end

  private

  def named_page(name, body: "本文")
    WeblogAuthoring::ArticleDocument.new(
      id: "page-#{name}",
      page_type: "named",
      name:,
      page_date: nil,
      title: nil,
      status: "draft",
      created_at: FIXED_TIME,
      updated_at: FIXED_TIME,
      published_at: nil,
      path: Pathname("/tmp/#{name}.md"),
      body:,
      links: []
    )
  end

  def date_page(date_string)
    page_date = Date.iso8601(date_string)
    WeblogAuthoring::ArticleDocument.new(
      id: "date-#{date_string}",
      page_type: "date",
      name: nil,
      page_date:,
      title: nil,
      status: "published",
      created_at: FIXED_TIME,
      updated_at: FIXED_TIME,
      published_at: FIXED_TIME,
      path: Pathname("/tmp/#{date_string}.md"),
      body: "本文",
      links: []
    )
  end
end
