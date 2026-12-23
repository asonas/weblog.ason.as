// Run npm run build first. Only the local fixture is served to Chrome.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const html = JSON.parse(execFileSync("ruby", ["-rbundler/setup", "test/fixtures/drafts/reader.rb"], { encoding: "utf8" }));
const origin = "http://127.0.0.1:15187";
const home = origin + "/2026-09-25";
const evidence = resolve("tmp/verify-public-diary");
await mkdir(evidence, { recursive: true });
const photo = await readFile("test/fixtures/article_comparison/assets/rubykaigi-follow-up.webp");
const { api: homeData } = JSON.parse(await readFile("test/fixtures/home_comparison/home.json", "utf8"));
const related = (route, related_by, excerpt, title = route) => ({
  id: route, route, title, related_by, related_urls: [], created_at: route + "T00:00:00Z",
  is_diary: route.startsWith("2026-"), excerpt, image_url: "/assets/" + route + ".webp",
});
const first = [
  related("2026-09-26", ["公園", "202609"], "公園で見かけた花の写真を見返した。"),
  related("2026-09-18", ["金曜日", "202609"], "先週の金曜日も公園を歩いた。"),
  related("2026-09-11", ["金曜日", "202609"], "この日は少し早めに家を出た。", "朝の記録"),
  related("2026-09-04", ["金曜日", "202609"], "夏の終わりに。"),
  related("2026-08-28", ["金曜日", "散歩"], "川沿いを歩く。"),
  related("2026-08-21", ["金曜日"], "写真を整理した。"),
];
const last = [related("2026-10-02", ["2026-09-25"], "前の週の日記に書いた話。")];
const button = (page, name) => page.getByRole("button", { name, exact: true });
const jump = page => page.getByRole("link", { name: "この記事のつながり", exact: true });
const back = page => page.getByRole("link", { name: "本文に戻る", exact: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];

async function newReader(width, variant = "titled", editor = false, large = false) {
  const page = await browser.newPage({
    viewport: { width, height: width > 900 ? 960 : 844 },
    reducedMotion: "reduce", locale: "ja-JP", hasTouch: width < 600,
    isMobile: width < 600,
  });
  page.setDefaultTimeout(6500);
  const document = large ? html[variant].replace("</head>", "<style>html { font-size: 200% }</style></head>") : html[variant];
  const responses = { fail: false, end: false, offsets: [], initial: first, next: last };
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin);
    if (url.pathname === "/") return route.fulfill({ path: "dist/site/index.html" });
    if (url.pathname === "/api/pages") return route.fulfill({ json: homeData.pages });
    if (url.pathname === "/api/tags") return route.fulfill({ json: homeData.tags });
    if (url.pathname === "/api/archive") return route.fulfill({ json: homeData.archive });
    if (url.pathname.startsWith("/static/authoring/")) {
      const type = url.pathname.endsWith(".css") ? "text/css" : "text/javascript";
      return route.fulfill({ contentType: type, path: "dist/site" + url.pathname });
    }
    if (url.pathname.startsWith("/assets/")) return route.fulfill({ contentType: "image/webp", body: photo });
    if (url.pathname === "/api/related") {
      const offset = Number(url.searchParams.get("offset"));
      assert.equal(url.searchParams.get("route"), "2026-09-25");
      responses.offsets.push(offset);
      if (responses.fail) return route.fulfill({ status: 503, body: "offline" });
      return route.fulfill({ json: { pages: offset ? responses.next : responses.initial, has_more: offset === 0 && !responses.end } });
    }
    if (url.pathname === "/api/auth/session") return route.fulfill({ json: { can_edit: editor } });
    if (url.pathname === "/api/diary-navigation") return route.fulfill({ json: { newer: "2026-09-26", older: "2026-09-24" } });
    if (url.pathname === "/api/embed") return route.fulfill({ json: { title: "公園の公式サイト" } });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    return route.fulfill({ contentType: "text/html", body: url.href === home ? document : '<html lang="ja"><article data-public-article><h1>移動先の記事</h1><div class="e-content">確認用です。</div></article></html>' });
  });
  await page.goto(home);
  await jump(page).waitFor();
  const shot = async name => {
    await page.screenshot({ path: resolve(evidence, name + ".png"), animations: "disabled" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name + " fits");
    const overlap = await page.locator(".header-nav :is(a,button,input):visible").evaluateAll(elements => {
      const boxes = elements.map(element => element.getBoundingClientRect());
      return boxes.some((a, i) => boxes.slice(i + 1).some(b =>
        Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
        Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1));
    });
    assert.equal(overlap, false, name + " header links never overlap");
  };
  return { page, shot, responses };
}

