/// <reference types="vite/client" />
import { HomeCards } from "../HomeCards";
import { HomeTags } from "../HomeTags";
import { SiteSearch } from "../search";

import "../publicArticle.css";
import photo1 from "../../../docs/デザイン/素材/photo1.jpg";
import photo2 from "../../../docs/デザイン/素材/photo2.jpg";

import universe from "../../../docs/デザイン/素材/universe.png";
import universeSelected from "../../../docs/デザイン/素材/universeSelected.png";
import { AuthoringIcon } from "../AuthoringIcon";
import { results, tags, timeline } from "./publicData";
import "../diaryNavigation.css";

function Actions({ home = false }) {
  return (
    <>
      <span className="header-actions">
        <a
          aria-label="このサイトについて"
          href="/about"
          className="header-action"
        >
          <svg viewBox="0 0 24 24">
            <title>ナビゲーション</title>
            <path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0ZM12 8v.01M12 12L12 16" />
          </svg>
        </a>
        {home && (
          <a
            aria-label="Atomフィード"
            className="header-action header-action--feed"
            href="/feed.xml"
          >
            <svg viewBox="0 0 24 24">
              <title>ナビゲーション</title>
              <circle cx="5" cy="19" r="1.5" />
              <path d="M4 11a9 9 0 0 1 9 9M4 5a15 15 0 0 1 15 15" />
            </svg>
          </a>
        )}
      </span>
      {!home && <SiteSearch />}
    </>
  );
}
export function Home() {
  return (
    <div className="cover-journal card-home" id="home-top">
      <style>{`
.elyx-preview .card-home,.elyx-preview .card-home a,.elyx-preview .card-home .cf-title,.elyx-preview .card-home .cf-copy p,.elyx-preview .card-home .cf-title time {font-family:"Avenir Next",sans-serif;font-weight:500}
.elyx-preview .card-home .atlas-header {position:absolute;top:0;left:0;width:100%;grid-template-columns:1fr auto 512px}
.elyx-preview .card-home .cover-journal__lead strong {line-height:108px;font-weight:400}
.elyx-preview .card-home .cover-journal__lead small {height:77px;overflow:hidden}
.elyx-preview .cf-copy p {height:86px;overflow:hidden}
.elyx-preview .card-home .card-home__tag-list {height:124px}
.elyx-preview .card-home__tags a {font-size:14px;padding:5px 10px;min-height:36px}
.elyx-preview .card-home__colophon span {margin-right:auto}
.elyx-preview .cf-grid {grid-template-columns:1fr 1fr 1fr}
.elyx-preview .cf-media .cf-cover-caption {position:absolute;bottom:0;left:0;z-index:2}
.elyx-preview .cf-photo + .cf-cover-caption {background:linear-gradient(transparent,rgba(0,0,0,.88));color:white}
`}</style>
      <header className="cover-journal__hero" data-has-cover="true">
        <picture className="cover-journal__photo">
          <img src={timeline[0].image_url ?? undefined} alt="" />
        </picture>
        <div className="atlas-header">
          <h1>
            <a href="/">weblog.ason.as</a>
          </h1>
          <div className="atlas-header__actions">
            <Actions home />
          </div>
          <div className="atlas-header__search">
            <SiteSearch />
          </div>
        </div>
        <div className="cover-journal__lead">
          <strong>
            <a href="/2026-12-21">{timeline[0].title}</a>
          </strong>
          <small>{timeline[0].excerpt}</small>
        </div>
      </header>
      <HomeTags status="ready" tags={tags} />
      <section className="card-home__content">
        <HomeCards entries={timeline} />
        <nav className="card-home__paging">
          <button type="button" disabled>
            ← 新しい投稿
          </button>
          <button type="button">古い投稿 →</button>
        </nav>
      </section>
      <footer className="card-home__footer">
        <div className="card-home__footer-heading">
          <h2>過去の記事</h2>
          <a href="#home-top">ページの先頭へ ↑</a>
        </div>
        <div className="card-home__years">
          {[2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019].map((year) => (
            <details key={year} open={year === 2026}>
              <summary>
                {year}
                <span>年</span>
              </summary>
              {year === 2026 && (
                <div className="card-home__months">
                  {Array.from({ length: 12 }, (_, i) => {
                    const m = String(i + 1).padStart(2, "0");
                    return (
                      <a key={m} href={`/?month=2026-${m}`}>
                        {m}
                        <small>月</small>
                      </a>
                    );
                  })}
                </div>
              )}
            </details>
          ))}
        </div>
        <div className="card-home__colophon">
          <span>weblog.ason.as</span>
          <a href="/about">このサイトについて</a>
          <a href="/feed.xml">RSS</a>
          <div className="home-auth">
            <a
              href="/api/auth/github?return_to=%2F"
              aria-label="GitHubでログイン"
              title="GitHubでログイン"
            >
              <svg viewBox="0 0 24 24">
                <title>GitHub</title>
                <path d="M12 .7a11.5 11.5 0 0 0-3.64 22.41c.58.11.79-.25.79-.56v-2.23c-3.22.7-3.9-1.37-3.9-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.72 1.27 3.38.97.1-.75.4-1.27.74-1.56-2.57-.29-5.27-1.29-5.27-5.68 0-1.26.45-2.28 1.2-3.09-.12-.29-.52-1.47.11-3.05 0 0 .98-.31 3.16 1.18A11 11 0 0 1 12 6.12c.98 0 1.95.13 2.86.39 2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.76.11 3.05.75.81 1.2 1.83 1.2 3.09 0 4.4-2.71 5.38-5.29 5.67.42.36.79 1.06.79 2.14v3.27c0 .31.21.68.8.56A11.5 11.5 0 0 0 12 .7Z"></path>
              </svg>
            </a>
          </div>
        </div>
      </footer>
      <section className="home-guide">
        <h2>このサイトについて</h2>
        <p>
          asonasの日記とエッセイの置き場所です。日付をタイトルにしたページには、その日に見たものや考えたことを書き留めています。ひとつの話題を追いかけたいときは、本文に出てくる名前をたどってみてください。別の日の日記で同じものをどう見ていたか、前後の記事を行き来して読めます。
        </p>
        <h3>このサイトができるまで</h3>
        <p>
          <a href="/weblog.ason.asのしくみ">weblog.ason.asのしくみ</a>
          では、ブラウザでページを開いてから記事が届くまでを、使っているサービスの順にたどれます。いま読んでいる日記をどうやって配信しているのか、作っている本人が書いた記録です。
        </p>
        <p>
          <a href="/weblog.ason.asのインボックス">
            weblog.ason.asのインボックス
          </a>
          は、日記に貼りたいものを集める場所についてのメモです。Blueskyで見かけた投稿や、自分がいいねを付けたものを、あとから日記を書くときに取り出す様子を紹介しています。
        </p>
        <p>
          書く側からこのサイトを眺めた記録が
          <a href="/weblog.ason.asの書き心地">weblog.ason.asの書き心地</a>
          です。以前のScrapboxから日記を引っ越した経緯や、記事の下に表示される関連ページの図については、
          <a href="/about">このサイトについて</a>にまとめています。
        </p>
        <h3>新しく書いたものを読む</h3>
        <p>
          <a href="/feed.xml">Atomフィード</a>
          をフィードリーダーに登録すると、サイトを開き直さなくても記事の更新を追えます。過去のページをURLから探すときには
          <a href="/sitemap.xml">サイトマップ</a>
          も使えます。記事の感想や表示の不具合は、
          <a href="mailto:asonas@muse.ai">asonas@muse.ai</a>
          へメールでお送りください。届いたメールはasonasと、asonasのAIアシスタントのmuseが読みます。各記事の末尾にも、件名に記事名を入れた感想のリンクがあります。ご自身のサイトからその記事へWebmentionを送る形でも受け取れます。
        </p>
      </section>
    </div>
  );
}
export function ReadingHeader() {
  return (
    <header className="site-header">
      <nav className="header-nav">
        <a href="/">weblog.ason.as</a>
        <Actions />
      </nav>
    </header>
  );
}

