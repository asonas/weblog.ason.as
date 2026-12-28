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
  child.stdout.resume();
  child.stderr.resume();
  children.push(child);
}
async function until(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await setTimeout(100); }
  assert.fail("Timed out waiting for the editor");
}
let browser;
try {
  start(["ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"], { DRAFT_TEST_TOKEN: token, ARTICLE_PIECES_ENABLED: "true" });
  start(["npm", "run", "dev", "--", "--port", "15182"], { AUTHORING_API_ORIGIN: "http://127.0.0.1:18082" });
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try { ready = await (await fetch("http://127.0.0.1:15182/api/draft-test-health")).text() === token; } catch {}
    if (ready) break;
    await setTimeout(100);
  }
  assert.ok(ready, "Isolated test server is ready");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:15182/draft-editor");
  const status = page.locator(".draft-editor__sync-status");
  const alert = page.locator(".draft-editor__status > [role=alert]");
  const recover = page.getByRole("button", { name: "内容を新しい下書きへ復旧" });
  await page.getByRole("textbox", { name: "タイトル", exact: true }).fill("2026-12-01");
  await page.getByRole("textbox", { name: "1番目のかけら", exact: true }).fill("piece one text");
  await page.getByRole("button", { name: "かけらを追加" }).click();
  await page.getByRole("textbox", { name: "2番目のかけら", exact: true }).fill("piece two text");
  await page.getByRole("textbox", { name: "タグ", exact: true }).fill("旅行, 写真");
  await page.getByRole("textbox", { name: "2番目のかけら", exact: true }).focus();
  await until(async () => (await status.textContent()).includes("サーバーに保存済み"));

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole("button", { name: "タイトルをつける" }).click();
  await page.getByLabel("日記のタイトル（任意）").fill("旅の記録");
  await until(async () => (await status.textContent()).includes("サーバーに保存済み"));

  // A dropped connection heals by itself, so it is no reason to copy the draft.
  await page.route("**/api/authoring/drafts/**", (route) => route.abort("internetdisconnected"));
  await page.getByRole("textbox", { name: "2番目のかけら", exact: true }).fill("piece two text, written offline");
  await until(async () => (await alert.textContent()).includes("通信できません"));
  assert.equal(await recover.count(), 0);
  await page.unroute("**/api/authoring/drafts/**");

  // The server refuses the save for good.
  await page.route("**/uploads/*/commit", (route) => route.fulfill({
    status: 409, contentType: "application/json", body: JSON.stringify({ error: "Update ID already contains different content" }),
  }));
  await page.getByRole("button", { name: "サーバー保存を再試行" }).click();
  await recover.waitFor();
  const sourceUrl = page.url();
  await recover.click();
  await page.waitForURL((url) => url.href !== sourceUrl);
  await page.unroute("**/uploads/*/commit");
  await until(async () => await page.getByRole("textbox", { name: "2番目のかけら", exact: true }).count() === 1);
  assert.equal(await page.locator(".draft-diary-title time").textContent(), "2026-12-01");
  assert.equal(await page.getByLabel("日記のタイトル（任意）").inputValue(), "旅の記録");
  assert.equal(await page.getByRole("textbox", { name: "1番目のかけら", exact: true }).inputValue(), "piece one text");
  assert.equal(await page.getByRole("textbox", { name: "2番目のかけら", exact: true }).inputValue(), "piece two text, written offline");
  assert.equal(await page.getByRole("textbox", { name: "タグ", exact: true }).inputValue(), "旅行, 写真");
  await until(async () => (await status.textContent()).includes("サーバーに保存済み"));
  const recoveredUrl = page.url();
  assert.ok(!new URL(recoveredUrl).searchParams.has("recovery"));

  const check = await browser.newPage();
  await check.goto(recoveredUrl);
  await until(async () => await check.getByRole("textbox", { name: "2番目のかけら", exact: true }).count() === 1);
  assert.equal(await check.getByRole("textbox", { name: "1番目のかけら", exact: true }).inputValue(), "piece one text");
  assert.equal(await check.getByRole("textbox", { name: "2番目のかけら", exact: true }).inputValue(), "piece two text, written offline");
  assert.equal(await check.getByLabel("日記のタイトル（任意）").inputValue(), "旅の記録");
  await check.setViewportSize({ width: 740, height: 900 });
  assert.equal(await check.getByRole("textbox", { name: "タグ", exact: true }).inputValue(), "旅行, 写真");
  await check.goto(sourceUrl);
  await until(async () => await check.getByRole("textbox", { name: "2番目のかけら", exact: true }).count() === 1);
  assert.equal(await check.getByRole("textbox", { name: "2番目のかけら", exact: true }).inputValue(), "piece two text", "the source keeps what the server last accepted");
  await check.close();

  // Recovering a published article makes a separate article, so the author confirms first.
  const published = await browser.newPage();
  await published.goto(`${sourceUrl}&state=public`);
  await published.route("**/uploads/*/commit", (route) => route.fulfill({
    status: 409, contentType: "application/json", body: JSON.stringify({ error: "Update ID already contains different content" }),
  }));
  await published.getByRole("textbox", { name: "1番目のかけら", exact: true }).fill("published piece edit");
  const publishedRecover = published.getByRole("button", { name: "内容を新しい下書きへ復旧" });
  await publishedRecover.waitFor();
  let confirmation = "";
  published.once("dialog", (dialog) => { confirmation = dialog.message(); void dialog.dismiss(); });
  await publishedRecover.click();
  await until(() => confirmation !== "");
  assert.ok(confirmation.includes("公開済み"), confirmation);
  assert.equal(new URL(published.url()).searchParams.get("state"), "public");
  await published.close();
  await page.close();
  for (const concurrentAddition of [false, true]) {
    const deviceA = await browser.newContext();
    const deviceB = await browser.newContext();
    const editorA = await deviceA.newPage();
    const piece = (editor, number) => editor.getByRole("textbox", { name: `${number}番目のかけら`, exact: true });
    const saved = (editor) => until(async () => (await editor.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
    const recovery = editorA.getByRole("button", { name: "新しいかけらとして残す", exact: true });
    const notice = editorA.getByText("別の画面で削除されたかけらに、未送信の文章があります。", { exact: true });
    await editorA.goto("http://127.0.0.1:15182/draft-editor");
    await editorA.getByRole("textbox", { name: "タイトル", exact: true }).fill(concurrentAddition ? "Concurrent additions recovery" : "Deleted piece recovery");
    await piece(editorA, 1).fill("shared first piece");
    await editorA.getByRole("button", { name: "かけらを追加", exact: true }).click();
    await piece(editorA, 2).fill("shared second piece");
    await saved(editorA);
    const articleUrl = editorA.url();
    await deviceA.setOffline(true);
    if (concurrentAddition) await editorA.getByRole("button", { name: "かけらを追加", exact: true }).click();
    const localText = concurrentAddition ? "piece added by device A" : "shared second piece with device A's offline addition";
    await piece(editorA, concurrentAddition ? 3 : 2).fill(localText);
    const editorB = await deviceB.newPage();
    await editorB.goto(articleUrl);
    await until(async () => await piece(editorB, 2).inputValue() === "shared second piece");
    if (concurrentAddition) {
      await editorB.getByRole("button", { name: "かけらを追加", exact: true }).click();
      await piece(editorB, 3).fill("piece added by device B");
    } else {
      editorB.once("dialog", (dialog) => void dialog.accept());
      await piece(editorB, 2).focus();
      await editorB.getByRole("button", { name: "かけらを削除", exact: true }).click();
    }
    await saved(editorB);
    await deviceA.setOffline(false);
    if (concurrentAddition) await editorA.getByRole("button", { name: "別の編集を使う", exact: true }).click();
    await notice.waitFor();
    await recovery.click();
    await saved(editorA);
    assert.equal(await notice.count(), 0);
    assert.equal(await recovery.count(), 0);
    await deviceB.close();
    const reopened = await browser.newContext();
    const reopenedEditor = await reopened.newPage();
    await reopenedEditor.goto(articleUrl);
    await until(async () => (await reopenedEditor.getByRole("textbox", { name: /番目のかけら$/ }).evaluateAll((elements) => elements.map((element) => element.value))).includes(localText));
    if (concurrentAddition) {
      await until(async () => (await reopenedEditor.getByRole("textbox", { name: /番目のかけら$/ }).evaluateAll((elements) => elements.map((element) => element.value))).includes("piece added by device B"));
    }
    await reopened.close();
    await deviceA.close();
  }
  const device = await browser.newContext();
  const editor = await device.newPage();
  const first = editor.getByRole("textbox", { name: "1番目のかけら", exact: true });
  const second = editor.getByRole("textbox", { name: "2番目のかけら", exact: true });
  const saved = () => until(async () => (await editor.locator(".draft-editor__sync-status").textContent()).includes("サーバーに保存済み"));
  await editor.goto("http://127.0.0.1:15182/draft-editor");
  await editor.getByRole("textbox", { name: "タイトル", exact: true }).fill("Offline local deletion");
  await first.fill("first piece");
  await editor.getByRole("button", { name: "かけらを追加", exact: true }).click();
  await second.fill("second piece");
  await saved();
  const articleUrl = editor.url();
  await device.setOffline(true);
  await second.fill("second piece edited offline");
  await second.focus();
  editor.once("dialog", (dialog) => void dialog.accept());
  await editor.getByRole("button", { name: "かけらを削除", exact: true }).click();
  await first.fill("first piece edited after deletion");
  await device.setOffline(false);
  await saved();
  assert.equal(await editor.getByText("別の画面で削除されたかけらに、未送信の文章があります。", { exact: true }).count(), 0);
  const reopened = await browser.newContext();
  const reopenedEditor = await reopened.newPage();
  await reopenedEditor.goto(articleUrl);
  await until(async () => await reopenedEditor.getByRole("textbox", { name: "1番目のかけら", exact: true }).inputValue() === "first piece edited after deletion");
  assert.equal(await reopenedEditor.getByRole("textbox", { name: /番目のかけら$/ }).count(), 1);
  await reopened.close();
  await device.close();
  console.log("PASS: recovery copies every piece and the tags, not offered for a dropped connection, confirmed for a published article, two-device deleted-piece and concurrent-addition recovery saves and survives reopening, single-device offline deletion preserves subsequent edits");
} finally {
  await browser?.close();
  for (const child of children) child.kill("SIGTERM");
}