async function verifyReading(width, variant, editor = false) {
  const { page, shot } = await newReader(width, variant, editor);
  if (editor) await page.getByRole("link", { name: "この記事を編集" }).waitFor();
  const header = page.locator(".article-reading-header");
  const body = page.locator(".public-article-body");
  const cover = variant !== "plain";
  if (cover) await page.locator('.article-reading-header[data-media-state="ready"]').waitFor();
  assert.equal(await page.locator("link[rel=canonical]").getAttribute("href"), "https://weblog.ason.as/2026-09-25");
  assert.equal(await header.getByRole("heading").count(), 1);
  assert.equal(await header.locator("time").count(), variant === "date" ? 0 : 1);
  assert.equal(await body.locator("hr").count(), 1);
  assert.equal(await body.locator(".article-piece").count(), 2);
  assert.equal(await body.locator("img").count(), 2);
  assert.equal(await body.locator("img:visible").count(), width <= 768 && cover ? 1 : 2);
  await body.getByRole("link", { name: "公式サイト", exact: true }).waitFor();
  assert.equal(await body.locator("a[data-external]").count(), 1);
  if (variant === "titled" || variant === "date") {
    assert.equal((await header.boundingBox()).height, width <= 768 ? 232 : 432);
  }
  const metrics = await body.evaluate(element => {
    const css = getComputedStyle(element);
    return [css.fontSize, css.lineHeight, css.paddingLeft, element.firstElementChild.getBoundingClientRect().width];
  });
  if (width === 390) assert.deepEqual(metrics.slice(0, 3), ["17px", "30.6px", "20px"]);
  if (width === 1440) assert.equal(metrics[3], 736);
  assert.ok(await page.locator(".header-nav").evaluate(nav => nav.scrollWidth <= nav.clientWidth + 1), "header fits");
  await shot("reader-" + variant + "-" + width + (editor ? "-signed-in" : ""));
  if (variant === "titled" && width === 390 && !editor) {
    await button(page, "記事を検索").click();
    await page.getByRole("dialog", { name: "記事を検索" }).waitFor();
    await page.keyboard.press("Escape");
    await body.getByRole("link", { name: "公園", exact: true }).click();
    await page.getByRole("dialog").getByText("確認用です。", { exact: true }).waitFor();
    await button(page, "閉じる").click();
    assert.equal(page.url(), home);
  }
  if (variant === "date") {
    const siteNameFont = () => page.getByRole("link", { name: "weblog.ason.as", exact: true }).evaluate(link => {
      const { fontFamily, fontWeight } = getComputedStyle(link);
      return { fontFamily, fontWeight };
    });
    const readerFont = await siteNameFont();
    await page.goto(origin);
    await page.locator(".home-layout .atlas-header").waitFor();
    assert.deepEqual(readerFont, await siteNameFont(), "site name matches the home page");
  }
  await page.close();
}

async function openUniverse(page) {
  await page.evaluate(() => window.scrollTo(0, 317));
  await jump(page).focus();
  await page.keyboard.press("Enter");
  await back(page).waitFor();
  await page.locator('.ug-root[aria-busy="false"]').waitFor();
}

async function checkTargets(page) {
  const tooSmall = await page.locator(".ug-root :is(a,button):visible, .header-nav :is(a,button):visible").evaluateAll(nodes =>
    nodes.filter(el => el.offsetWidth < 44 || el.offsetHeight < 44).map(el => [el.className, el.textContent, el.offsetWidth, el.offsetHeight]));
  assert.deepEqual(tooSmall, []);
  const collisions = await page.locator(".ug-map:visible").evaluateAll(maps => maps.flatMap(map => {
    const bounds = map.getBoundingClientRect();
    const issues = [];
    const parts = Array.from(map.querySelectorAll(".ug-photo, .ug-dot, .ug-caption, .ug-offset"));
    for (const [i, element] of parts.entries()) {
      const a = element.getBoundingClientRect();
      if (a.left < bounds.left - 1 || a.right > bounds.right + 1 || a.top < bounds.top - 1 || a.bottom > bounds.bottom + 1)
        issues.push(["overflow", element.className, element.textContent]);
      for (const other of parts.slice(i + 1)) {
        const b = other.getBoundingClientRect();
        if (Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1)
          issues.push(["overlap", element.className, element.textContent, other.className, other.textContent]);
      }
      const button = element.closest("button");
      if (button && element.classList.contains("ug-caption")) {
        const hit = document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2);
        if (hit && hit.closest(".ug-map") && hit.closest("button") !== button)
          issues.push(["missed target", element.textContent]);
      }
    }
    return issues;
  }));
  assert.deepEqual(collisions, []);
}

