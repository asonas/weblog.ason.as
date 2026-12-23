import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const heading = page => page.getByRole("textbox", { name: "日記のタイトル（任意）" });
const saved = page => page.getByRole("status").filter({ hasText: "サーバーに保存済み" }).waitFor({ timeout: 20000 });
const fieldState = field => field.evaluate(element => ({
  start: element.selectionStart, end: element.selectionEnd, scroll: element.scrollTop,
  parentScroll: element.parentElement.parentElement.scrollTop,
}));

export default async ({ page, context, webBase, evidence, shot, step }) => {
  step("admin-daily、editor-open。執筆メニューから今日の日記を開く");
  await page.goto(webBase + "/authoring/articles");
  await page.getByRole("link", { name: "今日の日記を書く", exact: true }).click();
  await button(page, "タイトルをつける").waitFor();
  const id = new URL(page.url()).searchParams.get("id");
  assert.ok(id);
  const read = async () => {
    const response = await page.request.get(webBase + "/api/authoring/drafts/" + id + "?protocol=1&generation=1&format=auto&cursor=0");
    assert.ok(response.ok());
    return response.json();
  };
  const first = await read();
  const day = first.metadata.title.value;
  const pieces = first.format === "pieces";
  const body = page.getByRole("textbox", { name: pieces ? "1番目のかけら" : "本文", exact: true });
  const preview = page.getByRole("complementary", { name: "作業版の表示" });
  const publish = button(page, "公開する");
  const tags = page.getByRole("textbox", { name: "タグ", exact: true });
  assert.equal(await preview.getByRole("heading", { level: 1 }).textContent(), day);
  assert.ok(await body.evaluate(field => field === document.activeElement));
  const original = await body.inputValue();
  if (pieces) {
    assert.equal(new Set(first.structure.tags).size, 4);
    assert.ok(first.structure.tags.includes("日記"));
    assert.equal(await tags.inputValue(), first.structure.tags.join(", "));
    await shot("daily-tags");
    await tags.click();
    await shot("edit-tags");
    await tags.fill(first.structure.tags.join(", ") + "、散歩");
    await body.focus();
    await saved(page);
    assert.deepEqual((await read()).structure.tags, [...first.structure.tags, "散歩"]);
  } else {
    assert.equal(await tags.count(), 0);
  }
  const imageUrl = "/assets/uploads/2026/12/diary.webp";
  const servePhoto = route => route.fulfill({
    path: "test/fixtures/article_comparison/assets/rubykaigi-follow-up.webp", contentType: "image/webp",
  });
  await context.route("**" + imageUrl, servePhoto);
  await page.route("**/api/uploads", route => route.fulfill({
    json: { upload_url: webBase + "/test-image-upload", fields: { key: imageUrl.slice(1) }, public_url: imageUrl },
  }));
  await page.route("**/test-image-upload", route => route.fulfill({ status: 204 }));
  step("editor-save。写真をドロップして、本文のMarkdownとプレビューの画像を見比べる");
  const opening = "朝から [[GTD]] について考えた。";
  const rest = "[以前読んだ記事](https://example.org/entry)\n\n" +
    Array.from({ length: 32 }, (_, index) => "散歩の記録 " + (index + 1)).join("\n\n") + "\n" + original;
  await body.fill(opening + "\n\n" + rest);
  await body.evaluate(async (field, [url, index]) => {
    field.setSelectionRange(index, index);
    const file = new File([await (await fetch(url)).blob()], "diary.webp", { type: "image/webp" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  }, [imageUrl, opening.length + 2]);
  const text = opening + "\n\n![](https://weblog.ason.as" + imageUrl + ")\n\n" + rest;
  await page.waitForFunction(([field, text]) => field.value === text, [await body.elementHandle(), text]);
  await saved(page);
  const baseline = await read();
  await preview.getByRole("link", { name: "GTD" }).waitFor();
  await page.waitForFunction(([pane, src]) => Array.from(pane.querySelectorAll("img"))
    .filter(img => img.naturalWidth > 0 && img.getAttribute("src") === src).length === 2,
  [await preview.elementHandle(), imageUrl]);
  assert.equal(await body.inputValue(), text);
  await body.evaluate(field => {
    field.setSelectionRange(0, 0);
    field.parentElement.parentElement.scrollTop = 0;
    field.scrollTop = 0;
  });
  await preview.evaluate(element => { element.scrollTop = 0; });
  await shot("date-only");

  step("選択範囲を残して追加。IMEの合成イベント中のEnterでは編集を続ける");
  await body.evaluate(field => {
    field.setSelectionRange(2, 9);
    field.parentElement.parentElement.scrollTop = 20;
    field.scrollTop = 20;
  });
  const selection = await fieldState(body);
  assert.ok(selection.scroll > 0 || selection.parentScroll > 0);
  await button(page, "タイトルをつける").click();
  const input = heading(page);
  assert.ok(await input.evaluate(field => field === document.activeElement));
  assert.equal(await preview.getByRole("heading", { level: 1 }).textContent(), day);
  const dateBox = await page.getByRole("group", { name: "日記のタイトル", exact: true }).getByText(day, { exact: true }).boundingBox();
  const inputBox = await input.boundingBox();
  assert.ok(inputBox.x > dateBox.x + dateBox.width);
  assert.ok(Math.abs(inputBox.y + inputBox.height / 2 - dateBox.y - dateBox.height / 2) < 2);
  assert.equal(await button(page, "完了").count(), 0);
  assert.equal(await button(page, "キャンセル").count(), 0);
  await shot("empty");
  const title = "散歩の途中で考えたこと #1?";
  await input.fill("題".repeat(1400));
  assert.ok(await publish.isDisabled());
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  await input.press("Enter");
  assert.ok(await input.isVisible());
  await input.dispatchEvent("compositionstart");
  await input.fill("さんぽ");
  await input.evaluate(field => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
  });
  await page.getByRole("status").filter({ hasText: "編集中" }).waitFor();
  assert.equal((await read()).metadata.diary_heading.value, "");
  await input.fill("散歩");
  await input.evaluate(field => {
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
  });
  await saved(page);
  assert.equal((await read()).metadata.diary_heading.value, "散歩");
  await input.fill("散歩の途中で考えたこと ");
  await input.pressSequentially("#1?");
  assert.equal(await input.inputValue(), title);
  await preview.getByRole("heading", { name: title, exact: true }).waitFor();
  await preview.getByText(day, { exact: true }).waitFor();

  step("editor-save。入力欄にフォーカスしたまま自動保存を待ち、本文、記事ID、日付、かけら、タグを確認");
  await saved(page);
  assert.ok(await input.evaluate(field => field === document.activeElement));
  assert.ok(await page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true }))));
  assert.ok(await publish.isEnabled());
  const after = await read();
  assert.equal(after.metadata.diary_heading.value, title);
  assert.deepEqual(after.structure, baseline.structure);
  for (const key of ["title", "page_type", "page_date", "cover_mode", "cover_image_url"])
    assert.deepEqual(after.metadata[key], baseline.metadata[key]);
  assert.equal(await body.inputValue(), text);
  await writeFile(resolve(evidence, "metadata.json"), JSON.stringify({ id, metadata: after.metadata, structure: after.structure }, null, 2));
  await shot("editing");
  await input.press("Enter");
  assert.deepEqual(await fieldState(body), selection);
  assert.ok(await body.evaluate(field => field === document.activeElement));
  await shot("titled");
  await input.fill("無効な\u2028表題");
  assert.ok(await publish.isDisabled());
  await input.press("Escape");
  assert.equal(await input.inputValue(), title);

  step("editor-reload、admin-list。再読込と記事一覧の編集リンクから同じ日記を開く");
  await page.reload();
  assert.equal(await input.inputValue(), title);
  if (pieces) assert.equal(await tags.inputValue(), baseline.structure.tags.join(", "));
  await preview.getByRole("heading", { name: title, exact: true }).waitFor();
  assert.equal(await body.inputValue(), text);
  await page.getByRole("link", { name: "記事の管理（記事一覧）", exact: true }).click();
  const row = page.getByRole("region", { name: "記事一覧", exact: true }).getByRole("link", { name: title, exact: true });
  await row.waitFor();
  await shot("listed");
  await row.click();
  await input.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("id"), id);

  step("editor-restore。別端末で表題を変更し、本文の保存と競合した場合の選択を確認");
  const other = await context.browser().newContext({ viewport: { width: 1440, height: 960 }, locale: "ja-JP" });
  try {
    await other.route("**" + imageUrl, servePhoto);
    const device = await other.newPage();
    await device.goto(page.url());
    assert.equal(await heading(device).inputValue(), title);
    await saved(page);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const started = page.waitForRequest("**/uploads/*/commit");
    await page.route("**/uploads/*/commit", async route => {
      await held;
      await route.continue();
    }, { times: 1 });
    const changedBody = "追記\n\n" + text;
    await body.fill(changedBody);
    await started;
    try {
      await input.fill("手元の表題");
      await heading(device).fill("別端末の表題");
      await saved(device);
    } finally {
      release();
    }
    const conflict = page.getByRole("group", { name: "日記のタイトルの競合" });
    await conflict.waitFor();
    assert.match(await conflict.textContent(), /別端末の表題/);
    assert.match(await conflict.textContent(), /手元の表題/);
    await shot("conflict");
    await page.reload();
    await conflict.waitFor();
    await button(conflict, "サーバーの値を使う").click();
    await saved(page);
    await preview.getByRole("heading", { name: "別端末の表題", exact: true }).waitFor();
    assert.equal(await body.inputValue(), changedBody);
    step("クリアボタンで表題だけを消し、日付と既存の本文とタグが残る");
    await input.focus();
    await input.press("Tab");
    assert.ok(await button(page, "日記のタイトルをクリア").evaluate(control => control === document.activeElement));
    await page.keyboard.press("Enter");
    await saved(page);
    await button(page, "タイトルをつける").waitFor();
    await preview.getByRole("heading", { name: day, exact: true }).waitFor();
    const cleared = await read();
    assert.equal(cleared.metadata.diary_heading.value, "");
    assert.equal(cleared.metadata.title.value, day);
    assert.deepEqual(cleared.structure, baseline.structure);
    if (pieces) assert.equal(await tags.inputValue(), baseline.structure.tags.join(", "));
    assert.equal(await body.inputValue(), changedBody);
    await device.reload();
    await button(device, "タイトルをつける").waitFor();
    await device.getByRole("heading", { name: day, exact: true }).waitFor();
  } finally {
    await other.close();
  }
  if (!pieces) return;

  step("2番目のかけらに貼り付けと素材からの写真挿入を行い、他のかけらが変わらないことを確認");
  const firstBody = await body.inputValue();
  const second = page.getByRole("textbox", { name: "2番目のかけら", exact: true });
  const inboxImage = "/assets/uploads/2026/12/inbox.webp";
  await context.route("**" + inboxImage, servePhoto);
  await page.route("**/api/inbox", route => route.fulfill({
    json: { items: [{ id: "park", source: "photo", kind: "photo", ingested_at: new Date().toISOString(),
      payload: { title: "公園の風景", preview_url: inboxImage }, used_in_pages: [] }] },
  }));
  await page.route("**/api/inbox/adopt", route => {
    assert.equal(route.request().postDataJSON().item_id, "park");
    return route.fulfill({ json: { public_url: inboxImage } });
  });
  await button(page, "写真を再読み込み").click();
  await button(page, "かけらを追加").click();
  await second.fill("帰り道の写真");
  await second.evaluate(async (field, url) => {
    field.setSelectionRange(0, 0);
    const transfer = new DataTransfer();
    transfer.items.add(new File([await (await fetch(url)).blob()], "paste.webp", { type: "image/webp" }));
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, imageUrl);
  const paste = "![](https://weblog.ason.as" + imageUrl + ")\n\n帰り道の写真";
  await page.waitForFunction(([field, text]) => field.value === text, [await second.elementHandle(), paste]);
  await second.evaluate(field => field.setSelectionRange(field.value.length, field.value.length));
  await button(page, "写真を本文へ追加（公園の風景）").click();
  const inserted = paste + "\n\n![](https://weblog.ason.as" + inboxImage + ")";
  await page.waitForFunction(([field, text]) => field.value === text, [await second.elementHandle(), inserted]);
  await page.waitForFunction(([pane, src]) => Array.from(pane.querySelectorAll("img"))
    .some(img => img.naturalWidth > 0 && img.getAttribute("src") === src), [await preview.elementHandle(), inboxImage]);
  await saved(page);
  assert.equal(await body.inputValue(), firstBody);

  step("かけらを移動してから表題だけを自動保存し、順序、ID、タグを確認。追加分を削除");
  const piece = index => page.getByRole("group", { name: index + "番目のかけら", exact: true });
  await button(piece(2), "かけらを移動").press("ArrowUp");
  await saved(page);
  const moved = (await read()).structure;
  assert.equal(moved.piece_ids[1], baseline.structure.piece_ids[0]);
  assert.equal(await body.inputValue(), inserted);
  assert.equal(await second.inputValue(), firstBody);
  await button(page, "タイトルをつける").click();
  await input.fill("二つのかけらを並べた日");
  await saved(page);
  assert.deepEqual((await read()).structure, moved);
  assert.equal(await body.inputValue(), inserted);
  assert.equal(await second.inputValue(), firstBody);
  await shot("piece-photos");
  page.once("dialog", dialog => dialog.accept());
  await button(piece(1), "かけらを削除").click();
  await second.waitFor({ state: "hidden" });
  await saved(page);
  const remaining = await read();
  assert.deepEqual(remaining.structure.piece_ids, baseline.structure.piece_ids);
  assert.deepEqual(remaining.structure.tags, baseline.structure.tags);
  assert.equal(remaining.metadata.diary_heading.value, "二つのかけらを並べた日");
  assert.equal(await body.inputValue(), firstBody);
};