// Desktop reading and search shells mirror the loaded public routes, not the editor preview.
const publicStyles = `
.elyx-preview .reading-screen {position:relative;width:1440px;background:white;color:black}
.elyx-preview .reading-screen .site-header {position:absolute;top:0;left:0;width:1440px;max-width:none;padding:12px 32px;height:68px;color:black;z-index:30;background:rgba(255,255,255,.78)}
.elyx-preview .reading-screen .header-nav {display:flex;align-items:center;gap:16px;width:100%;max-width:none;height:44px}
.elyx-preview .reading-screen .header-nav>a {flex:1;color:black;font-size:22px;font-weight:650}
.elyx-preview .reading-screen .site-search {position:relative;width:512px;order:1;height:44px}
.elyx-preview .reading-screen .site-header .site-search__desktop {position:relative;top:0;left:0;transform:none;width:512px;min-width:0}
.elyx-preview .reading-screen .site-search__field {height:44px;background:#eee;border:none}
.elyx-preview .reading-screen,.elyx-preview .reading-screen .public-article-body,.elyx-preview .reading-screen .article-reading-header h1 {font-family:"Avenir Next",sans-serif;font-weight:500}
.elyx-preview .reading-screen .header-actions {order:2;color:blue}
.elyx-preview .reading-screen .header-action {color:blue;border:0;background:transparent}
.elyx-preview .reading-screen .article-reading-header--covered h1 {position:absolute;bottom:0;left:80px;width:1280px;font-family:"Avenir Next",sans-serif;font-size:90px;line-height:108px;padding:30px 40px 40px;font-weight:400;letter-spacing:0;color:white;z-index:3}
.elyx-preview .reading-screen .article-reading-header--covered:after {background:linear-gradient(transparent,rgba(0,0,0,.85))}
.elyx-preview .reading-screen .public-article-body {width:736px;margin:60px auto 0;padding:0;font-size:18px;line-height:1.9}
.elyx-preview .public-article-body a,.elyx-preview .reading-screen .article-feedback a {color:#0000ff;text-decoration:underline}
.elyx-preview .public-article-body a.wiki-link--existing {color:oklch(0.42 0.105 190)}
.elyx-preview .public-article-body a.wiki-link--missing {color:#595959;text-decoration:underline dotted}
.elyx-preview .reading-screen .diary-navigation {width:736px;grid-template-columns:1fr 1fr}
.elyx-preview .reading-screen .diary-navigation time {color:blue}
.elyx-preview .results-screen .site-header {position:relative;background:white;padding:12px 16px}
.elyx-preview .results-screen .header-nav>a {font-size:18px}
.elyx-preview .results-screen .site-search__field input {font-size:18px}
.elyx-preview .results-screen .site-search {display:none}
.elyx-preview .results-screen .search-page {width:832px;margin:auto;padding:32px 16px 64px}
.elyx-preview .results-screen .search-page h1 {font-size:57.6px;line-height:1.2;margin:0 0 24px}
.elyx-preview .results-screen .site-search__results a {display:flex;flex-direction:column;gap:8px;color:black;padding:16px 0;text-decoration:none}
.elyx-preview .results-screen .site-search__results a span {font-size:14px;line-height:1.75;color:#595959;white-space:normal;max-height:73.5px;overflow:hidden}
`;
export function Article() {
  return (
    <div className="reading-screen">
      <style>{publicStyles}</style>
      <ReadingHeader />
      <article
        className="article-workspace article-workspace--reading webmention-static-page h-entry"
        data-public-article="1"
      >
        <header
          className="article-reading-header article-reading-header--covered"
          data-media-state="ready"
        >
          <img src={timeline[2].image_url ?? undefined} alt="" />
          <h1 className="p-name">2026-12-18</h1>
        </header>
        <div className="e-content ProseMirror public-article-body">
          <section
            className="article-piece"
            id="piece-3bd93d05-38d7-442a-8ad9-ad8ef64d7c9a"
          >
            <p>
              <a
                href="/KOJIMA%20PRODUCTIONS%2010th%20ANNIVERSARY%20EXHIBITION%20BEYOND%20THE%20STRAND%EF%BC%9A%E5%89%B5%E9%80%A0%E3%81%A8%E6%8C%91%E6%88%A6%E3%81%AE%E8%88%AA%E8%B7%AF"
                className="wiki-link wiki-link--existing"
              >
                KOJIMA PRODUCTIONS 10th ANNIVERSARY EXHIBITION BEYOND THE
                STRAND：創造と挑戦の航路
              </a>
              <br />
              <a href="https://beyondthestrand.kojimaproductions.jp/ja/">
                https://beyondthestrand.kojimaproductions.jp/ja/
              </a>
              <br />
              行ってきた12月20日までなので健康診断のついでに行ってきた。
            </p>

            <div className="article-image-text-group">
              <p>
                <img
                  src={timeline[2].image_url ?? undefined}
                  alt=""
                  style={{ display: "block", width: 736, height: 414 }}
                />
              </p>
            </div>

            <div className="article-image-text-group">
              <p>
                <img
                  src={photo1}
                  alt=""
                  style={{ display: "block", width: 736, height: 414 }}
                />
              </p>
              <p>細かい感想は後日かな（ねむい…）</p>
            </div>
          </section>
          <hr />
          <section
            className="article-piece"
            id="piece-d30b159f-6b2b-41e3-874d-b440a035619e"
          >
            <div className="article-image-text-group">
              <p>
                <img
                  src={photo2}
                  alt=""
                  style={{ display: "block", width: 298, height: 128 }}
                />
              </p>
              <p>
                仕事、やっぱ認知の仕方に問題があるなぁとおもってまずはブラウザのタブを整理する拡張をつくってみた。
                <br />
                できることは、
              </p>
            </div>

            <ul>
              <li>
                ホスト名でまずはタブグループを作っておくと一致するホスト名のタブを自動でそのグループにいれる
              </li>
              <li>すでに開いているタブがあれば同じタブは開かない</li>
              <li>開かないがタブグループの中では上に移動する。</li>
            </ul>

            <p>
              ぐらい、かなぁ。こういうツールは仕事の片手間に作ってしまうことがおおい。ToDoにいれてあとでやるってよりもシュッとpaneを起動してやりたいことを伝えるとだいたい揃う。
            </p>

            <p>
              あとタブの検索もしたいのだけど、タブがすでに閉じられていることもあるのでAlfredから仕事で使っているブラウザの履歴から過去開いたタブを曖昧検索できるようにしてみたりとか。
            </p>

            <p>
              タブを開くことで記憶を維持することは諦めて仕事はすべてMarkdownで管理するようにしていてSSDが破壊されることが無い限りは大丈夫。ブラウザがタブを揮発させても問題ないという状態。
            </p>

            <p>
              <a href="/GTD" className="wiki-link wiki-link--existing">
                GTD
              </a>
              を徹底するような感じでとにかく頭に乗っかり続けるとつらいのでどんどん外部記憶装置においていく。
            </p>

            <p>
              次は外部記憶装置に出したときにその次のアクションを考えるのをAIにやらせたい。
            </p>
          </section>
          <p>
            <a
              href="/%E9%87%91%E6%9B%9C%E6%97%A5"
              className="wiki-link wiki-link--missing"
            >
              金曜日
            </a>{" "}
            <a href="/202612" className="wiki-link wiki-link--missing">
              202612
            </a>{" "}
            <a href="/1218" className="wiki-link wiki-link--missing">
              1218
            </a>{" "}
            <a
              href="/%E6%97%A5%E8%A8%98"
              className="wiki-link wiki-link--existing"
            >
              日記
            </a>
          </p>
        </div>
        <p className="article-feedback">
          <a href="mailto:asonas@muse.ai">この記事の感想をメールで送る</a>。
          <small>
            届いたメールはasonasと、AIアシスタントのmuseが読みます。
          </small>
        </p>
        <nav className="diary-navigation" aria-label="日記の前後">
          <a href="/2026-12-19" className="diary-navigation__newer">
            <span>← 次の日記</span>
            <time dateTime="2026-12-19">2026年12月19日</time>
          </a>
          <a href="/2026-12-17" className="diary-navigation__older">
            <span>前の日記 →</span>
            <time dateTime="2026-12-17">2026年12月17日</time>
          </a>
        </nav>
      </article>
    </div>
  );
}
// The live force layout and its portal are captured after settling in Chrome.
export function Universe({ selected = false }: { selected?: boolean }) {
  return (
    <section
      className="ug-root"
      style={{ width: 1200, margin: "64px 120px 100px" }}
    >
      <div className="ug-divider" />
      <div className="ug-intro">
        <h2>この記事のつながり</h2>
        <p>
          この記事のリンク先と、この記事にリンクしている記事です。点を選ぶと詳細が開きます。
        </p>
      </div>
      <img
        src={selected ? universeSelected : universe}
        width={1200}
        height={selected ? 852 : 985}
        alt={
          selected
            ? "2026-12-19 の記事プレビュー"
            : "2026-12-18 から GTD、日記、金曜日などへのつながり"
        }
      />
      <footer className="ug-footer">
        <button type="button">続きを読み込む</button>
      </footer>
    </section>
  );
}
export function SearchResults() {
  return (
    <div className="reading-screen results-screen">
      <style>{publicStyles}</style>
      <ReadingHeader />
      <section className="search-page">
        <h1>記事を検索</h1>
        <div className="site-search__field">
          <AuthoringIcon name="search" />
          <input
            type="search"
            aria-label="記事を検索"
            value="RubyKaigi"
            readOnly
          />
          <button type="button" aria-label="入力を消去">
            <AuthoringIcon name="close" />
          </button>
        </div>
        <section className="site-search__results">
          {results.map((result) => (
            <a key={result.route} href={`/${encodeURIComponent(result.route)}`}>
              <strong>{result.title}</strong>
              <span>{result.excerpt}</span>
            </a>
          ))}
        </section>
      </section>
    </div>
  );
}
