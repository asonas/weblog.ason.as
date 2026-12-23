import { AuthoringIcon } from "../AuthoringIcon";
import { DraftArticleMenu } from "../DraftArticleMenu";
import { DraftNavigation } from "../DraftNavigation";
import { ReadingHeader } from "./PublicScreens";
import { timeline } from "./publicData";

// Loaded desktop states without starting a draft session or requesting private data.
const title = "朝の商店街を歩く";
const paragraphs = [
  "いつもより一時間早く目が覚めた。まだ街が静かなうちに、カメラを持って散歩に出た。",
  "駅に向かう人の流れとは逆に、川沿いの道を歩いて商店街へ向かう。",
  "パン屋の開く時間",
  "店の前を通りかかると、ちょうどシャッターが上がった。焼きたてのパンの匂いが通りに広がっていく。",
  "食パンを一斤買い、帰りは公園を抜けていくことにした。",
];
const rows = [{ title, route: "morning-walk" }, ...timeline.slice(0, 6)];
const layout = `
.elyx-preview .screen {position:relative;height:960px;min-height:960px;overflow:hidden;padding-left:224px}
.elyx-preview .screen .draft-navigation {position:absolute;left:0;top:0;bottom:0;height:960px;width:224px}
.elyx-preview .draft-admin .draft-navigation a[data-action=articles] {color:var(--authoring-nav-selected);background:var(--quiet-fill);box-shadow:inset 2px 0 var(--authoring-nav-selected)}
.elyx-preview .screen .draft-navigation a[data-action=home] {color:var(--ink);background:transparent;box-shadow:none}
.elyx-preview .draft-admin.screen,.elyx-preview .draft-admin.screen .draft-navigation {height:1150px}
.elyx-preview .draft-inbox__reload svg {width:20px;height:20px}
.elyx-preview .draft-admin-route {font-family:var(--authoring-font-mono);font-size:12px;line-height:1.5}
.elyx-preview .draft-admin-table,.elyx-preview .draft-admin-table thead,.elyx-preview .draft-admin-table tbody {display:block;width:100%}
.elyx-preview .draft-admin-table tr {display:grid;grid-template-columns:1fr 48px 144px 208px 128px 160px 160px 48px;width:100%;border-bottom:1px solid var(--separator)}
.elyx-preview .draft-admin-table tr>* {display:block;min-width:0}
/* Mirror draftAdministration.css in the preview's grid-based table. */
@media (56rem < width <= 70rem) {
  .elyx-preview .draft-admin.screen {padding-left:192px}
  .elyx-preview .draft-admin.screen .draft-navigation {width:192px}
}
@media (max-width:56rem) {
  .elyx-preview .draft-admin.screen {padding-left:0;height:auto}
  .elyx-preview .draft-admin.screen .draft-navigation {position:static;width:100%;height:auto}
}
@container (58rem <= width < 69rem) {
  .elyx-preview .draft-admin-table tr {grid-template-columns:1fr 48px 130px 190px 105px 120px 120px 48px}
}
/* Render the labels explicitly: the canvas does not paint attr(data-label). */
.elyx-preview .draft-admin-table .cell-label {display:none}
.elyx-preview .draft-admin-table [data-label]::before {content:none}
@media (max-width:42rem) {
  .elyx-preview .draft-admin-tools {flex-direction:column;align-items:stretch}
  .elyx-preview .draft-admin-tools > button {align-self:flex-end}
}
@container (width < 58rem) {
  .elyx-preview .draft-admin-table .cell-label {display:block;min-width:60px;color:var(--muted-ink);font-family:var(--authoring-font-ui);font-size:12px}

  .elyx-preview .draft-admin-table thead {display:none}
  .elyx-preview .draft-admin-table tr>[data-label] {display:flex}
  .elyx-preview .draft-admin-table tr {grid-template-columns:1fr 44px 44px}
  .elyx-preview .draft-admin-date time {font-size:12px;line-height:1.5}
}
@container (width < 45rem) {
  .elyx-preview .draft-admin-table .cell-label {min-width:152px}
}
@container (45rem <= width < 58rem) {
  .elyx-preview .draft-admin-table tbody tr {grid-template-columns:1fr 272px 192px 44px 44px}
  .elyx-preview .draft-admin-status-cell {grid-area:1/2}
  .elyx-preview .draft-admin-publication-cell {grid-area:2/2}
  .elyx-preview .draft-admin-mentions {grid-area:3/2}
  .elyx-preview .draft-admin-date {grid-area:1/3}
  .elyx-preview .draft-admin-date + .draft-admin-date {grid-area:2/3}
}
.elyx-preview .draft-editor .site-header {position:relative;color:var(--ink);background:white}
.elyx-preview .draft-editor .header-nav {display:flex;align-items:center;justify-content:space-between}
.elyx-preview .draft-editor .site-search {width:48%}
.elyx-preview .draft-editor .header-actions {order:2}
.elyx-preview .draft-editor .draft-inbox__columns {grid-template-columns:repeat(5,368px)}
.elyx-preview .diary-example .draft-editor__heading-fields {display:grid;grid-template-columns:1fr 1fr}
.elyx-preview .diary-example .draft-preview__document,.elyx-preview .diary-example .article-reading-header--covered h1 {font-family:"Avenir Next",sans-serif}
.elyx-preview .diary-example .draft-preview .site-header {position:absolute;top:0;left:0;width:100%;background:rgba(255,255,255,.78);z-index:4}
.elyx-preview .diary-example .article-reading-header--covered {display:block;width:100%;height:608px;background:black;color:white}
.elyx-preview .diary-example .article-reading-header--covered:after {background:linear-gradient(transparent,rgba(0,0,0,.85))}
.elyx-preview .diary-example .article-reading-header--covered h1 {position:absolute;left:0;bottom:0;width:100%;font-size:50px;padding:40px 40px 30px;line-height:1.2;font-weight:400;letter-spacing:normal}
`;
function DateCell({ index, label }: { index: number; label: string }) {
  return (
    <td className="draft-admin-date" data-label={label}>
      <span className="cell-label">{label}</span>
      <time>
        <span>
          {index === 0 ? "2026/12/22" : rows[index].title.replaceAll("-", "/")}
        </span>
        <span>
          {
            ["10:24", "09:00", "21:15", "19:38", "20:46", "12:30", "15:24"][
              index
            ]
          }
        </span>
      </time>
    </td>
  );
}
export function Articles({ diaryTitle = "" }: { diaryTitle?: string }) {
  return (
    <div className="draft-admin screen">
      <style>{layout}</style>
      <DraftNavigation />
      <section className="draft-admin-ledger">
        <header className="draft-admin-heading">
          <h1>記事の管理</h1>
        </header>
        <div className="draft-admin-tools">
          <label className="draft-admin-search-label">
            記事を検索
            <input
              className="draft-admin-search"
              type="search"
              placeholder="タイトルまたはURL"
            />
          </label>
          <button type="button">
            <AuthoringIcon name="refresh" />
            再読み込み
          </button>
        </div>
        <nav className="draft-admin-filters">
          {["すべて", "下書き", "未公開の変更あり", "公開中", "要確認"].map(
            (filter, i) => (
              <button type="button" aria-pressed={i === 0} key={filter}>
                {filter}
              </button>
            ),
          )}
        </nav>
        <div className="draft-admin-count">
          <span>{rows.length}件を表示</span>
        </div>
        <table className="draft-admin-table">
          <thead>
            <tr>
              <th>記事タイトル</th>
              <th />
              <th>ステータス</th>
              <th>公開処理</th>
              <th>
                Webmention
                <span className="draft-admin-column-note">承認済み</span>
              </th>
              <th>投稿日</th>
              <th>最終更新日</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((page, i) => {
              const label =
                page.route === "2026-12-18" && diaryTitle
                  ? diaryTitle
                  : page.title;
              const state =
                i === 0 ? "draft" : i === 3 ? "unpublished_changes" : "public";
              return (
                <tr key={page.route} data-state={state}>
                  <th className="draft-admin-article">
                    <a href="/draft-editor" className="draft-admin-title">
                      {label}
                    </a>
                    <span className="draft-admin-route">/{page.route}</span>
                  </th>
                  <td className="draft-admin-menu-cell">
                    <DraftArticleMenu
                      title={label}
                      editHref="/draft-editor"
                      busy={false}
                    />
                  </td>
                  <td
                    className="draft-admin-status-cell"
                    data-label="ステータス"
                  >
                    <span className="cell-label">ステータス</span>
                    <div className="draft-admin-row-status">
                      <span className="draft-admin-state" data-state={state}>
                        {i === 0
                          ? "下書き"
                          : i === 3
                            ? "未公開の変更あり"
                            : "公開中"}
                      </span>
                      <span
                        className="draft-admin-save-status"
                        data-tone="saved"
                      >
                        <AuthoringIcon name="check" />
                        保存済み
                      </span>
                    </div>
                  </td>
                  <td
                    className="draft-admin-publication-cell"
                    data-label="公開処理"
                  >
                    <span className="cell-label">公開処理</span>—
                  </td>
                  <td
                    className="draft-admin-mentions"
                    data-label="Webmention（承認済み）"
                  >
                    <span className="cell-label">Webmention（承認済み）</span>
                    {i === 4 ? 2 : 0}
                  </td>
                  {i === 0 ? (
                    <td className="draft-admin-date" data-label="投稿日">
                      <span className="cell-label">投稿日</span>
                      未公開
                    </td>
                  ) : (
                    <DateCell index={i} label="投稿日" />
                  )}
                  <DateCell index={i === 3 ? 1 : i} label="最終更新日" />
                  <td className="draft-admin-open">
                    {i > 0 && (
                      <a className="draft-admin-icon" href={`/${page.route}`}>
                        <AuthoringIcon name="external" />
                      </a>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
function Tools({ published = false }: { published?: boolean }) {
  return (
    <div className="draft-editor__controls">
      <button
        className="draft-editor__icon-button"
        type="button"
        aria-label="記事の設定"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20">
          <path d="M8.8 2.8h2.4l.5 1.9a6 6 0 0 1 1.2.7l1.9-.5L16 7l-1.4 1.4a6 6 0 0 1 0 1.3L16 11l-1.2 2.1-1.9-.5a6 6 0 0 1-1.2.7l-.5 1.9H8.8l-.5-1.9a6 6 0 0 1-1.2-.7l-1.9.5L4 11l1.4-1.3a6 6 0 0 1 0-1.3L4 7l1.2-2.1 1.9.5a6 6 0 0 1 1.2-.7z" />
          <circle cx="10" cy="9" r="2.2" />
        </svg>
      </button>
      <div className="draft-editor__sync-status">
        {["device", "server"].map((kind) => (
          <span
            key={kind}
            className="draft-editor__status-icon"
            data-kind={kind}
            data-tone="success"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20">
              <path
                d={
                  kind === "device"
                    ? "M4 4.5h12v8H4zM2.5 15.5h15M7.5 12.5v3m5-3v3"
                    : "M4 3.5h12v5H4zM4 11.5h12v5H4zM7 6h.1M7 14h.1M10 6h4M10 14h4"
                }
              />
            </svg>
            {kind === "server" && (
              <span className="draft-editor__status-label">保存済み</span>
            )}
          </span>
        ))}
      </div>
      <div className="draft-editor__save-actions" />
      <button className="draft-editor__publish" type="button">
        {published ? "更新する" : "公開する"}
      </button>
    </div>
  );
}
function Inbox({ height = 320 }: { height?: number }) {
  return (
    <div className="draft-editor__inbox" style={{ height }}>
      <div className="draft-inbox__resize" />
      <section className="draft-inbox">
        <div className="draft-inbox__columns">
          {["メモ", "写真", "動画", "Raindrop", "Bsky（自分の投稿）"].map(
            (label) => (
              <section
                className={
                  label === "メモ"
                    ? "draft-inbox__column memo-inbox"
                    : "draft-inbox__column"
                }
                key={label}
              >
                <header className="draft-inbox__column-header">
                  {label === "メモ" ? (
                    <>
                      <h3>メモ</h3>
                      <button
                        type="button"
                        className="draft-inbox__reload"
                        aria-label="メモを追加"
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth="2"
                        >
                          <path d="M12 5v14M5 12h14" />
                        </svg>
                      </button>
                    </>
                  ) : (
                    <h2>
                      {label} <span className="draft-inbox__count">0</span>
                    </h2>
                  )}
                  <button
                    className="draft-inbox__reload"
                    type="button"
                    aria-label="再読み込み"
                  >
                    <AuthoringIcon name="refresh" />
                  </button>
                </header>
                <p className="draft-inbox__empty">
                  {label === "メモ"
                    ? "まだメモがありません"
                    : "まだ素材がありません"}
                </p>
              </section>
            ),
          )}
        </div>
      </section>
    </div>
  );
}
function EditorNavigation() {
  return (
    <DraftNavigation>
      <section className="draft-proofreading">
        <h2>文章の確認</h2>
        <p>指摘はありません</p>
      </section>
    </DraftNavigation>
  );
}

// Leave the title, source and preview panes to the editable Elyx proposal.
export function EditorChrome() {
  return (
    <section className="draft-editor screen">
      <style>{layout}</style>
      <EditorNavigation />
      <div style={{ flex: 1 }} />
      <Inbox height={176} />
    </section>
  );
}

const exhibition =
  "KOJIMA PRODUCTIONS 10th ANNIVERSARY EXHIBITION BEYOND THE STRAND：創造と挑戦の航路";
const url = "https://beyondthestrand.kojimaproductions.jp/ja/";
const visit = "行ってきた12月20日までなので健康診断のついでに行ってきた。";
const pieces = [
  `[[${exhibition}]]\n${url}\n${visit}\n\n![](https://weblog.ason.as/assets/uploads/2026/12/ea8091c34f7546b0a39429b9d101b79c.webp)\n\n![](https://weblog.ason.as/assets/uploads/2026/12/08dd523cf3294d85b028339f14d9c7a2.webp)\n\n細かい感想は後日かな（ねむい…）`,
  "![](https://weblog.ason.as/assets/uploads/2026/12/fa31f6fd-ee98-4492-b324-cad173d11625.webp)\n\n仕事、やっぱ認知の仕方に問題があるなぁとおもってまずはブラウザのタブを整理する拡張をつくってみた。\nできることは、",
];

export function Editor({ diary = false }: { diary?: boolean }) {
  const entry = diary ? timeline.find((p) => p.route === "2026-12-18") : null;
  const heading = entry?.title ?? title;
  const fields = entry
    ? pieces
    : [paragraphs.map((p, i) => (i === 2 ? `## ${p}` : p)).join("\n\n")];
  return (
    <section className={`draft-editor screen${entry ? " diary-example" : ""}`}>
      <style>{layout}</style>
      <EditorNavigation />
      <div className="draft-editor__titlebar">
        <div className="draft-editor__heading-fields">
          <input
            id="draft-title"
            placeholder="タイトル"
            value={heading}
            readOnly
          />
          {entry && (
            <input
              className="draft-editor__tags"
              placeholder="タグ"
              aria-label="タグ"
              readOnly
            />
          )}
        </div>
        <Tools published={!!entry} />
      </div>
      <div className="draft-editor__status" />
      <div
        className="draft-editor__workspace"
        style={{ gridTemplateColumns: "400px 12px 1fr" }}
      >
        <div
          className={`draft-editor__source${entry ? " draft-editor__source--pieces" : ""}`}
        >
          {fields.map((body, i) => (
            <fieldset
              className={`draft-piece-editor${entry && !i ? " is-active" : ""}`}
              key={body}
            >
              {entry && !i && (
                <div className="draft-piece-editor__tools">
                  <button type="button" aria-label="かけらを移動">
                    <AuthoringIcon name="dots" />
                  </button>
                  <button type="button" aria-label="かけらを削除">
                    <AuthoringIcon name="close" />
                  </button>
                </div>
              )}
              <textarea
                aria-label={entry ? `${i + 1}番目のかけら` : "本文"}
                readOnly
                value={body}
                rows={entry ? body.split("\n").length + (i ? 5 : 8) : undefined}
              />
            </fieldset>
          ))}
        </div>
        <div className="draft-editor__resize" />
        <aside className="draft-preview">
          <div className="draft-preview__document">
            <ReadingHeader />
            <article className="article-workspace article-workspace--reading draft-preview__article">
              <header
                className={`article-reading-header${entry ? " article-reading-header--covered" : ""}`}
                data-media-state={entry ? "ready" : undefined}
              >
                {entry?.image_url && <img src={entry.image_url} alt="" />}
                <h1>{heading}</h1>
              </header>
              <div className="editor-canvas">
                <div className="editor-shell">
                  <div className="ProseMirror">
                    {entry ? (
                      <p>
                        <a
                          className="wiki-link wiki-link--existing"
                          href={`/${exhibition}`}
                        >
                          {exhibition}
                        </a>
                        <br />
                        <a href={url}>{url}</a>
                        <br />
                        {visit}
                      </p>
                    ) : (
                      paragraphs.map((p, i) =>
                        i === 2 ? <h2 key={p}>{p}</h2> : <p key={p}>{p}</p>,
                      )
                    )}
                  </div>
                </div>
              </div>
            </article>
          </div>
        </aside>
      </div>
      <Inbox height={entry ? 176 : 320} />
    </section>
  );
}
