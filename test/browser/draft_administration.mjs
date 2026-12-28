import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { chromium } from "playwright-core";

const children = [];
const token = crypto.randomUUID();
function start(args, env = {}) {
  const child = spawn("mise", ["exec", "--", ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", data => { output += data; });
  child.stderr.on("data", data => { output += data; });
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
  for (let i = 0; i < 200; i++) { if (await check()) return; await setTimeout(100); }
  assert.fail("Timed out waiting for article state");
}
let browser;
try {
  const apiLog = start(["ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"], { DRAFT_TEST_TOKEN: token, DRAFT_TEST_LEGACY_DIARY: "1" });
  const viteLog = start(["node", "node_modules/vite/bin/vite.js", "--port", "15182"], { AUTHORING_API_ORIGIN: "http://127.0.0.1:18082" });
  await ready("http://127.0.0.1:18082/api/draft-test-health", apiLog);
  await ready("http://127.0.0.1:15182/api/draft-test-health", viteLog);
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let listRequests = 0;
  await page.route("**/api/authoring/drafts?*", async route => {
    listRequests += 1;
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    const article = {
      id: cursor ? "pagination-second" : "pagination-first",
      head: 0,
      metadata: { title: cursor ? "2件目" : "1件目", page_type: "named", page_date: "", cover_mode: "auto", cover_image_url: null },
      updated_at: cursor ? "2026-09-19T00:00:00Z" : "2026-09-20T00:00:00Z",
      public_route: null,
      public_hash: null,
      state: "draft",
      publication: null,
    };
    await route.fulfill({ json: { articles: [article], cursor: cursor ? null : "next-page" } });
  });
  await page.goto("http://127.0.0.1:15182/authoring/articles");
  const ledger = page.getByRole("region", { name: "記事一覧", exact: true });
  await page.getByRole("button", { name: "さらに読み込む" }).waitFor();
  assert.equal(listRequests, 1);
  assert.equal(await ledger.locator("tbody tr").count(), 1);
  const stateTabs = page.getByRole("navigation", { name: "記事の状態" });
  await stateTabs.getByRole("button", { name: "公開中", exact: true }).click();
  await page.getByText("読み込み済みの記事には該当がありません。", { exact: false }).waitFor();
  assert.ok(await page.getByRole("button", { name: "さらに読み込む" }).isVisible());
  await stateTabs.getByRole("button", { name: "すべて", exact: true }).click();
  await page.getByRole("button", { name: "さらに読み込む" }).click();
  await until(async () => await ledger.locator("tbody tr").count() === 2);
  assert.equal(listRequests, 2);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await until(async () => listRequests === 4);
  assert.equal(await ledger.locator("tbody tr").count(), 2, "returning to the tab keeps the pages already loaded");
  await page.unroute("**/api/authoring/drafts?*");
  await page.route("**/api/authoring/drafts?*", route => route.fulfill({ status: 401, json: { error: "GitHub login is required to view drafts" } }));
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  assert.equal(await page.getByRole("link", { name: "ログインし直す" }).getAttribute("href"), "/api/auth/github?return_to=%2Fauthoring%2Farticles");
  await page.unroute("**/api/authoring/drafts?*");
  await page.unroute("**/api/authoring/drafts?*");
  await page.reload();
  const menu = page.getByRole("navigation", { name: "執筆メニュー" });
  await menu.waitFor();
  assert.deepEqual(await menu.locator(":scope > a, :scope > button").allTextContents(), ["日記を書く", "過去の日記を書く", "記事を書く", "記事の管理", "Webmention", "端末", "エージェント", "ホーム"]);
  const diaryAction = menu.getByRole("link", { name: "今日の日記を書く" });
  await diaryAction.hover();
  assert.deepEqual(await diaryAction.evaluate(element => {
    const style = getComputedStyle(element);
    return [style.backgroundColor, style.color];
  }), ["rgb(52, 120, 92)", "rgb(247, 247, 244)"]);
  await menu.getByRole("link", { name: "Webmentionを管理" }).click();
  await page.getByRole("heading", { name: "Webmention", exact: true }).waitFor();
  assert.deepEqual(await menu.locator(":scope > a, :scope > button").allTextContents(), ["日記を書く", "過去の日記を書く", "記事を書く", "記事の管理", "Webmention", "端末", "エージェント", "ホーム"]);
  assert.equal(await menu.evaluate(element => element.getBoundingClientRect().width), 224);
  assert.equal(await page.locator("body > .site-header").isVisible(), false);
  const mentionTabs = page.getByRole("navigation", { name: "Webmentionの状態" });
  await mentionTabs.getByRole("button", { name: /承認済み/ }).click();
  await page.getByRole("region", { name: "承認済み", exact: true }).waitFor();
  await until(async () => !(await page.getByRole("status").count()));
  assert.equal(await page.getByRole("alert").count(), 0, (await page.getByRole("alert").allTextContents()).join(" "));
  await page.screenshot({ path: "/tmp/weblog-webmention-admin-unified.png", fullPage: true });
  assert.equal(await page.locator(".page-shell").evaluate(element => getComputedStyle(element).padding), "0px");
  await page.setViewportSize({ width: 320, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: "/tmp/weblog-webmention-admin-mobile.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole("navigation", { name: "執筆メニュー" }).getByRole("link", { name: "記事の管理（記事一覧）", exact: true }).click();
  await menu.waitFor();
  assert.equal(await page.title(), "記事の管理 · weblog.ason.as");
  const filters = page.getByRole("navigation", { name: "記事の状態" });
  assert.ok(await filters.evaluate((element) => Boolean(element.closest(".draft-admin-ledger"))));
  await page.screenshot({ path: "/tmp/weblog-draft-admin-tabs.png" });
  const pastDiaryAction = menu.getByRole("button", { name: "過去の日記を書く", exact: true });
  const pastDiaryDialog = page.getByRole("dialog", { name: "過去の日記を書く" });
  const pastDiaryDate = pastDiaryDialog.getByLabel("日付", { exact: true });
  const [today, yesterday, tomorrow] = await page.evaluate(() => [0, -1, 1].map(offset => {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }));
  await pastDiaryAction.click();
  await pastDiaryDialog.waitFor();
  assert.equal(await pastDiaryDate.inputValue(), yesterday);
  assert.equal(await pastDiaryDate.getAttribute("max"), today);
  await page.screenshot({ path: "/tmp/weblog-past-diary-dialog.png" });
  await page.keyboard.press("Escape");
  await pastDiaryDialog.waitFor({ state: "hidden" });
  assert.equal(await pastDiaryAction.evaluate(element => element === document.activeElement), true);
  await pastDiaryAction.click();
  await pastDiaryDialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await pastDiaryDialog.waitFor({ state: "hidden" });
  assert.equal(await pastDiaryAction.evaluate(element => element === document.activeElement), true);
  const listUrl = page.url();
  await pastDiaryAction.click();
  await pastDiaryDate.fill(tomorrow);
  await pastDiaryDialog.getByRole("button", { name: "日記を書く", exact: true }).click();
  assert.equal(await pastDiaryDate.evaluate(element => element.validity.rangeOverflow), true);
  assert.ok(await pastDiaryDialog.isVisible());
  assert.equal(page.url(), listUrl);
  const pastDate = "2026-09-01";
  await pastDiaryDate.fill(pastDate);
  const dailyRequest = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/api/authoring/drafts/daily"));
  await pastDiaryDialog.getByRole("button", { name: "日記を書く", exact: true }).click();
  assert.deepEqual((await dailyRequest).postDataJSON(), { date: pastDate });
  const diaryDay = page.locator(".draft-diary-title time");
  await diaryDay.waitFor();
  assert.equal(await diaryDay.textContent(), pastDate);
  const pastDiary = new URL(page.url()).searchParams.get("id");
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await menu.waitFor();
  await pastDiaryAction.click();
  await pastDiaryDate.fill(pastDate);
  await pastDiaryDialog.getByRole("button", { name: "日記を書く", exact: true }).click();
  await diaryDay.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("id"), pastDiary);
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await menu.waitFor();
  await page.getByRole("link", { name: "今日の日記を書く", exact: true }).click();
  await diaryDay.waitFor();
  assert.deepEqual(await menu.locator(":scope > a, :scope > button").allTextContents(), ["日記を書く", "過去の日記を書く", "記事を書く", "記事の管理", "Webmention", "端末", "エージェント", "ホーム"]);
  assert.equal(await menu.locator("button:not(dialog button, [data-action=\"past-diary\"])").count(), 0);
  const diaryBody = page.getByRole("textbox", { name: "本文", exact: true });
  assert.ok(await diaryBody.evaluate(field => field === document.activeElement));
  assert.equal(await page.getByLabel("タグ", { exact: true }).count(), 0);
  await diaryBody.fill("今日の日記の本文");
  const diaryDate = await diaryDay.textContent();
  await page.getByRole("button", { name: "タイトルをつける" }).click();
  const diaryTitle = page.getByRole("textbox", { name: "日記のタイトル（任意）" });
  await diaryTitle.fill("日付とは別の日記タイトル");
  assert.equal(await page.locator(".draft-preview h1").textContent(), "日付とは別の日記タイトル");
  // Keep the title focused until the server has the edit.
  const diaryId = new URL(page.url()).searchParams.get("id");
  await until(async () => {
    const response = await page.request.get(
      `http://127.0.0.1:15182/api/authoring/drafts/${diaryId}?protocol=1&generation=1&cursor=0`,
    );
    if (!response.ok()) return false;
    const { metadata } = await response.json();
    return metadata.diary_heading.value === "日付とは別の日記タイトル" && metadata.title.value === diaryDate && metadata.page_type.value === "date";
  });
  const titledDiary = page.url();
  assert.ok(await diaryTitle.evaluate(field => field === document.activeElement));
  await page.reload();
  assert.equal(await diaryTitle.inputValue(), "日付とは別の日記タイトル");
  await page.getByRole("link", { name: /記事一覧/ }).click();
  const diaryRow = ledger.getByRole("row").filter({ has: page.getByRole("link", { name: "日付とは別の日記タイトル", exact: true }) });
  await diaryRow.waitFor();
  assert.ok((await diaryRow.textContent()).includes(`/${diaryDate}`));
  const diarySearch = page.getByRole("searchbox", { name: "タイトルまたはURLで検索" });
  for (const query of ["日付とは別", diaryDate, "/" + diaryDate]) {
    const listed = page.waitForResponse(response => response.url().includes("/api/authoring/drafts?") && decodeURIComponent(response.url()).includes(query));
    await diarySearch.fill(query);
    await listed;
    await diaryRow.waitFor();
  }
  await page.getByRole("link", { name: "今日の日記を書く", exact: true }).click();
  await diaryDay.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("id"), diaryId);
  assert.equal(await diaryDay.textContent(), diaryDate);
  assert.equal(await diaryBody.inputValue(), "今日の日記の本文");
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await page.getByRole("link", { name: "新しい記事を書く", exact: true }).click();
  await page.getByLabel("タイトル", { exact: true }).fill("管理画面の実データ");
  const body = page.getByRole("textbox", { name: "本文", exact: true });
  await body.fill("検索と再開を確認する本文");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  const article = page.url();
  let releaseList;
  const listGate = new Promise(resolve => { releaseList = resolve; });
  await page.route("**/api/authoring/drafts?*", async route => {
    await listGate;
    await route.fulfill({ status: 503, body: "Unavailable" });
  });
  await page.getByRole("link", { name: /記事一覧/ }).click();
  const checkingRow = ledger.locator("tbody tr").filter({ has: page.getByRole("link", { name: "管理画面の実データ", exact: true }) });
  await checkingRow.getByRole("img", { name: "サーバーの保存状態を確認中", exact: true }).waitFor();
  assert.equal(await checkingRow.locator('[data-state="unknown"], [data-state="attention"], [data-tone="unknown"]').count(), 0);
  assert.equal(await checkingRow.getByText("要確認", { exact: true }).count(), 0);
  releaseList();
  await checkingRow.getByRole("img", { name: "サーバー保存を未確認", exact: true }).waitFor();
  await checkingRow.getByText("要確認", { exact: true }).waitFor();
  await page.unroute("**/api/authoring/drafts?*");
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await checkingRow.getByRole("img", { name: "サーバーに保存済み", exact: true }).waitFor();
  const search = page.getByRole("searchbox", { name: "タイトルまたはURLで検索" });
  await search.fill("管理画面");
  const detail = ledger.locator("tbody tr").filter({ has: page.getByRole("link", { name: "管理画面の実データ", exact: true }) });
  async function editRow() {
    await detail.getByRole("button", { name: "管理画面の実データの操作", exact: true }).click();
    await page.getByRole("menuitem", { name: /編集$/ }).click();
  }
  await until(async () => await ledger.locator("tbody tr").count() === 1);
  await page.screenshot({ path: "/tmp/weblog-170-wide.png" });
  await editRow();
  await until(async () => await body.inputValue() === "検索と再開を確認する本文");
  assert.equal(page.url(), article);
  await fetch("http://127.0.0.1:18082/api/draft-test-search-failure", { method: "POST", headers: { "X-Draft-Test-Token": token } });
  await page.getByRole("button", { name: "公開する", exact: true }).click();
  await page.waitForURL("**/authoring/articles");
  await search.fill("管理画面");
  await detail.getByRole("button", { name: "管理画面の実データの操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "公開処理を再試行" }).click();
  await until(async () => await detail.getByRole("img", { name: "反映済み" }).count() === 3);
  assert.ok(!(await detail.textContent()).includes("反映済み"));
  assert.equal(await detail.locator("details").count(), 0);
  assert.ok(await detail.locator(".draft-admin-status-cell").isVisible());
  const stageCheck = detail.locator(".draft-admin-stage-check").first();
  assert.ok(await stageCheck.isVisible());
  assert.equal(await stageCheck.evaluate(element => getComputedStyle(element).color), "rgb(52, 120, 92)");
  assert.ok(!(await detail.textContent()).includes("反映完了"));
  assert.ok(await detail.locator(".draft-admin-stages li").evaluateAll(elements => elements.every(element => Math.abs(element.getBoundingClientRect().top - elements[0].getBoundingClientRect().top) < 1)));
  await page.screenshot({ path: "/tmp/weblog-authoring-status-columns.png", fullPage: true });
  assert.ok((await detail.textContent()).includes("公開中"));
  await editRow();
  await page.getByRole("button", { name: "更新する", exact: true }).waitFor();
  assert.equal(await menu.evaluate(element => element.getBoundingClientRect().width), 224);
  assert.equal(await page.locator(".draft-editor").evaluate(element => getComputedStyle(element).backgroundColor), "rgb(247, 247, 244)");
  assert.equal(await page.locator(".draft-editor").evaluate(element => getComputedStyle(element).paddingInlineStart), "224px");
  assert.equal(await page.locator(".draft-preview__document").evaluate(element => getComputedStyle(element).backgroundColor), "rgb(255, 255, 255)");
  await page.screenshot({ path: "/tmp/weblog-authoring-editor-parchment.png" });
  await body.fill("公開後に追記した本文");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await page.getByRole("navigation", { name: "記事の状態" }).getByRole("button", { name: "未公開の変更あり" }).click();
  await until(async () => await ledger.locator("tbody tr").count() === 1);
  await editRow();
  await body.fill("検索と再開を確認する本文");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "記事の状態" }).getByRole("button", { name: "公開中" }).click();
  await until(async () => await ledger.locator("tbody tr").count() === 1);
  assert.ok((await ledger.textContent()).includes("管理画面の実データ"));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: "/tmp/weblog-170-narrow.png", fullPage: true });
  await editRow();
  await until(async () => await body.inputValue() === "検索と再開を確認する本文");
  await context.setOffline(true);
  await body.fill("端末にだけ保存した本文");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("端末に保存済み"));
  await page.route("**/api/authoring/drafts/**", route => route.abort());
  await context.setOffline(false);
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await search.fill("管理画面");
  await until(async () => (await detail.textContent()).includes("未送信あり"));
  assert.equal(await detail.locator(".draft-admin-save-status").getAttribute("aria-label"), "端末に未送信の変更あり");
  await page.screenshot({ path: "/tmp/weblog-authoring-pending-badge.png", fullPage: true });
  await editRow();
  await body.fill("検索と再開を確認する本文");
  await until(async () => (await page.locator(".draft-editor__sync-status").textContent()).includes("端末に保存済み"));
  await page.getByRole("link", { name: /記事一覧/ }).click();
  await search.fill("管理画面");
  await until(async () => (await detail.textContent()).includes("未送信あり"));
  assert.ok((await detail.textContent()).includes("公開中"), "local content equal to the published hash stays public despite pending CRDT updates");
  await page.route("**/api/authoring/drafts?*", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const row = data.articles.find(row => row.id === new URL(article).searchParams.get("id"));
    row.publication.status = "superseded";
    for (const stage of row.publication.stages) stage.status = "superseded";
    await route.fulfill({ response, json: data });
  });
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  assert.equal(await detail.locator("details").count(), 0);
  await detail.getByText("この公開処理は失効しました。エディタで内容を再確認してください。").waitFor();
  assert.ok(!(await detail.textContent()).includes("処理中"));
  assert.equal(await detail.getByRole("menuitem", { name: "公開処理を再試行" }).count(), 0);
  await page.unroute("**/api/authoring/drafts/**");
  await page.unroute("**/api/authoring/drafts?*");
  await page.goto(titledDiary);
  await page.getByRole("button", { name: "公開する", exact: true }).click();
  await page.waitForURL("**/authoring/articles");
  async function verifyPublishedDiary(title) {
    const published = await fetch("http://127.0.0.1:18082/" + diaryDate, { redirect: "error" });
    assert.equal(published.status, 200);
    const html = await published.text();
    assert.ok(html.includes("今日の日記の本文"));
    assert.ok(html.includes('<h1 class="p-name">' + title + '</h1>'));
    assert.ok(html.includes('<meta property="og:title" content="' + title + '"'));
    assert.equal(html.includes('<time class="article-reading-day"'), title !== diaryDate);
    const home = await (await fetch("http://127.0.0.1:18082/api/pages")).json();
    const card = home.pages.find(entry => entry.id === diaryId);
    assert.equal(card.route, diaryDate);
    assert.equal(card.title, title);
    const feed = await (await fetch("http://127.0.0.1:18082/feed.xml")).text();
    assert.ok(feed.includes("<title>" + title + "</title>"));
    const term = title === diaryDate ? "今日の日記の本文" : title;
    const searchResult = await fetch("http://127.0.0.1:18082/api/search?q=" + encodeURIComponent(term));
    assert.equal(searchResult.status, 200);
    const { results } = await searchResult.json();
    assert.equal(results.find(hit => hit.route === diaryDate)?.title, title);
  }

  // Check the actual published HTML at the date URL before and after each
  // title-only update, including removing and then adding a title again.
  let publishedTitle = "日付とは別の日記タイトル";
  await verifyPublishedDiary(publishedTitle);
  await page.setViewportSize({ width: 1440, height: 960 });
  for (const next of ["下書きで変更した表題", "", "日付とは別の日記タイトル"]) {
    const currentRow = ledger.getByRole("row").filter({ has: page.getByRole("link", { name: publishedTitle, exact: true }) });
    await currentRow.getByText("公開中", { exact: true }).waitFor();
    await currentRow.getByRole("link", { name: publishedTitle, exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("id"), diaryId);
    if (publishedTitle === diaryDate)
      await page.getByRole("button", { name: "タイトルをつける" }).click();
    if (next) await diaryTitle.fill(next);
    else await page.getByRole("button", { name: "日記のタイトルをクリア" }).click();
    await page.locator(".draft-editor__sync-status").filter({ hasText: "サーバーに保存済み" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "更新する", exact: true }).isEnabled());
    await page.getByRole("link", { name: /記事一覧/ }).click();
    const editedRow = ledger.getByRole("row").filter({ has: page.getByRole("link", { name: next || diaryDate, exact: true }) });
    await editedRow.getByText("未公開の変更あり", { exact: true }).waitFor();
    assert.equal(await editedRow.getByRole("link", { name: /の公開記事を開く/ }).getAttribute("href"), "/" + diaryDate);
    await verifyPublishedDiary(publishedTitle);
    await editedRow.getByRole("link", { name: next || diaryDate, exact: true }).click();
    await diaryDay.waitFor();
    assert.equal(await diaryBody.inputValue(), "今日の日記の本文");
    await page.getByRole("button", { name: "更新する", exact: true }).click();
    await page.waitForURL("**/authoring/articles");
    publishedTitle = next || diaryDate;
    await verifyPublishedDiary(publishedTitle);
  }
  await diaryRow.getByRole("link", { name: publishedTitle, exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  let sentMentions = 0;
  await page.route("**/api/authoring/drafts/*/webmentions", async route => {
    if (route.request().method() === "POST") {
      sentMentions += 1;
      assert.deepEqual(route.request().postDataJSON(), { version_id: "saved-version" });
    }
    await route.fulfill({ json: { version_id: "saved-version", enabled: true, pending: false,
      targets: sentMentions ? [] : ["https://example.net/new"] } });
  });
  await page.getByRole("textbox", { name: "本文", exact: true }).fill("今日の日記の本文\n\n[追加リンク](https://example.net/new)");
  await page.getByRole("button", { name: "更新する", exact: true }).click();
  await page.waitForURL("**/authoring/articles");
  const sendMention = page.getByRole("row").filter({ has: page.getByRole("link", { name: "日付とは別の日記タイトル", exact: true }) }).getByRole("button", { name: "Webmentionを送る", exact: true });
  await sendMention.waitFor();
  assert.equal(sentMentions, 0);
  await page.screenshot({ path: "/tmp/weblog-webmention-article-list.png" });
  await sendMention.click();
  await page.getByText("Webmentionの送信を受け付けました。", { exact: false }).waitFor();
  assert.equal(sentMentions, 1);
  assert.equal(await sendMention.count(), 0);

  await page.unroute("**/api/authoring/drafts?*");
  const examples = [
    ["日々の記録と、これから書きたいこと", "public", 3],
    ["デスクトップ環境改善計画2026", "unpublished_changes", 2],
    ["2026-09-22", "draft", 0],
    ["小さな道具をつくる楽しみ", "unknown", 1],
    ["とても長い記事タイトルでも途中で切らずに読めるように、日々の工夫と暮らしの記録をまとめる", "public", 0],
  ].map(([title, state, count], index) => ({
    id: `visual-article-${index}`, head: 1,
    metadata: { title, page_type: "named", page_date: "", cover_mode: "auto", cover_image_url: null },
    updated_at: "2026-09-22T13:40:00Z", published_at: state === "draft" ? null : "2026-09-19T11:00:00Z",
    public_route: state === "draft" ? null : title, public_hash: state === "draft" ? null : "published",
    webmention_count: count, state,
    state_error: state === "unknown" ? "公開状態を確認できません。再読み込みしてください。" : null,
    publication: index === 0 ? {
      id: "published", status: "completed",
      stages: ["atom", "html", "search"].map(stage => ({ stage, status: "completed" })),
    } : null,
  }));
  await page.route("**/api/authoring/drafts?*", route => route.fulfill({ json: { articles: examples, cursor: null } }));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("http://127.0.0.1:15182/authoring/articles");
  await ledger.getByRole("link", { name: examples[0].metadata.title, exact: true }).waitFor();
  // Fixture data exercises states and counts; delivery semantics are verified by backend tests.
  const exampleRow = ledger.locator("tbody tr").filter({ has: page.getByRole("link", { name: examples[0].metadata.title, exact: true }) });
  assert.equal(await exampleRow.locator(".draft-admin-mentions").textContent(), "3");
  assert.equal(await exampleRow.locator("time").first().getAttribute("datetime"), "2026-09-19T11:00:00Z");
  const openLink = exampleRow.getByRole("link", { name: /公開記事を開く/ });
  assert.equal(await openLink.getAttribute("target"), "_blank");
  assert.equal(await openLink.getAttribute("href"), `/${encodeURIComponent(examples[0].metadata.title)}`);
  assert.equal(await menu.evaluate(element => element.getBoundingClientRect().width), 224);
  await page.screenshot({ path: "/tmp/weblog-authoring-list-parchment.png", fullPage: true });
  const rowActions = exampleRow.getByRole("button", { name: /の操作/ });
  await rowActions.focus();
  await page.keyboard.press("ArrowDown");
  const editItem = page.getByRole("menuitem", { name: "編集", exact: true });
  await editItem.waitFor();
  assert.equal(await editItem.evaluate(element => element === document.activeElement), true);
  await page.keyboard.press("End");
  await page.screenshot({ path: "/tmp/weblog-authoring-row-menu.png" });
  await page.keyboard.press("Escape");
  assert.equal(await rowActions.evaluate(element => element === document.activeElement), true);
  await rowActions.click();
  await editItem.waitFor();
  await page.getByRole("heading", { name: "記事の管理", exact: true }).click();
  await until(async () => await editItem.count() === 0);
  const contrast = await exampleRow.locator(".draft-admin-title").evaluate(element => {
    const luminance = rgb => rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const background = luminance(getComputedStyle(document.querySelector(".draft-admin")).backgroundColor);
    const foreground = luminance(getComputedStyle(element).color);
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
  assert.ok(contrast >= 4.5);
  for (const width of [1440, 1290, 1280, 1200, 1199, 1024, 944, 943, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const aligned = await exampleRow.evaluate(row => [...row.cells].every(cell =>
      Math.abs(cell.getBoundingClientRect().top - row.cells[0].getBoundingClientRect().top) < 1));
    assert.equal(aligned, width >= 1200, `article columns at ${width}px`);
    const statusBesideTitle = await exampleRow.evaluate(row =>
      row.cells[2].getBoundingClientRect().left >= row.cells[0].getBoundingClientRect().right);
    assert.equal(statusBesideTitle, width >= 944, `status beside title at ${width}px`);
    if (width >= 944)
      assert.equal((await pastDiaryAction.boundingBox()).height, 44, `past diary fits one line at ${width}px`);
    const stagesAligned = await exampleRow.locator(".draft-admin-stages").evaluate(stages =>
      [...stages.children].every(item => item.offsetTop === stages.firstElementChild.offsetTop));
    assert.ok(stagesAligned, `publication stages at ${width}px`);
    // A title in the 1120-1360px range once shrank to a few dozen pixels and broke per character.
    assert.ok((await exampleRow.locator(".draft-admin-title").boundingBox()).width >= 160, `title column at ${width}px`);
    assert.ok(await exampleRow.locator("time").evaluateAll(elements => elements.every(element => {
      const [date, time] = [...element.children].map(child => child.getBoundingClientRect());
      return Math.abs(date.top - time.top) < 1 && element.getBoundingClientRect().right <= element.closest("td").getBoundingClientRect().right;
    })));
    await rowActions.click();
    await editItem.waitFor();
    const bounds = await page.getByRole("menu", { name: `${examples[0].metadata.title}の操作` }).boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `/tmp/weblog-authoring-list-${width}.png`, fullPage: true });
  }
  await page.route("**/api/auth/session", route => route.fulfill({ json: { can_edit: false, authenticated: false, authentication_required: true, csrf_token: "" } }));
  await page.goto("http://127.0.0.1:15182/authoring/articles?daily=1");
  await page.getByText("記事を管理するにはログインしてください。", { exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: "GitHubでログイン" }).getAttribute("href"), "/api/auth/github?return_to=%2Fauthoring%2Farticles%3Fdaily%3D1");
  await page.unroute("**/api/auth/session");
  assert.deepEqual(errors, []);
  console.log("PASS: diary heading & stable date URL, create/search/reopen, publication retry, restored published content, wide/narrow layout, local pending summary");
} finally {
  await browser?.close();
  for (const child of children.reverse()) child.kill("SIGTERM");
}