async function verifyMap(width) {
  const { page, shot, responses } = await newReader(width);
  await openUniverse(page);
  const map = page.getByRole("group", { name: "記事の関係図" });
  const detail = page.getByRole("region", { name: "選択したつながり" });
  const preview = detail.getByRole("link");
  assert.equal(await preview.getAttribute("href"), "/2026-09-26");
  assert.match(await detail.textContent(), /「公園」へのリンク元/);
  const area = await map.boundingBox();
  const side = await detail.boundingBox();
  assert.ok(width > 1000 ? area.x + area.width <= side.x : area.y + area.height <= side.y);
  await checkTargets(page);
  await shot("map-topics-" + width);
  await button(page, "一覧").click();
  await page.locator(".ug-list a[href='https://example.org/park']").waitFor();
  assert.equal(await page.locator(".ug-list a[href='/2026-09-26']").count() > 0, true);
  await shot("list-topics-" + width);
  await button(page, "関係図").click();
  await button(page, width > 1000 ? "日付で探す" : "日付").click();
  await button(page.getByRole("navigation", { name: "日付の絞り込み" }), "金曜日").waitFor();
  assert.equal(await preview.getAttribute("href"), "/2026-09-18");
  assert.match(await detail.textContent(), /同じ金曜日.*1週間前/);
  await shot("map-dates-" + width);
  const second = map.getByRole("button", { name: /9月11日/ });
  const positions = () => map.getByRole("button").evaluateAll(nodes => nodes.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height];
  }));
  const initial = await positions();
  await second.focus();
  await page.keyboard.press("Enter");
  assert.equal(await preview.getAttribute("href"), "/2026-09-11");
  assert.match(await detail.textContent(), /同じ金曜日.*2週間前/);
  assert.equal(await second.getAttribute("aria-pressed"), "true");
  assert.deepEqual(await positions(), initial);
  await checkTargets(page);
  await shot("map-earlier-" + width);
  const position = await page.evaluate(() => scrollY);
  await preview.click();
  await page.waitForURL(origin + "/2026-09-11");
  await page.goBack();
  await back(page).waitFor();
  await page.locator('.ug-root[aria-busy="false"]').waitFor();
  assert.equal(await second.getAttribute("aria-pressed"), "true");
  assert.equal(await preview.getAttribute("href"), "/2026-09-11");
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - position) < 3);
  await button(page, "一覧").click();
  await checkTargets(page);
  await shot("list-dates-" + width);
  await back(page).click();
  await page.waitForFunction(() => scrollY === 317);
  assert.equal(await jump(page).evaluate(link => link === document.activeElement), true);

  if (width === 390) {
    await jump(page).click();
    await button(page, "リンク元").click();
    await page.getByText(/読み込んだ記事の中には/).waitFor();
    await page.getByRole("heading", { name: "ほかのつながり" }).waitFor();
    await shot("incoming-partial");
    responses.fail = true;
    await button(page, "続きを読み込む").click();
    await page.getByText("関連する記事を読み込めませんでした。").waitFor();
    assert.equal(await page.locator(".ug-empty").count(), 0);
    await shot("incoming-failed");
    responses.fail = false;
    await button(page, "もう一度読み込む").click();
    const incoming = page.locator('.ug-list a[href="/2026-10-02"]');
    await incoming.waitFor();
    assert.deepEqual(responses.offsets.slice(-2), [first.length, first.length]);
    await shot("incoming-loaded");
    await incoming.click();
    await page.waitForURL(origin + "/2026-10-02");
    await page.goBack();
    await incoming.waitFor();
    assert.equal(await button(page, "リンク元").getAttribute("aria-pressed"), "true");
    assert.deepEqual(responses.offsets.slice(-2), [0, first.length]);
  }
  await page.close();
}

