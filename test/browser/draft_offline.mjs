// Run `mise run build` first: this test drives the production build in dist/site.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { chromium } from "playwright-core";

const token = crypto.randomUUID();
const backend = spawn("mise", ["exec", "--", "ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"], {
  env: { ...process.env, DRAFT_TEST_TOKEN: token, ARTICLE_PIECES_ENABLED: "true" }, stdio: ["ignore", "pipe", "pipe"],
});
let backendLog = "";
backend.stdout.on("data", (data) => { backendLog += data; });
backend.stderr.on("data", (data) => { backendLog += data; });
const root = resolve("dist/site");
const origin = "http://127.0.0.1:15183";
let browser;
let server;
let slowAuthentication = false;
let slowDraftReads = false;
let authenticationServed = () => {};
let rejectedWrites = 0;
const csrfToken = crypto.randomUUID();
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if (await (await fetch("http://127.0.0.1:18082/api/draft-test-health")).text() === token) break;
    } catch {}
    await setTimeout(100);
    if (attempt === 99) throw new Error(`Fixture server did not start: ${backendLog}`);
  }
  server = createServer(async (req, res) => {
    if (req.url === "/api/auth/session") {
      if (slowAuthentication) await setTimeout(1500);
      res.writeHead(200, { "Content-Type": "application/json" });
      // Production reports piece_authoring, so an offline start changes it on reconnect.
      res.end(JSON.stringify({ authenticated: true, authentication_required: true, can_edit: true, draft_authoring: true, piece_authoring: true, login: "fixture", csrf_token: csrfToken }));
      authenticationServed();
      return;
    }
    if (req.url.startsWith("/api/authoring/drafts/") && req.method !== "GET" && req.headers["x-csrf-token"] !== csrfToken) {
      rejectedWrites++;
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "CSRF token required" }));
      return;
    }
    if (slowDraftReads && req.url.startsWith("/api/authoring/drafts/") && req.method === "GET") await setTimeout(3000);
    const upstream = request(`http://127.0.0.1:18082${req.url}`, {
      method: req.method, headers: { ...req.headers, host: "127.0.0.1:18082" },
    }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  await new Promise((resolve) => server.listen(15183, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "chrome", headless: true });
  // The browser keeps serving the editor shell from its cache while the API is unreachable.
  const shellContext = async () => {
    const context = await browser.newContext();
    await context.route((url) => url.origin === origin && !url.pathname.startsWith("/api/"), async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const path = pathname === "/draft-editor" ? "/index.html" : pathname;
      const file = resolve(root, `.${path}`);
      if (!file.startsWith(`${root}/`)) return route.fulfill({ status: 404 });
      try {
        const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
        return route.fulfill({ status: 200, contentType: type, body: await readFile(file) });
      } catch {
        return route.fulfill({ status: 404 });
      }
    });
    return context;
  };
  const context = await shellContext();
  const ready = (target) => target.waitForFunction(() => {
    const field = document.querySelector(".draft-editor__source textarea");
    return field && !field.disabled;
  });
  const saved = (target, text) => target.getByRole("status").filter({ hasText: text }).waitFor({ timeout: 20000 });
  const page = await context.newPage();
  await page.goto(`${origin}/draft-editor?title=2026-10-11`);
  const body = page.getByRole("textbox", { name: "1番目のかけら", exact: true });
  // Moving past the empty tags field is not an edit. Typing in the body accepts the suggested date.
  await page.getByRole("textbox", { name: "タグ", exact: true }).focus();
  await body.focus();
  assert.equal(new URL(page.url()).searchParams.has("id"), false);
  await body.fill("オンラインで保存した本文");
  await saved(page, "サーバーに保存済み");
  assert.ok(new URL(page.url()).searchParams.get("id"));
  await context.setOffline(true);
  await body.fill("通信断の間に書いた本文");
  await saved(page, "端末に保存済み");
  await page.reload();
  await ready(page);
  assert.equal(await body.inputValue(), "通信断の間に書いた本文");
  await body.fill("オフライン再開後の追記も保持");
  await saved(page, "端末に保存済み");

  // The author keeps typing while the connection comes back.
  slowAuthentication = true;
  slowDraftReads = true;
  const authenticated = new Promise((done) => { authenticationServed = done; });
  await context.setOffline(false);
  await authenticated;
  await setTimeout(300);
  await body.press("End");
  await page.keyboard.type("、再接続中の追記");
  await saved(page, "サーバーに保存済み");
  assert.equal(await body.inputValue(), "オフライン再開後の追記も保持、再接続中の追記", "text typed while reconnecting must stay in the editor");
  assert.equal(await page.locator('.draft-editor__status [role="alert"]').textContent(), "");
  slowDraftReads = false;

  const savedUrl = page.url();
  await context.setOffline(true);
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(savedUrl);
  await ready(reopened);
  const reopenedBody = reopened.getByRole("textbox", { name: "1番目のかけら", exact: true });
  assert.equal(await reopenedBody.inputValue(), "オフライン再開後の追記も保持、再接続中の追記");
  await reopenedBody.fill("閉じたタブを開き直して書いた本文");
  await saved(reopened, "端末に保存済み");
  // A save attempted offline must not stop the save that follows reconnecting.
  await setTimeout(1500);
  await context.setOffline(false);
  await saved(reopened, "サーバーに保存済み");

  const remote = await (await shellContext()).newPage();
  await remote.goto(savedUrl);
  await remote.getByRole("textbox", { name: "1番目のかけら", exact: true }).waitFor();
  await ready(remote);
  assert.equal(await remote.getByRole("textbox", { name: "タイトル", exact: true }).inputValue(), "2026-10-11");
  assert.equal(await remote.getByRole("textbox", { name: "1番目のかけら", exact: true }).inputValue(), "閉じたタブを開き直して書いた本文");
  assert.equal(rejectedWrites, 0, "reconnect must wait for the fresh CSRF token");
  console.log("PASS: offline reload, closed-tab reopen, typing during reconnect, reconnect after an offline save attempt");
} finally {
  await browser?.close();
  await new Promise((resolve) => server ? server.close(resolve) : resolve());
  backend.kill("SIGTERM");
}
