import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { chromium } from "playwright-core";

const children = [];
const token = crypto.randomUUID();

function start(args, env = {}) {
  const child = spawn("mise", ["exec", "--", ...args], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  children.push(child);
  return () => output;
}

async function ready(url, log) {
  for (let index = 0; index < 100; index++) {
    try {
      if ((await (await fetch(url)).text()) === token) return;
    } catch {}
    await setTimeout(100);
  }
  throw new Error(`Server did not start: ${log()}`);
}

async function until(check) {
  for (let index = 0; index < 100; index++) {
    if (await check()) return;
    await setTimeout(100);
  }
  assert.fail("Timed out waiting for dropped image Markdown");
}

let browser;
try {
  const apiLog = start(
    ["ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"],
    { DRAFT_TEST_TOKEN: token },
  );
  const viteLog = start(["npm", "run", "dev", "--", "--port", "15182"], {
    AUTHORING_API_ORIGIN: "http://127.0.0.1:18082",
  });
  await ready("http://127.0.0.1:18082/api/draft-test-health", apiLog);
  await ready("http://127.0.0.1:15182/api/draft-test-health", viteLog);

  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  await page.route("**/api/inbox", (route) =>
    route.fulfill({ contentType: "application/json", body: '{"items":[]}' }),
  );
  await page.route("**/api/page-names", (route) =>
    route.fulfill({ contentType: "application/json", body: '{"names":[]}' }),
  );
  await page.route("**/assets/uploads/drop-source.webp", (route) =>
    route.fulfill({
      path: "test/fixtures/article_comparison/assets/rubykaigi-follow-up.webp",
      contentType: "image/webp",
    }),
  );
  let uploads = 0;
  await page.route("**/api/uploads", (route) => {
    uploads++;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        upload_url: "http://127.0.0.1:15182/test-image-upload",
        fields: { key: "assets/uploads/2026/09/dropped-image.webp" },
        public_url: "/assets/uploads/2026/09/dropped-image.webp",
      }),
    });
  });
  await page.route("**/test-image-upload", (route) =>
    route.fulfill({ status: 204 }),
  );

  const id = crypto.randomUUID();
  const created = await page.request.put(
    `http://127.0.0.1:15182/api/authoring/drafts/${id}`,
    { data: { protocol: 1, generation: 1 } },
  );
  assert.equal(created.status(), 200);
  await page.goto(`http://127.0.0.1:15182/draft-editor?id=${id}`);
  const body = page.getByRole("textbox", { name: "本文", exact: true });
  await body.fill("画像の前\n\n画像の後");
  await body.evaluate(async (field) => {
    field.setSelectionRange(5, 5);
    const response = await fetch("/assets/uploads/drop-source.webp");
    const file = new File([await response.blob()], "drop-source.webp", {
      type: "image/webp",
    });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    field.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
  });

  await until(async () => {
    const error = await page.locator('.draft-editor__status [role="alert"]').textContent();
    assert.equal(error, "", error || "image preparation failed");
    return uploads === 1;
  });
  await until(async () =>
    (await body.inputValue()).includes("/assets/uploads/2026/09/dropped-image.webp"),
  );
  assert.equal(
    await body.inputValue(),
    "画像の前\n\n![](/assets/uploads/2026/09/dropped-image.webp)\n\n画像の後",
  );

  await body.evaluate(async (field) => {
    field.setSelectionRange(0, 0);
    const response = await fetch("/assets/uploads/drop-source.webp");
    const file = new File([await response.blob()], "pasted-source.webp", {
      type: "image/webp",
    });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    field.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }),
    );
  });

  await until(() => uploads === 2);
  await until(async () => (await body.inputValue()).startsWith("![]("));
  assert.equal(
    await body.inputValue(),
    "![](/assets/uploads/2026/09/dropped-image.webp)\n\n画像の前\n\n![](/assets/uploads/2026/09/dropped-image.webp)\n\n画像の後",
  );

  // Several images: the body stays editable, each finished image is inserted
  // where the files were dropped, and a failed one does not drop the others.
  const sequenceId = crypto.randomUUID();
  await page.request.put(`http://127.0.0.1:15182/api/authoring/drafts/${sequenceId}`, {
    data: { protocol: 1, generation: 1 },
  });
  await page.goto(`http://127.0.0.1:15182/draft-editor?id=${sequenceId}`);
  await body.fill("前\n\n後");
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let sequenceUploads = 0;
  await page.unroute("**/api/uploads");
  await page.route("**/api/uploads", (route) => {
    sequenceUploads++;
    if (sequenceUploads === 2)
      return route.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad Gateway</html>" });
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        upload_url: "http://127.0.0.1:15182/test-image-upload",
        fields: { key: "assets/uploads/2026/09/dropped-image.webp" },
        public_url: "/assets/uploads/2026/09/dropped-image.webp",
      }),
    });
  });
  let storageUploads = 0;
  await page.unroute("**/test-image-upload");
  await page.route("**/test-image-upload", async (route) => {
    if (++storageUploads === 1) await held;
    return route.fulfill({ status: 204 });
  });
  await body.evaluate(async (field) => {
    field.setSelectionRange(1, 1);
    const blob = await (await fetch("/assets/uploads/drop-source.webp")).blob();
    const transfer = new DataTransfer();
    for (const name of ["first.webp", "second.webp", "third.webp"])
      transfer.items.add(new File([blob], name, { type: "image/webp" }));
    field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await until(() => storageUploads === 1);
  assert.equal(await body.isEditable(), true);
  await body.evaluate((field) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.type("、続きを書く");
  release();
  const image = "![](/assets/uploads/2026/09/dropped-image.webp)";
  await until(async () => (await body.inputValue()) === `前\n\n${image}\n\n${image}\n\n後、続きを書く`);
  const alert = await page.locator(".draft-editor__status > [role=alert]").textContent();
  assert.match(alert, /second\.webp: 画像をアップロードできませんでした/);
  assert.doesNotMatch(alert, /JSON|Unexpected|Failed to fetch/);

  // Selected text is replaced only by an image that arrives; a failed upload keeps it.
  const selectionId = crypto.randomUUID();
  await page.request.put(`http://127.0.0.1:15182/api/authoring/drafts/${selectionId}`, {
    data: { protocol: 1, generation: 1 },
  });
  await page.goto(`http://127.0.0.1:15182/draft-editor?id=${selectionId}`);
  const selected = "残す言葉と置き換える言葉。続き";
  await body.fill(selected);
  let refuseUpload = true;
  await page.unroute("**/api/uploads");
  await page.route("**/api/uploads", (route) =>
    refuseUpload
      ? route.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad Gateway</html>" })
      : route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            upload_url: "http://127.0.0.1:15182/test-image-upload",
            fields: { key: "assets/uploads/2026/09/dropped-image.webp" },
            public_url: "/assets/uploads/2026/09/dropped-image.webp",
          }),
        }),
  );
  await page.unroute("**/test-image-upload");
  await page.route("**/test-image-upload", (route) => route.fulfill({ status: 204 }));
  const dropOnSelection = (name) =>
    body.evaluate(async (field, name) => {
      field.focus();
      field.setSelectionRange(5, 12);
      const blob = await (await fetch("/assets/uploads/drop-source.webp")).blob();
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], name, { type: "image/webp" }));
      field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }, name);
  await dropOnSelection("refused.webp");
  await until(async () =>
    /refused\.webp: 画像をアップロードできませんでした/.test(
      (await page.locator(".draft-editor__status > [role=alert]").textContent()) || "",
    ),
  );
  assert.equal(await body.inputValue(), selected);
  refuseUpload = false;
  let releaseStorage = () => {};
  let storageHeld = false;
  await page.unroute("**/test-image-upload");
  await page.route("**/test-image-upload", async (route) => {
    storageHeld = true;
    await new Promise((resolve) => {
      releaseStorage = resolve;
    });
    return route.fulfill({ status: 204 });
  });
  await dropOnSelection("accepted.webp");
  await until(() => storageHeld);
  // Text typed right beside the selection while the image uploads stays.
  await body.evaluate((field) => field.setSelectionRange(5, 5));
  await page.keyboard.type("前");
  await body.evaluate((field) => field.setSelectionRange(13, 13));
  await page.keyboard.type("後");
  releaseStorage();
  await until(async () => (await body.inputValue()).includes(image));
  assert.equal(await body.inputValue(), `残す言葉と前\n\n${image}\n\n後。続き`);

  // A selection edited while the image uploads is kept, and the image follows it.
  await body.fill(selected);
  storageHeld = false;
  await dropOnSelection("edited.webp");
  await until(() => storageHeld);
  await body.evaluate((field) => field.setSelectionRange(8, 8));
  await page.keyboard.type("直");
  releaseStorage();
  await until(async () => (await body.inputValue()).includes(image));
  assert.equal(await body.inputValue(), `残す言葉と置き換直える言葉\n\n${image}\n\n。続き`);

  console.log(
    "PASS: dropped and pasted images upload and insert Markdown at the textarea selection; several images stay editable, insert one by one and survive a failed one; selected text is replaced only by an image that arrives",
  );
} finally {
  await browser?.close();
  for (const child of children) child.kill("SIGTERM");
}