async function verifyLinkControls(width) {
  const { page, responses, shot } = await newReader(width);
  await openUniverse(page);
  const views = page.getByRole("group", { name: "つながりの表示形式" });
  const map = page.getByRole("group", { name: "記事の関係図" });
  const preview = page.getByRole("region", { name: "選択したつながり" }).getByRole("link");
  const screens = async list => {
    assert.equal(await button(views, "関係図").getAttribute("aria-pressed"), String(!list));
    assert.equal(await button(views, "一覧").getAttribute("aria-pressed"), String(list));
    assert.equal(await map.isVisible(), !list);
    assert.equal(await page.locator(".ug-list").isVisible(), list);
  };
  await screens(false);
  await button(views, "関係図").click();
  await screens(false);
  await button(page, "リンク先").click();
  const bounds = async () => [await map.boundingBox(), await map.locator(".ug-current").boundingBox()];
  const initial = await bounds();
  if (width > 1000) {
    const checkAction = async text => {
      await preview.getByRole("heading").hover();
      const underlined = await preview.evaluate(a => [a, ...a.querySelectorAll("*")]
        .filter(el => getComputedStyle(el).textDecorationLine.includes("underline"))
        .map(el => el.textContent));
      assert.deepEqual(underlined, [text]);
    };
    await checkAction("この記事を読む");
    const park = button(map, "公園");
    await park.hover();
    await page.mouse.down();
    assert.equal(await park.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
    await page.mouse.up();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.deepEqual(await park.evaluate(el => [
      el.matches(":focus-visible"), getComputedStyle(el).outlineStyle,
      getComputedStyle(el.querySelector(".ug-dot"), "::after").borderStyle,
    ]), [true, "none", "solid"]);
    await checkAction("関連する記事を見る");
    const others = page.locator(".ug-side .ug-other");
    assert.equal(await others.locator("h3").textContent(), "「公園」にリンクしている日記");
    assert.equal(await others.getByRole("link").getAttribute("href"), "/2026-09-26");
    await shot("map-action-" + width);
  }
  await button(page, width > 1000 ? "日付で探す" : "日付").click();
  const filters = page.getByRole("navigation", { name: "日付の絞り込み" });
  assert.deepEqual(await bounds(), initial, "changing the lane keeps the map and current article in place");
  if (width > 1000) {
    assert.equal(await page.locator(".ug-side .ug-other h3").textContent(), "同じ金曜日の日記");
    assert.equal(await page.locator(".ug-side .ug-other a").first().getAttribute("href"), "/2026-09-11");
  }
  await button(filters, "202609").click();
  assert.equal(await button(filters, "0925").isVisible(), true);
  assert.deepEqual(await bounds(), initial);
  assert.match(await preview.textContent(), /202609/);
  await button(views, "一覧").click();
  await screens(true);
  assert.match(await page.locator(".ug-list h3").textContent(), /読み込み済み 4件/);
  assert.deepEqual(responses.offsets, [0], "switching views never requests another page");
  await button(views, "関係図").click();
  await button(page, "続きを一覧で見る").click();
  await page.locator('.ug-root[aria-busy="false"]').waitFor();
  await screens(true);
  assert.deepEqual(responses.offsets, [0, first.length]);
  assert.equal(await button(filters, "202609").getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("heading", { name: "202609" }).isVisible(), true);
  assert.equal(await page.locator(".ug-list li").count(), 4);
  assert.match(await page.locator(".ug-status").textContent(), /新たに読み込んだ1件に「202609」の記事はありませんでした。全4件/);
  await button(views, "関係図").click();
  await screens(false);
  assert.equal(await button(page, "続きを一覧で見る").count(), 0);
  await button(views, "一覧").click();
  assert.match(await page.locator(".ug-list h3").textContent(), /全4件/);
  assert.deepEqual(responses.offsets, [0, first.length]);
  await button(views, "関係図").click();
  await button(page, "リンク元").click();
  assert.equal(await preview.getAttribute("href"), "/2026-10-02");
  await page.close();
}

async function verifyMoreFromList() {
  const { page, responses } = await newReader(390);
  // Load the closest previous Friday after the reader has selected an older one.
  responses.initial = first.filter(entry => entry.route !== "2026-09-18");
  responses.next = first.filter(entry => entry.route === "2026-09-18");
  await openUniverse(page);
  await button(page, "日付").click();
  await button(page, "一覧").click();
  const selected = page.locator(".ug-list a[data-selected=true]");
  assert.equal(await selected.getAttribute("href"), "/2026-09-11");
  await button(page, "続きを読み込む").click();
  await page.locator(".ug-footer").getByText("1件の記事を追加しました。").waitFor();
  assert.equal(await selected.getAttribute("href"), "/2026-09-11");
  assert.equal(await page.locator(".ug-list li a").first().getAttribute("href"), "/2026-09-18");
  await button(page, "関係図").click();
  await button(page, "ほか3件を一覧で見る").click();
  assert.equal(await selected.getAttribute("href"), "/2026-09-11");
  assert.deepEqual(responses.offsets, [0, responses.initial.length]);
  await page.close();
}

async function verifyMoreFromMap() {
  const { page, responses } = await newReader(1024);
  await openUniverse(page);
  responses.fail = true;
  await button(page, "続きを一覧で見る").click();
  const retry = button(page, "もう一度読み込む");
  await retry.waitFor();
  assert.ok((await retry.boundingBox()).y < 500, "retry is next to the error above the list");
  responses.fail = false;
  await retry.click();
  await page.getByText("1件の記事を追加しました。").waitFor();
  // One new article is listed under both 日記 and この記事へのリンク元.
  assert.equal(await page.locator('.ug-list a[href="/2026-10-02"]').count(), 2);
  assert.deepEqual(responses.offsets, [0, first.length, first.length]);
  assert.equal(await button(page, "もう一度読み込む").count(), 0);
  await page.close();
}

async function verifyList(width, large) {
  const { page, shot, responses } = await newReader(width, "titled", false, large);
  responses.end = true;
  if (large) {
    assert.equal(await page.locator("html").evaluate(el => getComputedStyle(el).fontSize), "32px");
    await shot("reader-large-" + width);
  }
  await openUniverse(page);
  await button(page, "関係図").waitFor();
  await button(page, width > 1000 ? "日付で探す" : "日付").click();
  await page.locator(".ug-list a[href='/2026-09-11']").waitFor();
  await page.getByRole("heading", { name: "2026年の金曜日" }).waitFor();
  await checkTargets(page);
  await shot("list-narrow-" + width + (large ? "-large" : ""));
  await button(page, "関係図").click();
  await shot("map-narrow-" + width + (large ? "-large" : ""));
  await checkTargets(page);
  await button(page, "リンク先").click();
  await checkTargets(page);
  await button(page, "一覧").click();
  await button(page, width > 1000 ? "日付で探す" : "日付").click();
  await button(page, "202609").click();
  const link = page.locator(".ug-list a[href='/2026-09-04']");
  await link.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => scrollY);
  await link.click();
  await page.waitForURL(origin + "/2026-09-04");
  await page.goBack();
  await link.waitFor();
  assert.equal(await button(page, "202609").getAttribute("aria-pressed"), "true");
  await page.waitForFunction(before => Math.abs(scrollY - before) <= 3, position);
  if (width < 1000) {
    await button(page, "リンク元").click();
    await page.getByText("この記事にリンクしている記事はありません。").waitFor();
  }
  await page.close();
}

