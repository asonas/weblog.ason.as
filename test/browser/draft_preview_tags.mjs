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

let browser;
try {
  start(["ruby", "-rbundler/setup", "test/fixtures/drafts/server.rb"], {
    DRAFT_TEST_TOKEN: token, ARTICLE_PIECES_ENABLED: "true",
  });
  start(["npm", "run", "dev", "--", "--port", "15182", "--strictPort"], {
    AUTHORING_API_ORIGIN: "http://127.0.0.1:18082",
  });
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try { ready = await (await fetch("http://127.0.0.1:15182/api/draft-test-health")).text() === token; } catch {}
    if (ready) break;
    await setTimeout(100);
  }
  assert.ok(ready, "Isolated test server is ready");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1100 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/assets/preview-tags.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1600"><rect width="900" height="1600" fill="#777"/></svg>',
  }));
  await page.goto("http://127.0.0.1:15182/authoring/articles");
  await page.getByRole("link", { name: "今日の日記を書く", exact: true }).click();
  const body = page.getByRole("textbox", { name: "1番目のかけら", exact: true });
  const cases = [
    { markdown: "![](/assets/preview-tags.svg)", text: "" },
    { markdown: "![](/assets/preview-tags.svg)\nあ", text: "あ" },
    { markdown: "![](/assets/preview-tags.svg)\n\n写真の説明", text: "写真の説明" },
  ];
  for (const sample of cases) {
    for (const viewport of [{ width: 1920, height: 1100 }, { width: 1180, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await body.fill(sample.markdown);
      if (viewport.width === 390) {
        await page.getByRole("button", { name: "プレビュー", exact: true }).click();
      }
      const result = await page.evaluate(async (text) => {
        const measure = () => {
          const body = document.querySelector(".draft-preview .public-article-body");
          const image = body?.querySelector("img");
          const tags = [...(body?.querySelectorAll("p") || [])].find(p => p.querySelectorAll("a").length === 4);
          const imageRect = image?.getBoundingClientRect();
          const tagsRect = tags?.getBoundingClientRect();
          let textRect;
          let textParagraphBottom;
          if (body && text) {
            const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              const index = node.textContent.indexOf(text);
              if (index < 0) continue;
              const range = document.createRange();
              range.setStart(node, index);
              range.setEnd(node, index + text.length);
              textRect = range.getBoundingClientRect();
              textParagraphBottom = node.parentElement.closest("p")?.getBoundingClientRect().bottom;
              break;
            }
          }
          return {
            imageBottom: imageRect?.bottom, imageRight: imageRect?.right,
            tagsTop: tagsRect?.top, tagsAreLast: !!tags && body.lastElementChild === tags,
            textTop: textRect?.top, textLeft: textRect?.left, textParagraphBottom,
          };
        };
        const deadline = performance.now() + 5000;
        const decoded = new WeakSet();
        const decoding = new WeakSet();
        let previous;
        let geometry;
        let ready = false;
        do {
          const image = document.querySelector(".draft-preview .public-article-body img");
          if (image && !decoding.has(image)) {
            decoding.add(image);
            image.decode().then(() => decoded.add(image)).catch(() => {});
          }
          geometry = measure();
          ready = !!image && decoded.has(image) && geometry.tagsTop !== undefined &&
            (!text || geometry.textTop !== undefined);
          const serialized = JSON.stringify(geometry);
          if (ready && previous === serialized) break;
          previous = ready ? serialized : undefined;
          await new Promise(resolve => setTimeout(resolve, 50));
        } while (performance.now() < deadline);
        return { geometry, ready };
      }, sample.text);
      const { geometry } = result;
      const details = JSON.stringify({ width: viewport.width, markdown: sample.markdown, ...result });
      assert.ok(result.ready, `Expected text, tags and decoded image: ${details}`);
      assert.ok(geometry.tagsAreLast, `Tags must be last: ${details}`);
      assert.ok(geometry.tagsTop > geometry.imageBottom, `Tags must follow image: ${details}`);
      if (!sample.text) assert.ok(Math.abs(geometry.tagsTop - geometry.imageBottom - 32) < 1, `Image-to-tags gap must be 32px: ${details}`);
      if (sample.text === "写真の説明" && viewport.width !== 1920) {
        assert.ok(Math.abs(geometry.tagsTop - geometry.textParagraphBottom - 32) < 1, `Description-to-tags gap must be 32px: ${details}`);
      }
      if (sample.text && viewport.width === 1920) {
        assert.ok(geometry.textTop < geometry.imageBottom && geometry.textLeft > geometry.imageRight, `Text must sit beside image: ${details}`);
      }
      console.log(JSON.stringify({ viewport, markdown: sample.markdown, ...geometry }));
      if (viewport.width === 390) {
        await page.getByRole("button", { name: "閉じる", exact: true }).click();
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS: diary preview tags follow portrait images with published spacing across three widths");
} finally {
  await browser?.close();
  for (const child of children.reverse()) child.kill("SIGTERM");
}
