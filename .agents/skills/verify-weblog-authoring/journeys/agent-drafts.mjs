// トークンの発行から失効までと、エージェントの更新が編集画面と合流する事を、実際の画面とMCPで確かめる。
import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";

async function until(check, message, tries = 300) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await setTimeout(100); }
  assert.fail(`Timed out: ${message}`);
}

export default async ({ page, context, webBase, shot, step }) => {
  const requests = [];
  page.on("request", request => requests.push(request.url()));
  let token;
  let rpcId = 0;
  const call = async (name, args, value = token) => {
    const response = await fetch(`${webBase}/api/authoring/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${value}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    });
    if (response.status !== 200) return { status: response.status };
    const { result } = await response.json();
    return { status: 200, isError: result.isError, ...JSON.parse(result.content[0].text) };
  };
  const fields = target => target.getByRole("textbox", { name: /^\d+番目のかけら$/ });
  const bodies = target => fields(target).evaluateAll(items => items.map(item => item.value));
  const saved = target => until(async () => (await target.locator(".draft-editor__sync-status").innerText()).includes("サーバーに保存済み"), "サーバーに保存済み");
  const editorStatus = () => page.locator(".draft-editor__status").innerText();

  step("ナビからエージェントの画面を開き、トークンを発行する");
  await page.goto(`${webBase}/authoring/articles`);
  const menu = page.getByRole("navigation", { name: "執筆メニュー" });
  await menu.getByRole("link", { name: "エージェントを管理" }).click();
  await page.getByRole("heading", { name: "エージェント", level: 1 }).waitFor();
  await shot("agents-empty");
  await page.getByLabel(/名前/).fill("検証エージェント");
  await page.getByRole("button", { name: "トークンを発行" }).click();
  await until(async () => /wla_[A-Za-z0-9_-]{43}/.test(await page.locator(".draft-admin-ledger").innerText()), "トークンの表示");
  token = (await page.locator(".draft-admin-ledger").innerText()).match(/wla_[A-Za-z0-9_-]{43}/)[0];
  await shot("issued");
  const stored = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, url: location.href }));
  assert.ok(!stored.includes(token), "トークンが端末かURLに残っている");

  step("発行の表示を閉じると、値は画面から消える");
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  assert.ok(!(await page.locator("body").innerText()).includes(token));
  await page.reload();
  await page.getByRole("heading", { name: "検証エージェント" }).waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes(token));

  step("MCPで下書きを作り、記録から編集画面を開く");
  const title = `エージェントの記事 ${Date.now()}`;
  const danger = '<img src="https://elsewhere.example/x.png" onerror="window.__ran = true">';
  const created = await call("create_draft", { request_id: "create-1", title, body: `第一段落。\n\n第二段落。${danger}\n\n![外部](https://elsewhere.example/y.png)`, tags: ["検証"] });
  assert.equal(created.status, 200);
  assert.ok(!created.isError, JSON.stringify(created));
  await page.reload();
  await page.getByRole("link", { name: title }).first().click();
  await until(async () => (await bodies(page)).join("").includes("第二段落。"), "作成した本文");
  await shot("opened-from-log");

  step("作者が通信断の間に入力し、エージェントが同じ下書きを更新する");
  const id = created.id;
  let draft = await call("get_draft", { id });
  const pieceId = draft.pieces[0].piece_id;
  await context.setOffline(true);
  const marker = "作者の未送信文字";
  const field = fields(page).first();
  await field.fill((await field.inputValue()).replace("第一段落。", `第一段落${marker}。`));
  await field.focus();
  await setTimeout(1500);
  const updated = await call("update_draft", {
    request_id: "update-1", id, expected_version: draft.version,
    changes: [{ piece_id: pieceId, old_text: "第二段落。", new_text: "エージェントの変更。" }, { body: "エージェントの追加" }],
  });
  assert.ok(!updated.isError, JSON.stringify(updated));
  await context.setOffline(false);
  await until(async () => (await bodies(page)).join("\n").includes("エージェントの追加"), "合流");
  await saved(page);
  const merged = (await bodies(page)).join("\n");
  for (const text of [marker, "エージェントの変更。", "エージェントの追加"]) assert.ok(merged.includes(text), text);
  assert.ok(await field.evaluate(item => item === document.activeElement), "知らせで入力欄のフォーカスが外れた");
  await until(async () => (await editorStatus()).includes("検証エージェント"), "エージェントが更新した知らせ");
  step(`知らせ: ${(await editorStatus()).replace(/\s+/g, " ")}`);
  await shot("merged-with-notice");

  step("端末内データの無い別のブラウザでも、合流した本文になる");
  const other = await context.browser().newContext({ locale: "ja-JP" });
  try {
    const reopened = await other.newPage();
    await reopened.goto(page.url());
    await until(async () => (await bodies(reopened)).join("\n") === merged, "別のブラウザの本文");
  } finally { await other.close(); }

  step("知らせを閉じ、作者の更新では出ず、次のエージェントの更新でまた出る");
  await page.locator(".draft-editor__status").getByRole("button", { name: "閉じる" }).click();
  assert.ok(!(await editorStatus()).includes("検証エージェント"));
  await field.fill((await field.inputValue()).replace(marker, `${marker}その2`));
  await setTimeout(500);
  await saved(page);
  assert.ok(!(await editorStatus()).includes("更新しました"));

  step("読んだ後に作者が保存した版への更新は断られ、何も変わらない");
  const stale = await call("update_draft", { request_id: "stale", id, expected_version: updated.version, changes: [{ piece_id: pieceId, body: "上書き" }] });
  assert.equal(stale.error, "version_conflict");
  draft = await call("get_draft", { id });
  assert.ok(draft.pieces[0].body.includes(`${marker}その2`));
  const again = await call("update_draft", { request_id: "update-2", id, expected_version: draft.version, tags: ["検証", "追加タグ"] });
  assert.ok(!again.isError, JSON.stringify(again));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await until(async () => (await editorStatus()).includes("検証エージェント"), "2 度目の知らせ");

  step("両方がかけらを足した時は案内が出て、この端末を選ぶと作者のかけらが残る");
  draft = await call("get_draft", { id });
  await context.setOffline(true);
  await page.getByRole("button", { name: "かけらを追加", exact: true }).click();
  await fields(page).last().fill("作者の新しいかけら");
  await setTimeout(1500);
  const both = await call("update_draft", { request_id: "update-3", id, expected_version: draft.version, changes: [{ body: "エージェントの 2 つ目" }] });
  assert.ok(!both.isError, JSON.stringify(both));
  await context.setOffline(false);
  const choice = page.getByRole("button", { name: "この端末の並び順・タグを使う", exact: true });
  await choice.waitFor({ timeout: 30_000 });
  await shot("both-added");
  await choice.click();
  await until(async () => { const now = (await bodies(page)).join("\n"); return now.includes("作者の新しいかけら") && !now.includes("エージェントの 2 つ目"); }, "作者のかけらだけが残る");
  await saved(page);

  step("記録に変更前の本文が文字列のまま出る");
  await page.goto(`${webBase}/authoring/agents`);
  await page.getByRole("button", { name: /変更前を見る/ }).last().click();
  await until(async () => {
    const text = await page.locator(".draft-admin-ledger").innerText();
    const values = await page.locator(".draft-admin-ledger textarea").evaluateAll(items => items.map(item => item.value));
    return [text, ...values].join("\n").includes("第二段落。<img");
  }, "変更前の本文");
  assert.equal(await page.locator('.draft-admin-ledger img[src*="elsewhere"]').count(), 0);
  assert.equal(await page.evaluate(() => window.__ran), undefined);
  await shot("log-with-before");

  step("320px幅で横スクロールが出ない");
  await page.setViewportSize({ width: 320, height: 720 });
  await shot("narrow");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "横スクロールが出た");
  await page.setViewportSize({ width: 1440, height: 960 });

  step("失効すると、次の呼び出しから401になる");
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: /失効/ }).first().click();
  await until(async () => (await page.getByRole("heading", { name: "検証エージェント" }).count()) === 0, "一覧から消える");
  assert.equal((await call("list_drafts", {})).status, 401);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "トークンの一覧");
  await shot("revoked");

  const outside = requests.filter(url => url.includes("elsewhere.example"));
  step(`下書きに書かれた外部画像への要求: ${outside.length} 件`);
};