try {
  for (const width of [1440, 390, 320]) {
    for (const variant of ["date", "titled", "long", "plain"]) {
      await verifyReading(width, variant);
    }
    await verifyReading(width, "titled", true);
    console.log("PASS: covers, titles, links and body at " + width);
  }
  for (const width of [768, 820, 1024]) await verifyReading(width, "titled", true);
  await verifyMap(1440);
  await verifyMap(1024);
  console.log("PASS: side-by-side map and preview, keyboard selection and Back");
  await verifyMap(390);
  console.log("PASS: fixed mobile nodes, partial/failed/loaded backlinks and history");
  await verifyMoreFromMap();
  await verifyMoreFromList();
  await verifyLinkControls(1440);
  await verifyLinkControls(390);
  console.log("PASS: stable link map, card hover, focus ring, literal tags and list continuation");
  await verifyList(320, false);
  await verifyList(390, true);
  await verifyList(320, true);
  await verifyList(1440, true);
  assert.deepEqual(errors, []);
  console.log("PASS: narrow and 200% text lists, date filters and scroll restoration");
} catch (error) {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      await page.screenshot({ path: resolve(evidence, "failure.png") }).catch(() => {});
      console.error("Failed at", page.url(), errors, await page.evaluate(() => ({
        scrollY, height: innerHeight, universe: history.state?.universe,
        header: document.querySelector(".site-header")?.getBoundingClientRect().toJSON(),
        map: document.querySelector("#universe")?.getBoundingClientRect().toJSON(),
      })));
    }
  }
  throw error;
} finally {
  await browser.close();
}
