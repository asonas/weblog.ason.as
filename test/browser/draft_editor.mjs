import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { chromium } from "playwright-core";

const children = [];
const token = crypto.randomUUID();
function start(args, env = {}) {
  const child = spawn("mise", ["exec", "--", ...args], {
    env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { output += data; });
  children.push(child);
  return () => output;
}
async function ready(url, log) {
  for (let i = 0; i < 100; i++) {
    try { if (await (await fetch(url)).text() === token) return; } catch {}
    await setTimeout(100);
  }
  throw new Error(`Server did not start: ${log()}`);
}
async function until(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await setTimeout(100); }
  assert.fail("Timed out waiting for saved state");
}

let browser;
try {
  const apiLog = start(["ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"], { DRAFT_TEST_TOKEN: token });
  const viteLog = start(["npm", "run", "dev", "--", "--port", "15182"], { AUTHORING_API_ORIGIN: "http://127.0.0.1:18082" });
  await ready("http://127.0.0.1:18082/api/draft-test-health", apiLog);
  await ready("http://127.0.0.1:15182/api/draft-test-health", viteLog);
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const errors = [];
  browser.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  if (!process.argv.includes("--publication-only")) {
  const missingArticle = await browser.newPage();
  const draftWrites = [];
  missingArticle.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/authoring/drafts/") && request.method() !== "GET")
      draftWrites.push(request.method());
  });
  await missingArticle.route("**/hoge-piyo", async (route) => route.fulfill({
    status: 404,
    contentType: "text/html",
    body: await readFile("404.html", "utf8"),
  }));
  await missingArticle.goto("http://127.0.0.1:15182/hoge-piyo");
  await missingArticle.waitForURL("**/draft-editor?**");
  await until(async () => await missingArticle.getByLabel("タイトル", { exact: true }).inputValue() === "hoge-piyo");
  // An untouched suggestion must survive a reload without creating a local or server draft.
  await missingArticle.getByLabel("タイトル", { exact: true }).click();
  await missingArticle.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
  });
  await setTimeout(1200);
  const state = await missingArticle.context().storageState({ indexedDB: true });
  const drafts = state.origins.flatMap(origin => origin.indexedDB ?? [])
    .filter(db => db.name === "weblog-working-drafts-v1").flatMap(db => db.stores)
    .flatMap(store => store.records);
  assert.equal(drafts.length, 0);
  assert.deepEqual(draftWrites, []);
  assert.equal(new URL(missingArticle.url()).searchParams.has("id"), false);
  await missingArticle.reload();
  await until(async () => await missingArticle.getByLabel("タイトル", { exact: true }).inputValue() === "hoge-piyo");
  await missingArticle.getByLabel("タイトル", { exact: true }).fill("書き換えたタイトル");
  await until(async () => (await missingArticle.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.ok(new URL(missingArticle.url()).searchParams.get("id"));
  assert.equal(new URL(missingArticle.url()).searchParams.has("title"), false);
  await missingArticle.reload();
  await until(async () => await missingArticle.getByLabel("タイトル", { exact: true }).inputValue() === "書き換えたタイトル");
  const savedArticleUrl = missingArticle.url();
  await missingArticle.close();

  // Opening can fail with nothing on the device. The editor says why and offers a way on.
  const unsavedPage = await browser.newPage();
  await unsavedPage.goto("http://127.0.0.1:15182/draft-editor");
  await unsavedPage.waitForURL("**/draft-editor?id=**");
  const unsavedId = new URL(unsavedPage.url()).searchParams.get("id");
  await unsavedPage.reload();
  const unsavedAlert = unsavedPage.locator(".draft-editor__status > [role=alert]");
  await until(async () => (await unsavedAlert.textContent()).includes("この下書きはサーバーにありません"));
  assert.equal(await unsavedPage.getByRole("button", { name: "再読み込み", exact: true }).count(), 1);
  await unsavedPage.getByRole("link", { name: "新しく書く", exact: true }).click();
  await unsavedPage.waitForURL((url) => url.searchParams.has("id") && url.searchParams.get("id") !== unsavedId);
  await until(async () => await unsavedPage.getByLabel("タイトル", { exact: true }).isEnabled());
  await unsavedPage.close();
  const unreachableContext = await browser.newContext();
  const unreachablePage = await unreachableContext.newPage();
  await unreachablePage.route("**/api/authoring/drafts/**", (route) => route.abort("internetdisconnected"));
  await unreachablePage.goto(savedArticleUrl);
  await until(async () =>
    (await unreachablePage.locator(".draft-editor__status > [role=alert]").textContent()).includes("通信できないため下書きを読み込めませんでした"));
  await unreachablePage.unroute("**/api/authoring/drafts/**");
  await unreachablePage.getByRole("button", { name: "再読み込み", exact: true }).click();
  await until(async () => await unreachablePage.getByLabel("タイトル", { exact: true }).inputValue() === "書き換えたタイトル");
  await unreachableContext.close();
  const page = await browser.newPage();
  await page.route(/\/assets\/.*\.webp$/, (route) => route.fulfill({
    path: "test/fixtures/article_comparison/assets/rubykaigi-follow-up.webp",
    contentType: "image/webp",
  }));
  const inboxItems = [
    ...Array.from({ length: 8 }, (_, index) => ({
      id: index === 0 ? "photo-ok" : index === 1 ? "photo-fail" : `photo-${index}`,
      source: "photo",
      kind: "photo",
      payload: { preview_url: `/assets/inbox/photo-${index}.webp` },
    })),
    {
      id: "video-1",
      source: "video",
      kind: "video",
      ingested_at: new Date().toISOString(),
      payload: {
        avc: "/assets/uploads/2026/09/00000000-0000-4000-8000-000000000001.mp4",
        width: 1280,
        height: 720,
      },
    },
    {
      id: "raindrop-1",
      source: "raindrop",
      kind: "bookmark",
      payload: {
        url: "https://example.com/bookmark",
        title: "とても長いタイトルでもカードの本文へめり込まず読みやすく表示される記事",
        excerpt: "あとで読むための説明",
      },
    },
    {
      id: "bluesky-1",
      source: "bluesky",
      kind: "post",
      payload: {
        canonical_url: "https://bsky.app/profile/example.test/post/123",
        author_display_name: "書いた人",
        text: "投稿の本文",
      },
    },
    {
      id: "bluesky-like-1",
      source: "bluesky",
      kind: "like",
      payload: {
        canonical_url: "https://bsky.app/profile/liked.example/post/456",
        author_display_name: "いいねした相手",
        text: "いいねした投稿の本文",
      },
    },
  ];
  await page.route("**/api/inbox", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: inboxItems }),
    });
  });
  await page.route("**/api/page-names", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ names: ["公開先", "公開予定", "別の記事"] }),
    });
  });
  await page.route("**/api/inbox/adopt", async (route) => {
    const { item_id: itemId } = route.request().postDataJSON();
    if (itemId === "photo-fail") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "写真を採用できませんでした" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ public_url: `/assets/uploads/2026/09/${itemId}.webp` }),
    });
  });
  let inboxSyncSource;
  await page.route("**/api/inbox/sync", async (route) => {
    [inboxSyncSource] = route.request().postDataJSON().sources;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ run_id: "draft-inbox-sync", status: "queued" }),
    });
  });
  await page.route("**/api/inbox/sync/draft-inbox-sync", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: "draft-inbox-sync", status: "succeeded" }),
    });
  });
  const legacyId = "dc802ad0b89946aeb6b7623c2ba7bc79";
  const created = await page.request.put(`http://127.0.0.1:15182/api/authoring/drafts/${legacyId}`, {
    data: { protocol: 1, generation: 1 },
  });
  assert.equal(created.status(), 200);
  await page.goto(`http://127.0.0.1:15182/draft-editor?id=${legacyId}`);
  await page.getByLabel("タイトル", { exact: true }).fill("保存と公開は別");
  const body = page.getByRole("textbox", { name: "本文", exact: true });
  await body.fill("# 日本語の下書き\n\nclass User\nend\n");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  const url = page.url();
  await page.reload();
  await until(async () => await body.inputValue() === "# 日本語の下書き\n\nclass User\nend\n");
  assert.equal(await page.getByLabel("タイトル", { exact: true }).inputValue(), "保存と公開は別");

  // A new browser context has no IndexedDB data; recovery must use the API.
  const other = await browser.newContext();
  const reopened = await other.newPage();
  await reopened.goto(url);
  await until(async () => await reopened.getByRole("textbox", { name: "本文", exact: true }).inputValue() === "# 日本語の下書き\n\nclass User\nend\n");
  assert.equal(await reopened.getByLabel("タイトル", { exact: true }).inputValue(), "保存と公開は別");
  await other.close();

  await body.fill("[[公");
  const wikiSuggestions = page.getByRole("listbox", { name: "Wikiリンク候補" });
  await wikiSuggestions.waitFor();
  assert.deepEqual(
    await wikiSuggestions.getByRole("option").allTextContents(),
    ["公開先", "公開予定"],
  );
  const bodyBox = await body.boundingBox();
  const suggestionBox = await wikiSuggestions.boundingBox();
  const bodyMetrics = await body.evaluate((field) => {
    const style = getComputedStyle(field);
    return {
      lineHeight: Number.parseFloat(style.lineHeight),
      paddingTop: Number.parseFloat(style.paddingTop),
    };
  });
  assert.ok(bodyBox && suggestionBox);
  assert.ok(
    suggestionBox.y >=
      bodyBox.y + bodyMetrics.paddingTop + bodyMetrics.lineHeight + 6,
    `Wiki link suggestions must leave space below the caret line: ${JSON.stringify({ bodyBox, suggestionBox, bodyMetrics })}`,
  );
  await body.fill(`${"行\n".repeat(10)}[[公\n${"行\n".repeat(30)}`);
  await body.evaluate((field) => {
    field.setSelectionRange(23, 23);
    field.scrollTop = 0;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await until(async () => {
    const box = await wikiSuggestions.boundingBox();
    return box && box.y >= bodyBox.y &&
      box.y + box.height <= bodyBox.y + bodyMetrics.paddingTop + bodyMetrics.lineHeight * 10 - 6;
  });
  await body.evaluate((field) => {
    field.scrollTop = Number.parseFloat(getComputedStyle(field).lineHeight) * 10;
    field.dispatchEvent(new Event("scroll"));
  });
  await until(async () => {
    const box = await wikiSuggestions.boundingBox();
    return box && box.y >= bodyBox.y + bodyMetrics.paddingTop + bodyMetrics.lineHeight + 6 &&
      box.y + box.height <= bodyBox.y + bodyBox.height;
  });
  await body.fill("[[公");
  await body.press("Tab");
  assert.equal(await body.inputValue(), "[[公");
  assert.equal(await body.evaluate((field) => field === document.activeElement), true);
  assert.equal(
    await wikiSuggestions.getByRole("option").nth(1).getAttribute("aria-selected"),
    "true",
  );
  await body.press("Shift+Tab");
  assert.equal(
    await wikiSuggestions.getByRole("option").first().getAttribute("aria-selected"),
    "true",
  );
  await body.fill("前の行\n[[公");
  await wikiSuggestions.waitFor();
  await body.press("ArrowUp");
  assert.equal(
    await body.evaluate((field) => field.selectionStart),
    "前の行\n[[公".length,
    "Arrow keys move through open suggestions instead of the text",
  );
  assert.equal(
    await wikiSuggestions.getByRole("option").last().getAttribute("aria-selected"),
    "true",
  );
  await body.fill("[[公");
  await wikiSuggestions.waitFor();
  await body.press("Enter");
  assert.equal(await body.inputValue(), "[[公開先]]");
  await body.fill("リンクにする");
  await body.selectText();
  await body.press("Meta+k");
  assert.equal(await body.inputValue(), "[[リンクにする]]");

  const inbox = page.getByRole("region", { name: "素材" });
  for (const label of [
    "写真",
    "動画",
    "Raindrop",
    "Bsky（自分の投稿）",
  ])
    assert.equal(await inbox.getByRole("region", { name: label }).count(), 1);
  const blueskyPosts = inbox.getByRole("region", {
    name: "Bsky（自分の投稿）",
  });
  assert.equal(await blueskyPosts.getByText("投稿の本文", { exact: true }).count(), 1);
  // 次のBluesky同期で消えるまで残る、以前のいいねの行は表示しない。
  assert.equal(await inbox.getByRole("region", { name: "Bsky（いいね）" }).count(), 0);
  assert.equal(await inbox.getByText("いいねした投稿の本文").count(), 0);
  const raindropCard = inbox
    .getByRole("region", { name: "Raindrop" })
    .getByRole("button", { name: "Raindropを本文へ追加" });
  assert.equal(
    await raindropCard.evaluate((card) => {
      const title = card.querySelector("strong");
      const excerpt = card.querySelector("strong + span");
      if (!title || !excerpt) return false;
      return title.getBoundingClientRect().bottom <= excerpt.getBoundingClientRect().top;
    }),
    true,
  );
  // DESIGN.md: cards are Bone on the Parchment column (authoringTheme.css).
  assert.deepEqual(
    await raindropCard.evaluate((card) => [
      getComputedStyle(card).backgroundColor,
      getComputedStyle(card.closest(".draft-inbox__column")).backgroundColor,
    ]),
    ["rgb(242, 241, 237)", "rgb(247, 247, 244)"],
  );
  assert.equal(await page.getByLabel("日記の日付（URL）").count(), 0);
  const coverButton = page.getByRole("button", { name: "記事の設定", exact: true });
  const publishButton = page.getByRole("button", { name: "公開する", exact: true });
  const [coverBox, publishBox] = await Promise.all([
    coverButton.boundingBox(),
    publishButton.boundingBox(),
  ]);
  assert.ok(coverBox && publishBox);
  assert.ok(coverBox.x < publishBox.x && Math.abs(coverBox.y - publishBox.y) < 4);
  assert.equal(await page.locator(".draft-editor__controls").getByRole("button", { name: "Markdownをダウンロード" }).count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "サーバー保存を再試行" }).count(),
    0,
  );
  // The device state passes through 端末に保存中 on each write.
  await until(async () =>
    (await page.locator(".draft-editor__sync-status [title='端末に保存済み']").count()) === 1,
  );
  assert.equal(
    await page
      .locator(".draft-editor__status-icon[data-kind='device'][data-tone='success']")
      .count(),
    1,
  );
  assert.equal(
    await page
      .locator(".draft-editor__status-icon[data-kind='server'][data-tone='pending']")
      .count(),
    1,
  );
  // The state is named in text, not only by the icon's colour.
  const serverLabel = page.locator(".draft-editor__status-icon[data-kind='server'] .draft-editor__status-label");
  assert.ok(await serverLabel.isVisible());
  assert.ok(["未送信", "保存中"].includes(await serverLabel.textContent()));
  const photoColumn = inbox.getByRole("region", { name: "写真" });
  assert.ok(
    await photoColumn.locator("ol").evaluate((list) => list.scrollHeight > list.clientHeight),
    "each inbox column must have its own vertical scroll",
  );
  assert.ok(!(await photoColumn.textContent()).includes("photo-ok"));
  assert.ok(!(await photoColumn.textContent()).includes("挿入"));
  await inbox
    .getByRole("region", { name: "Raindrop" })
    .getByRole("button", { name: "Raindropを再読み込み" })
    .click();
  await until(() => inboxSyncSource === "raindrop");
  await until(async () => await inbox.getByRole("button", { name: "Raindropを再読み込み" }).isEnabled());

  await body.fill("前半\n\n後半");
  await body.evaluate((field) => field.setSelectionRange(4, 4));
  await inbox
    .getByRole("region", { name: "Raindrop" })
    .getByRole("button", { name: "Raindropを本文へ追加" })
    .click();
  assert.equal(await body.inputValue(), "前半\n\nhttps://example.com/bookmark\n\n後半");
  await body.press("Meta+z");
  assert.equal(await body.inputValue(), "前半\n\n後半");

  await body.fill("写真の前\n\n写真の後");
  await body.evaluate((field) => field.setSelectionRange(6, 6));
  await photoColumn.getByRole("button", { name: "写真を本文へ追加" }).nth(0).click();
  await until(async () => (await body.inputValue()).includes("photo-ok.webp"));
  assert.equal(
    await body.inputValue(),
    "写真の前\n\n![](/assets/uploads/2026/09/photo-ok.webp)\n\n写真の後",
  );
  const beforeFailedAdoption = await body.inputValue();
  await photoColumn.getByRole("button", { name: "写真を本文へ追加" }).nth(1).click();
  await inbox.getByText("写真を採用できませんでした").waitFor();
  assert.equal(await body.inputValue(), beforeFailedAdoption);

  await page.getByLabel("タイトル", { exact: true }).fill("2026-09-20");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  const diaryDocument = await (await page.request.get(new URL("/api/authoring/drafts/" + legacyId, page.url()).href)).json();
  assert.equal(diaryDocument.metadata.page_type.value, "date");
  assert.equal(diaryDocument.metadata.page_date.value, "2026-09-20");
  await page.getByLabel("タイトル", { exact: true }).fill("日記ではない記事");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  const namedDocument = await (await page.request.get(new URL("/api/authoring/drafts/" + legacyId, page.url()).href)).json();
  assert.equal(namedDocument.metadata.page_type.value, "named");
  await page.setViewportSize({ width: 1600, height: 1000 });
  const previewMarkdown = `## 表とコード

| 時刻 | 事象 |
|---|---|
| 10:53 | 切り替え |

\`\`\`ruby
class User
end
\`\`\`

![カバー](/assets/photo.webp)

[[公開先]]

[[まだないページ]]`;
  await page.getByLabel("タイトル", { exact: true }).fill("作業版の表示確認");
  await body.fill(previewMarkdown);
  const preview = page.getByLabel("作業版の表示");
  await until(async () =>
    (await preview.locator(".article-reading-header h1").textContent()) ===
    "作業版の表示確認",
  );
  // The body reaches the preview once typing pauses.
  await until(async () => (await preview.locator("table").count()) === 1);
  assert.equal(
    await preview.locator("pre .hljs-keyword").first().textContent(),
    "class",
  );
  assert.ok(
    (await preview
      .locator(".article-reading-header img")
      .getAttribute("src"))?.endsWith("/assets/photo.webp"),
  );
  assert.equal(await page.locator("body > .site-header").count(), 0);
  assert.equal(await preview.getByRole("link", { name: "weblog.ason.as", exact: true }).count(), 1);
  const previewStyle = await preview.evaluate((element) => {
    const title = element.querySelector(".article-reading-header h1");
    const body = element.querySelector(".ProseMirror");
    const header = element.querySelector(".site-header");
    return {
      titleWeight: getComputedStyle(title).fontWeight,
      titleBottomPadding: getComputedStyle(title).paddingBottom,
      bodyColor: getComputedStyle(body).color,
      bodySize: getComputedStyle(body).fontSize,
      headerBackground: getComputedStyle(header).backgroundColor,
      coverHeight: element.querySelector(".article-reading-header").getBoundingClientRect().height,
    };
  });
  assert.deepEqual(previewStyle, {
    titleWeight: "400",
    titleBottomPadding: "30px",
    bodyColor: "rgb(0, 0, 0)",
    bodySize: "18px",
    headerBackground: "rgba(255, 255, 255, 0.75)",
    coverHeight: 608,
  });
  await preview.evaluate((element) => { element.scrollTop = 0; });
  await preview.screenshot({ path: "/private/tmp/editorial-draft-preview.png" });
  assert.ok(await preview.locator(".line-update-rail__segment").count() > 0);
  assert.equal(
    await preview.getByRole("link", { name: "公開先" }).getAttribute("class"),
    "wiki-link wiki-link--existing",
  );
  assert.equal(
    await preview.getByRole("link", { name: "まだないページ" }).getAttribute("class"),
    "wiki-link wiki-link--missing",
  );
  const scrollingMarkdown = Array.from(
    { length: 30 },
    (_, index) => `段落 ${index + 1}`,
  ).join("\n\n");
  await body.fill(scrollingMarkdown);
  await body.evaluate((field) => {
    field.setSelectionRange(field.value.length, field.value.length);
    field.dispatchEvent(new Event("select", { bubbles: true }));
  });
  await until(async () => (await preview.evaluate((element) => element.scrollTop)) > 0);
  await body.fill(previewMarkdown);
  assert.equal(await page.getByLabel("記事種別", { exact: true }).count(), 0);
  const firstPhoto = await photoColumn.getByRole("button", { name: "写真を本文へ追加" }).nth(0).boundingBox();
  const secondPhoto = await photoColumn.getByRole("button", { name: "写真を本文へ追加" }).nth(1).boundingBox();
  assert.ok(firstPhoto && secondPhoto && Math.abs(firstPhoto.y - secondPhoto.y) < 2, "two photos are visible in the first row");
  const dock = page.locator(".draft-editor__inbox");
  const beforeResize = await dock.boundingBox();
  const splitter = page.getByRole("separator", { name: "インボックスの高さ" });
  await splitter.focus();
  await splitter.press("ArrowUp");
  const afterKeyboardResize = await dock.boundingBox();
  assert.ok(afterKeyboardResize.height > beforeResize.height);
  const handle = await splitter.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y - 30);
  await page.mouse.up();
  const afterDragResize = await dock.boundingBox();
  assert.ok(afterDragResize.height > afterKeyboardResize.height);
  assert.ok(Math.abs(afterDragResize.y + afterDragResize.height - page.viewportSize().height) < 2, "inbox reaches the viewport bottom");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: "/tmp/weblog-draft-workspace-wide.png" });
  const wideSource = await page.locator(".draft-editor__source").boundingBox();
  assert.ok(Math.abs((await preview.boundingBox()).width - 1000) < 2);
  const widthHandle = page.getByRole("separator", { name: "プレビューの幅" });
  await widthHandle.focus();
  await page.keyboard.press("ArrowRight");
  assert.ok((await page.locator(".draft-editor__source").boundingBox()).width > wideSource.width);
  const handleBox = await widthHandle.boundingBox();
  await page.mouse.move(handleBox.x + 6, handleBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + 66, handleBox.y + 40);
  await page.mouse.up();
  assert.ok((await page.locator(".draft-editor__source").boundingBox()).width > wideSource.width + 40);
  const widePreview = await preview.boundingBox();
  assert.ok(wideSource && widePreview && widePreview.x >= wideSource.x + wideSource.width - 1);
  const popupPromise = page.waitForEvent("popup");
  await preview.getByRole("link", { name: "公開先" }).click();
  const publishedDestination = await popupPromise;
  assert.ok(decodeURI(publishedDestination.url()).endsWith("/公開先"));
  await publishedDestination.close();

  await page.setViewportSize({ width: 700, height: 900 });
  await setTimeout(250);
  assert.ok(
    await inbox.locator(".draft-inbox__columns").evaluate(
      (columns) => columns.scrollWidth > columns.clientWidth,
    ),
    "narrow layouts must retain horizontal access to every inbox column",
  );
  assert.equal(await preview.isVisible(), false);
  const pullBox = await page.getByRole("button", { name: "プレビュー" }).boundingBox();
  const workspaceBox = await page.locator(".draft-editor__workspace").boundingBox();
  assert.ok(Math.abs(pullBox.x + pullBox.width - workspaceBox.x - workspaceBox.width) < 2);
  assert.ok(Math.abs(pullBox.y + pullBox.height / 2 - workspaceBox.y - workspaceBox.height / 2) < 2);
  await page.getByRole("button", { name: "プレビュー" }).click();
  await setTimeout(250);
  assert.equal(await preview.isVisible(), true);
  await page.setViewportSize({ width: 375, height: 900 });
  await setTimeout(250);
  const narrowStyle = await preview.evaluate((element) => ({
    padding: getComputedStyle(element.querySelector(".article-reading-header h1")).paddingBottom,
    bodySize: getComputedStyle(element.querySelector(".ProseMirror")).fontSize,
    coverHeight: element.querySelector(".article-reading-header").getBoundingClientRect().height,
    overflows: element.scrollWidth > element.clientWidth,
  }));
  assert.deepEqual(narrowStyle, { padding: "20px", bodySize: "16px", coverHeight: 288, overflows: false });
  await preview.evaluate((element) => { element.scrollTop = 0; });
  await preview.screenshot({ path: "/private/tmp/editorial-draft-preview-mobile.png" });
  await page.setViewportSize({ width: 700, height: 900 });
  await page.screenshot({ path: "/tmp/weblog-draft-workspace-narrow.png" });
  await page.getByRole("button", { name: "閉じる" }).click();
  await setTimeout(250);
  assert.equal(await preview.isVisible(), false);
  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  const beforeOfflineInsert = await body.inputValue();
  await inbox
    .getByRole("region", { name: "Bsky（自分の投稿）" })
    .getByRole("button", { name: "Bsky（自分の投稿）を本文へ追加" })
    .click();
  await inbox
    .getByText("オフラインでは素材を追加できません。本文の編集は続けられます。")
    .waitFor();
  assert.equal(await body.inputValue(), beforeOfflineInsert);
  await page.getByRole("button", { name: "プレビュー" }).click();
  await preview
    .getByText("オフラインのため画像や埋め込みを表示できません。本文の表示は更新されています。")
    .waitFor();
  await body.fill(`${previewMarkdown}\n\nオフラインで追記`);
  await until(async () =>
    (await preview.locator(".public-article-body").textContent()).includes(
      "オフラインで追記",
    ),
  );
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.setViewportSize({ width: 1280, height: 720 });

  await body.press("End");
  await body.pressSequentially("local undo");
  await body.press("Meta+z");
  assert.ok(!(await body.inputValue()).includes("local undo"));
  await body.press("Meta+Shift+z");
  assert.ok((await body.inputValue()).includes("local undo"));

  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let received = false;
  await page.route("**/uploads/*/commit", async (route) => {
    const response = await route.fetch();
    received = true;
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await body.fill("保存の応答を待っている本文");
  await until(() => received);
  assert.ok((await page.locator(".draft-editor__sync-status").textContent()).includes("端末に保存済み"));
  assert.ok(!(await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await body.fill("保存の応答を待つ間に追記した本文");
  await setTimeout(1200);
  release();
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  const fresh = await browser.newContext();
  const freshPage = await fresh.newPage();
  await freshPage.goto(url);
  await until(async () => await freshPage.getByRole("textbox", { name: "本文", exact: true }).inputValue() === "保存の応答を待つ間に追記した本文");
  await fresh.close();

  // API disconnection keeps the application shell available for an offline reload.
  await page.route("**/api/authoring/drafts/**", (route) => route.abort("internetdisconnected"));
  await body.fill("通信断の間に書いた本文");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("端末に保存済み"));
  await page.reload();
  await until(async () => await body.inputValue() === "通信断の間に書いた本文");
  await page.unroute("**/api/authoring/drafts/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));

  const sentIds = [];
  await page.route("**/uploads", async (route) => {
    sentIds.push(route.request().postDataJSON().update_id);
    await route.continue();
  });
  await page.route("**/uploads/*/commit", async (route) => {
    const response = await route.fetch();
    await route.abort("failed");
  }, { times: 1 });
  await body.fill("応答を失っても一度だけ保存する本文");
  await until(() => sentIds.length >= 2);
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.equal(new Set(sentIds).size, 1);
  await page.unroute("**/uploads");
  await page.unroute("**/uploads/*/commit");

  let failedDuringDeploy = false;
  await page.route("**/uploads/*/commit", async (route) => {
    failedDuringDeploy = true;
    await route.fulfill({ status: 502, contentType: "text/html", body: "temporarily unavailable" });
  }, { times: 1 });
  await body.fill("デプロイ中のエラーから自動復旧した本文");
  await until(() => failedDuringDeploy);
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));

  // Two devices saving at once: the loser is rolled back and sent again by itself.
  let racedSaves = 0;
  await page.route("**/uploads/*/commit", async (route) => {
    racedSaves++;
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Draft changed; retry this update" }) });
  }, { times: 1 });
  await body.fill("同時の保存に負けても自動で送り直す本文");
  await until(() => racedSaves === 1);
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.equal(await page.locator(".draft-editor__status > [role=alert]").textContent(), "");

  let unauthorizedSends = 0;
  await page.route("**/uploads/*/commit", async (route) => {
    unauthorizedSends++;
    await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "GitHub login is required" }) });
  });
  await body.fill("ログイン切れでも保持する本文");
  await until(async () => (await page.locator(".draft-editor__status > [role=alert]").textContent()).includes("ログインが切れました"));
  await setTimeout(2200);
  assert.equal(unauthorizedSends, 1);
  assert.equal(await body.inputValue(), "ログイン切れでも保持する本文");
  // A lost login is not a broken draft: it offers a login that returns here, not a copy.
  const relogin = page.getByRole("link", { name: "ログインし直す" });
  const here = new URL(page.url());
  assert.equal(await relogin.getAttribute("href"), `/api/auth/github?return_to=${encodeURIComponent(here.pathname + here.search)}`);
  assert.equal(await page.getByRole("button", { name: "内容を新しい下書きへ復旧" }).count(), 0);
  await page.unroute("**/uploads/*/commit");
  await page.getByRole("button", { name: "サーバー保存を再試行" }).click();
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));

  const remote = await browser.newContext();
  const remotePage = await remote.newPage();
  await remotePage.goto(url);
  await remotePage.getByRole("textbox", { name: "本文", exact: true }).fill("別端末からの追記");
  await until(async () => (await remotePage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.bringToFront();
  // Headless Chrome keeps every page focused, so bringToFront sends no focus event.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await until(async () => await body.inputValue() === "別端末からの追記");
  await body.evaluate((field) => {
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    field.value += "ローカル変換";
  });
  await remotePage.getByRole("textbox", { name: "本文", exact: true }).fill("別端末からの追記リモート追記");
  await until(async () => (await remotePage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await setTimeout(300);
  assert.equal(await body.inputValue(), "別端末からの追記ローカル変換");
  await body.evaluate((field) => field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  await until(async () => (await body.inputValue()).includes("リモート追記"));
  assert.ok((await body.inputValue()).includes("ローカル変換"));
  await body.press("Meta+z");
  assert.ok((await body.inputValue()).includes("リモート追記"));
  assert.ok(!(await body.inputValue()).includes("ローカル変換"));
  await remote.close();

  let savedDuringTyping = false;
  await page.route("**/uploads/*/commit", async (route) => {
    savedDuringTyping = true;
    await route.continue();
  }, { times: 1 });
  await body.focus();
  await body.press("ControlOrMeta+End");
  await body.pressSequentially("abcdefghijklmnopqrstuvwx", { delay: 250 });
  assert.ok(savedDuringTyping, "continuous input must start saving without waiting for idle");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));

  const competing = await browser.newContext();
  const competingPage = await competing.newPage();
  await competingPage.goto(url);
  await until(async () => (await competingPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.route("**/api/authoring/drafts/**", (route) => route.abort("internetdisconnected"));
  await page.getByLabel("タイトル", { exact: true }).fill("端末側のタイトル");
  await body.fill("競合解決を待つ本文");
  await competingPage.getByLabel("タイトル", { exact: true }).fill("別端末側のタイトル");
  await until(async () => (await competingPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.unroute("**/api/authoring/drafts/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const conflict = page.getByRole("group", { name: "タイトルの競合" });
  await conflict.waitFor();
  assert.ok((await conflict.textContent()).includes("別端末側のタイトル"));
  await page.reload();
  await conflict.waitFor();
  assert.equal(await page.getByLabel("タイトル", { exact: true }).inputValue(), "端末側のタイトル");
  assert.equal(await body.inputValue(), "競合解決を待つ本文");
  await conflict.getByRole("button", { name: "この端末の値を使う" }).focus();
  await page.keyboard.press("Enter");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await competingPage.reload();
  await until(async () => await competingPage.getByLabel("タイトル", { exact: true }).inputValue() === "端末側のタイトル");

  let releaseConflict;
  const holdConflict = new Promise((resolve) => { releaseConflict = resolve; });
  let flightStarted = false;
  await page.route("**/uploads/*/commit", async (route) => {
    flightStarted = true;
    await holdConflict;
    await route.continue();
  }, { times: 1 });
  await page.getByLabel("タイトル", { exact: true }).fill("送信中に競合するタイトル");
  await until(() => flightStarted);
  await competingPage.getByLabel("タイトル", { exact: true }).fill("先に保存されたタイトル");
  await until(async () => (await competingPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  releaseConflict();
  await conflict.waitFor();
  await conflict.getByRole("button", { name: "サーバーの値を使う" }).click();
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.equal(await page.getByLabel("タイトル", { exact: true }).inputValue(), "先に保存されたタイトル");

  await page.route("**/api/authoring/drafts/**", (route) => route.abort("internetdisconnected"));
  await page.getByLabel("タイトル", { exact: true }).fill("別項目の変更とは競合しないタイトル");
  await competingPage.getByRole("button", { name: "記事の設定", exact: true }).click();
  await competingPage.getByRole("radio", { name: "なし", exact: false }).check();
  await competingPage.getByRole("button", { name: "記事の設定を閉じる" }).click();
  await until(async () => (await competingPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.unroute("**/api/authoring/drafts/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.equal(await conflict.count(), 0);
  assert.equal(await page.locator("button[title='記事の設定']").count(), 1);
  await competingPage.reload();
  await until(async () => await competingPage.getByLabel("タイトル", { exact: true }).inputValue() === "別項目の変更とは競合しないタイトル");
  await competing.close();

  const tabs = await browser.newContext();
  tabs.on("page", (tab) => tab.on("pageerror", (error) => errors.push(error.message)));
  await tabs.route("**/api/authoring/drafts/**", (route) => route.abort("internetdisconnected"));
  const tabA = await tabs.newPage();
  await tabA.goto("http://127.0.0.1:15182/draft-editor");
  const tabABody = tabA.getByRole("textbox", { name: "本文", exact: true });
  await tabABody.fill("共通の本文\n");
  await until(async () => (await tabA.locator(".draft-editor__sync-status").textContent()).includes("端末に保存済み"));
  const tabsUrl = tabA.url();
  const tabB = await tabs.newPage();
  await tabB.goto(tabsUrl);
  const tabBBody = tabB.getByRole("textbox", { name: "本文", exact: true });
  await until(async () => await tabBBody.inputValue() === "共通の本文\n");
  await Promise.all([
    tabABody.evaluate((field) => { field.value += "Aの追記\n"; field.dispatchEvent(new Event("input", { bubbles: true })); }),
    tabBBody.evaluate((field) => { field.value += "Bの追記\n"; field.dispatchEvent(new Event("input", { bubbles: true })); }),
  ]);
  await until(async () => (await tabABody.inputValue()).includes("Bの追記") && (await tabBBody.inputValue()).includes("Aの追記"));
  assert.equal(await tabABody.inputValue(), await tabBBody.inputValue());
  const mergedBody = await tabABody.inputValue();
  await tabABody.press("Meta+z");
  assert.ok((await tabABody.inputValue()).includes("Bの追記"));
  assert.ok(!(await tabABody.inputValue()).includes("Aの追記"));
  await tabABody.press("Meta+Shift+z");
  await until(async () => await tabBBody.inputValue() === mergedBody);
  await Promise.all([tabA.reload(), tabB.reload()]);
  await until(async () => await tabABody.inputValue() === mergedBody && await tabBBody.inputValue() === mergedBody);
  await Promise.all([
    tabA.getByLabel("タイトル", { exact: true }).fill("タブAのタイトル"),
    tabB.getByLabel("タイトル", { exact: true }).fill("タブBのタイトル"),
  ]);
  const tabConflict = tabA.getByRole("group", { name: "タイトルの競合" });
  await tabConflict.waitFor();
  assert.ok((await tabConflict.textContent()).includes("タブAのタイトル"));
  assert.ok((await tabConflict.textContent()).includes("タブBのタイトル"));
  await tabA.reload();
  await tabConflict.waitFor();
  await tabConflict.getByRole("button", { name: "この端末の値を使う" }).click();
  await until(async () => await tabB.getByRole("group", { name: "タイトルの競合" }).count() === 0);
  await tabB.close();
  const handoffIds = [];
  let responseLost = false;
  await tabs.route("**/uploads", async (route) => {
    handoffIds.push(route.request().postDataJSON().update_id);
    await route.continue();
  });
  await tabs.route("**/uploads/*/commit", async (route) => {
    const response = await route.fetch();
    if (!responseLost) {
      responseLost = true;
      await route.abort("failed");
    } else await route.fulfill({ response });
  });
  await tabs.unroute("**/api/authoring/drafts/**");
  await tabA.evaluate(() => window.dispatchEvent(new Event("online")));
  await until(() => responseLost);
  await tabA.close();
  const handoffTab = await tabs.newPage();
  await handoffTab.goto(tabsUrl);
  await until(async () => (await handoffTab.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.ok(handoffIds.length >= 2);
  assert.equal(handoffIds[0], handoffIds[1]);
  await tabs.close();
  const recoveredTabs = await browser.newContext();
  const recoveredTab = await recoveredTabs.newPage();
  await recoveredTab.goto(tabsUrl);
  await until(async () => await recoveredTab.getByRole("textbox", { name: "本文", exact: true }).inputValue() === mergedBody);
  await recoveredTabs.close();

  const storageContext = await browser.newContext({ acceptDownloads: true });
  const storagePage = await storageContext.newPage();
  await storagePage.goto("http://127.0.0.1:15182/draft-editor");
  const storageBody = storagePage.getByRole("textbox", { name: "本文", exact: true });
  await storageBody.waitFor();
  await until(async () => await storageBody.isEnabled());
  await storageBody.fill("容量不足になる前の本文");
  await until(async () => (await storagePage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await storagePage.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    globalThis.restoreDraftStorage = () => { IDBObjectStore.prototype.put = original; };
    IDBObjectStore.prototype.put = function () { throw new DOMException("Storage quota exceeded", "QuotaExceededError"); };
  });
  let storageSends = 0;
  storagePage.on("request", (request) => {
    if (
      request.url().includes("/uploads/") &&
      request.url().endsWith("/commit")
    )
      storageSends++;
  });
  const retainedText = "# 保存容量不足でも失わない本文\n\n日本語と `code` を退避する。\n";
  await storageBody.fill(retainedText);
  await until(async () => (await storagePage.locator(".draft-editor__sync-status").textContent()).includes("端末に保存できません"));
  assert.equal(await storageBody.inputValue(), retainedText);
  const downloadPromise = storagePage.waitForEvent("download");
  await storagePage.getByRole("button", { name: "記事の設定", exact: true }).click();
  await storagePage.getByRole("button", { name: "Markdownをダウンロード" }).click();
  const stream = await (await downloadPromise).createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString("utf8"), retainedText);
  assert.equal(storageSends, 0);
  await storagePage.getByRole("button", { name: "記事の設定を閉じる" }).click();
  await storagePage.evaluate(() => globalThis.restoreDraftStorage());
  await storagePage.getByRole("button", { name: "サーバー保存を再試行" }).click();
  await until(async () => (await storagePage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await storagePage.reload();
  await until(async () => await storageBody.inputValue() === retainedText);
  const storageUrl = storagePage.url();
  await storageContext.close();
  const storageRecoveredContext = await browser.newContext();
  const storageRecoveredPage = await storageRecoveredContext.newPage();
  await storageRecoveredPage.goto(storageUrl);
  await until(async () => await storageRecoveredPage.getByRole("textbox", { name: "本文", exact: true }).inputValue() === retainedText);
  await storageRecoveredContext.close();

  await body.fill("あ".repeat(174_763));
  await until(async () => (await page.locator(".draft-editor__status > [role=alert]").textContent()).includes("512 KiB"));
  assert.equal((await body.inputValue()).length, 174_763);
  await page.reload();
  await until(async () => (await body.inputValue()).length === 174_763);
  }
  const publicPages = await (await fetch("http://127.0.0.1:18082/api/pages")).json();
  assert.deepEqual(publicPages.pages, []);
  const publicationPage = await browser.newPage();
  await publicationPage.goto("http://127.0.0.1:15182/draft-editor");
  await publicationPage.getByLabel("タイトル", { exact: true }).fill("確認して公開する記事");
  const publicationBody = publicationPage.getByRole("textbox", { name: "本文", exact: true });
  await publicationBody.fill("# 公開する本文\n\n読者向けの内容");
  const publicationId = new URL(publicationPage.url()).searchParams.get("id");
  const readerUrl = `http://127.0.0.1:18082/api/pages/${publicationId}`;
  assert.equal((await fetch(readerUrl)).status, 404);
  let lostPublicationResponse = false;
  await publicationPage.route("**/publications", async (route) => {
    if (!lostPublicationResponse) {
      lostPublicationResponse = true;
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await publicationPage.getByRole("button", { name: "公開する", exact: true }).click();
  assert.equal(await publicationPage.getByRole("region", { name: "公開内容の確認" }).count(), 0);
  await until(async () => (await publicationPage.locator(".draft-editor__status > [role=alert]").textContent()).includes("通信できません"));
  await publicationPage.reload();
  let runRequests = 0;
  publicationPage.on("request", request => {
    if (/\/publications\/[^/]+\/run$/.test(new URL(request.url()).pathname)) runRequests++;
  });
  await publicationPage.getByRole("button", { name: "公開を再試行", exact: true }).click();
  await publicationPage.waitForURL("**/authoring/articles");
  assert.equal(runRequests, 0, "Acceptance starts the worker without a second browser request");
  assert.ok((await (await fetch(readerUrl)).text()).includes("読者向けの内容"));
  assert.ok((await (await fetch("http://127.0.0.1:18082/feed.xml")).text()).includes(`urn:uuid:${publicationId}`));
  assert.equal((await fetch(`http://127.0.0.1:18082/api/search?q=${encodeURIComponent("読者")}`)).status, 200);
  // The public page's edit link carries no state; the editor learns it from the draft.
  const statelessPage = await browser.newPage();
  await statelessPage.goto(`http://127.0.0.1:15182/draft-editor?id=${publicationId}`);
  await statelessPage.getByRole("button", { name: "更新する", exact: true }).waitFor();
  await statelessPage.getByRole("button", { name: "記事の設定", exact: true }).click();
  assert.equal(await statelessPage.getByRole("button", { name: "未公開の下書きを削除" }).count(), 0);
  await statelessPage.close();
  await publicationPage.goto(`http://127.0.0.1:15182/draft-editor?id=${publicationId}&state=public`);
  await publicationBody.waitFor();
  await publicationBody.fill("まだ見せない追記");
  await until(async () => (await publicationPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.ok(!(await (await fetch(readerUrl)).text()).includes("まだ見せない追記"));
  assert.ok((await (await fetch(`http://127.0.0.1:18082/${encodeURIComponent("確認して公開する記事")}`)).text()).includes("読者向けの内容"));
  let requestStarted = false;
  let releasePublication;
  const publicationGate = new Promise(resolve => { releasePublication = resolve; });
  await publicationPage.route("**/publications", async route => {
    requestStarted = true;
    await publicationGate;
    await route.continue();
  });
  await publicationPage.getByRole("button", { name: "更新する", exact: true }).click();
  await until(async () => requestStarted);
  assert.equal(await publicationBody.isDisabled(), true);
  const concurrentContext = await browser.newContext();
  const concurrentPage = await concurrentContext.newPage();
  await concurrentPage.goto(publicationPage.url());
  const concurrentBody = concurrentPage.getByRole("textbox", { name: "本文", exact: true });
  await until(async () => (await concurrentBody.inputValue()) === "まだ見せない追記");
  await concurrentBody.fill("別のタブで追記した内容");
  await until(async () => (await concurrentPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  releasePublication();
  await until(async () => (await publicationPage.locator(".draft-editor__status > [role=alert]").textContent()).includes("再確認してください"));
  await publicationPage.getByRole("button", { name: "エディタに戻る", exact: true }).click();
  assert.ok(!(await (await fetch(readerUrl)).text()).includes("別のタブで追記した内容"));
  await publicationPage.unroute("**/publications");
  await publicationPage.getByRole("button", { name: "更新する", exact: true }).click();
  await until(async () => (await publicationPage.locator(".draft-editor__status > [role=alert]").textContent()).includes("合流しました"));
  await publicationPage.getByRole("button", { name: "エディタに戻る", exact: true }).click();
  await publicationPage.getByRole("button", { name: "更新する", exact: true }).click();
  await publicationPage.waitForURL("**/authoring/articles");
  await publicationPage.goto(`http://127.0.0.1:15182/draft-editor?id=${publicationId}&state=public`);
  await publicationBody.waitFor();
  assert.ok((await (await fetch(readerUrl)).text()).includes("別のタブで追記した内容"));
  // Nothing to update: the editor says so instead of leaving for the list.
  await publicationPage.getByRole("button", { name: "更新する", exact: true }).click();
  await publicationPage.getByRole("heading", { name: "公開版と同じ内容です" }).waitFor();
  assert.ok(new URL(publicationPage.url()).pathname === "/draft-editor");
  await publicationPage.getByRole("button", { name: "エディタに戻る", exact: true }).click();
  await concurrentContext.close();
  const referencePage = await browser.newPage();
  await referencePage.goto("http://127.0.0.1:15182/draft-editor");
  await referencePage.getByLabel("タイトル", { exact: true }).fill("名前変更の参照元");
  const referenceBody = referencePage.getByRole("textbox", { name: "本文", exact: true });
  await referenceBody.fill("公開リンク [[確認して公開する記事]]");
  const referenceId = new URL(referencePage.url()).searchParams.get("id");
  await referencePage.getByRole("button", { name: "公開する", exact: true }).click();
  await referencePage.waitForURL("**/authoring/articles");
  await referencePage.goto(`http://127.0.0.1:15182/draft-editor?id=${referenceId}`);
  await referenceBody.waitFor();
  await referenceBody.fill("非公開で編集中の参照元");
  await until(async () => (await referencePage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await publicationPage.getByLabel("タイトル", { exact: true }).fill("名前変更した記事");
  // Only a publish that moves the public URL asks first, and it says what moves.
  const renameQuestion = publicationPage.waitForEvent("dialog");
  await publicationPage.getByRole("button", { name: "更新する", exact: true }).click();
  const declinedRename = await renameQuestion;
  assert.match(declinedRename.message(), /\/確認して公開する記事 から \/名前変更した記事 に変わります/);
  assert.match(declinedRename.message(), /公開済みの記事1件/);
  await declinedRename.dismiss();
  await until(async () => await publicationPage.getByRole("button", { name: "更新する", exact: true }).isEnabled());
  assert.equal((await fetch(`http://127.0.0.1:18082/${encodeURIComponent("確認して公開する記事")}`, { redirect: "manual" })).status, 200);
  publicationPage.once("dialog", (dialog) => dialog.accept());
  await publicationPage.getByRole("button", { name: "更新する", exact: true }).click();
  await publicationPage.waitForURL("**/authoring/articles");
  await publicationPage.goto(`http://127.0.0.1:15182/draft-editor?id=${publicationId}&state=public`);
  await publicationBody.waitFor();
  const oldRouteUrl = `http://127.0.0.1:18082/${encodeURIComponent("確認して公開する記事")}`;
  await until(async () => (await fetch(oldRouteUrl, { redirect: "manual" })).status === 301);
  const oldRoute = await fetch(oldRouteUrl, { redirect: "manual" });
  assert.equal(oldRoute.status, 301);
  assert.ok(decodeURIComponent(oldRoute.headers.get("location")).endsWith("/名前変更した記事"));
  const publicReference = await (await fetch(`http://127.0.0.1:18082/api/pages/${referenceId}`)).text();
  assert.ok(publicReference.includes("名前変更した記事"));
  assert.ok(!publicReference.includes("非公開で編集中"));
  assert.equal(await referenceBody.inputValue(), "非公開で編集中の参照元");
  const publicationAlert = publicationPage.locator(".draft-editor__status > [role=alert]");
  await publicationPage.getByLabel("タイトル", { exact: true }).fill("名前変更の参照元");
  await until(async () => (await publicationAlert.textContent()).includes("別の記事で使用中"));
  await publicationBody.fill("URLの衝突中に書いた本文");
  await publicationPage.getByLabel("タイトル", { exact: true }).fill("衝突を避けたタイトル");
  await until(async () => (await publicationPage.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  assert.equal(await publicationAlert.textContent(), "");
  const collisionCheck = await browser.newContext();
  const collisionPage = await collisionCheck.newPage();
  await collisionPage.goto(publicationPage.url());
  await until(async () => await collisionPage.getByLabel("タイトル", { exact: true }).inputValue() === "衝突を避けたタイトル");
  assert.equal(await collisionPage.getByRole("textbox", { name: "本文", exact: true }).inputValue(), "URLの衝突中に書いた本文");
  await collisionCheck.close();
  await referencePage.close();
  await publicationPage.close();
  assert.deepEqual(errors, []);
  console.log(process.argv.includes("--publication-only")
    ? "PASS: publication acceptance, lost response retry, concurrent edit rejection, update, rename & public isolation"
    : "PASS: reopen, shared public preview wide/narrow/offline, Undo/Redo, API-offline reload/reconnect, lost response retry, deployment failure recovery, remote refresh, continuous-input save, metadata conflicts/reload/choice/send race, independent metadata merge, same-browser offline tabs/reload/conflict/flight handoff, storage quota warning/export/recovery, oversized retention, public isolation");
} finally {
  await browser?.close();
  for (const child of children) child.kill("SIGTERM");
}
