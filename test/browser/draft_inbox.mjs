import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
async function until(check, message) {
  for (let index = 0; index < 100; index++) {
    if (await check()) return;
    await setTimeout(100);
  }
  assert.fail(message);
}
async function ready(url, log) {
  await until(async () => {
    try { return await (await fetch(url)).text() === token; }
    catch { return false; }
  }, `Server did not start: ${log()}`);
}

let browser;
try {
  const apiLog = start(["ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"], { DRAFT_TEST_TOKEN: token });
  const viteLog = start(["npm", "run", "dev", "--", "--port", "15182", "--strictPort"], { AUTHORING_API_ORIGIN: "http://127.0.0.1:18082" });
  await ready("http://127.0.0.1:18082/api/draft-test-health", apiLog);
  await ready("http://127.0.0.1:15182/api/draft-test-health", viteLog);
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  const now = new Date("2026-10-19T12:00:00Z");
  await page.clock.setFixedTime(now);
  let items = [];
  await page.route("**/api/inbox", (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ items }),
  }));
  await page.route("**/api/page-names", (route) => route.fulfill({
    contentType: "application/json", body: '{"names":[]}',
  }));
  const removedInboxRequests = [];
  page.on("request", request => {
    if (/\/api\/inbox\/memos(?:[/?]|$)/.test(request.url())) removedInboxRequests.push(request.url());
  });
  await page.route("**/api/inbox/sources/bluesky/status", route => route.fulfill({ json: { status: "reauthorization_required", did: "did:plc:test" } }));
  let connects = 0;
  await page.route("**/api/inbox/sources/bluesky/connect", route => {
    connects++;
    return route.fulfill({ json: { authorization_url: "https://bsky.example/oauth/authorize?state=test" } });
  });
  await page.route("https://bsky.example/**", route => route.fulfill({ contentType: "text/html", body: "<title>Bluesky</title>" }));
  await page.goto("http://127.0.0.1:15182/draft-editor");
  const inbox = page.getByRole("region", { name: "素材", exact: true });
  await page.getByRole("textbox", { name: "本文", exact: true }).waitFor();
  const video = inbox.getByRole("region", { name: "動画", exact: true });
  for (const label of ["写真", "動画", "Raindrop", "Bsky（自分の投稿）"]) {
    const column = inbox.getByRole("region", { name: label, exact: true });
    await column.getByText("まだ素材がありません").waitFor();
    await column.getByRole("button", { name: `${label}を再読み込み`, exact: true }).waitFor();
  }
  assert.equal(await inbox.getByRole("region", { name: "メモ", exact: true }).count(), 0);
  assert.equal(await inbox.locator(".draft-inbox__column").count(), 4);
  assert.equal(await video.getByRole("button", { name: "動画を開く" }).count(), 0, "An empty video column is not collapsed");
  const bluesky = inbox.getByRole("region", { name: "Bsky（自分の投稿）", exact: true });
  await bluesky.getByRole("button", { name: /再接続する/ }).click();
  await page.waitForURL("https://bsky.example/**");
  assert.equal(connects, 1);
  await page.goto("http://127.0.0.1:15182/draft-editor");
  await page.getByRole("textbox", { name: "本文", exact: true }).waitFor();
  await video.getByText("まだ素材がありません").waitFor();
  items = [{ id: "video-1", source: "video", kind: "video", ingested_at: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(), payload: { avc: "/assets/uploads/inbox-video.mp4" } }];
  await page.evaluate(() => window.dispatchEvent(new Event("draft-video-uploaded")));
  await video.waitFor();
  assert.equal(await video.getByRole("button", { name: "動画を本文へ追加", exact: true }).count(), 1);
  await page.clock.setFixedTime(new Date(now.getTime() + 1));
  await video.getByRole("button", { name: "動画を再読み込み", exact: true }).click();
  const expand = video.getByRole("button", { name: "動画を開く", exact: true });
  await expand.waitFor();
  assert.ok((await video.boundingBox()).width <= 44);
  assert.equal(await video.getByRole("button", { name: "動画を本文へ追加", exact: true }).count(), 0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok((await video.boundingBox()).width <= 44);
    await page.screenshot({ path: `/private/tmp/draft-inbox-collapsed-${width}.png` });
  }
  await expand.focus();
  await expand.press("Enter");
  await video.getByRole("button", { name: "動画を本文へ追加", exact: true }).waitFor();
  const collapse = video.getByRole("button", { name: "動画を折りたたむ", exact: true });
  await collapse.press("Space");
  await expand.waitFor();
  items.push({ ...items[0], id: "video-2", ingested_at: now.toISOString() });
  await page.evaluate(() => window.dispatchEvent(new Event("draft-video-uploaded")));
  await collapse.waitFor();
  assert.equal(await video.getByRole("button", { name: "動画を本文へ追加", exact: true }).count(), 2);
  items = [];
  await video.getByRole("button", { name: "動画を再読み込み", exact: true }).click();
  await video.getByText("まだ素材がありません").waitFor();
  assert.equal(await video.getByRole("button", { name: "動画を本文へ追加" }).count(), 0);

  items = [
    { id: "photo-1", source: "photo", kind: "photo", ingested_at: now.toISOString(), payload: { preview_url: "/assets/uploads/a.jpg" }, used_in_pages: [{ id: "page-1", route: "使った記事" }] },
    { id: "photo-2", source: "photo", kind: "photo", ingested_at: new Date(now.getTime() - 3_600_000).toISOString(), payload: { preview_url: "/assets/uploads/b.jpg" }, used_in_pages: [] },
    { id: "raindrop-1", source: "raindrop", kind: "bookmark", ingested_at: now.toISOString(), payload: { title: "ブックマークの題", url: "https://example.net/" }, used_in_pages: [] },
  ];
  await page.evaluate(() => window.dispatchEvent(new Event("draft-video-uploaded")));
  const photos = inbox.getByRole("region", { name: "写真", exact: true });
  const photoButtons = photos.getByRole("button", { name: /^写真を本文へ追加（/ });
  await photoButtons.nth(1).waitFor();
  const photoNames = await photoButtons.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label")));
  assert.equal(new Set(photoNames).size, 2, "Each photo button has its own name");
  await photos.getByText("使用済み：使った記事").waitFor();
  assert.equal(await photos.getByText("使用済み").count(), 1, "Only the photo already used in an article is marked");
  await inbox.getByRole("region", { name: "Raindrop", exact: true }).getByRole("button", { name: "Raindropを本文へ追加（ブックマークの題）", exact: true }).waitFor();
  assert.deepEqual(removedInboxRequests, [], "The editor never requests the removed inbox API");
  console.log("PASS: empty columns keep their headers and say so; videos expand through seven days, collapse after seven days, reopen by keyboard, and expand when a recent video arrives");
} finally {
  await browser?.close();
  for (const child of children) child.kill("SIGTERM");
}
