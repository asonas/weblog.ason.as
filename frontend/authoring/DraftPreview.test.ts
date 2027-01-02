import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_METADATA } from "./draftMetadata";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://weblog.ason.as/draft-editor",
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: dom.window.navigator,
});

const tags = ["土曜日", "202701", "0102", "日記"];
async function renderPreview(
  bodies: string[] | undefined,
  previewTags: string[],
  check: (container: HTMLElement, body: HTMLElement) => void,
) {
  const { DraftPreview } = await import("./DraftPreview");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(DraftPreview, {
          body: bodies?.join("\n\n") || "旧形式の本文",
          pieces: bodies?.map((body, index) => ({ id: String(index), body })),
          tags: previewTags,
          metadata: {
            ...DEFAULT_METADATA,
            title: "2027-01-02",
            page_type: "date",
            cover_mode: "none",
          },
          pageNames: [],
          sourceBlockIndex: 0,
        }),
      );
    });
    const body = container.querySelector<HTMLElement>(".public-article-body");
    assert.ok(body);
    await act(async () => {
      for (const image of body.querySelectorAll("img")) {
        Object.defineProperties(image, {
          naturalWidth: { value: 900 },
          naturalHeight: { value: 1600 },
        });
        image.dispatchEvent(new dom.window.Event("load"));
        assert.ok(image.closest(".article-image--portrait"));
      }
    });
    check(container, body);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

function assertTagsOutside(container: HTMLElement, body: HTMLElement) {
  const paragraph = [...body.querySelectorAll("p")].find(
    (p) => p.textContent === tags.join(" "),
  );
  assert.ok(paragraph);
  assert.ok(
    paragraph.parentElement === body,
    "tags must be a direct child of the body",
  );
  assert.ok(body.lastElementChild === paragraph);
  assert.equal(paragraph.closest(".article-image-text-group"), null);
  assert.ok(container.querySelector("article[data-tags]"));
}

test("image-only final piece keeps tags outside the image group", async () => {
  await renderPreview(["![写真](/assets/photo.webp)"], tags, assertTagsOutside);
});

test("image description stays grouped while tags follow the group", async () => {
  await renderPreview(
    ["![写真](/assets/photo.webp)\n\n写真の説明"],
    tags,
    (container, body) => {
      assertTagsOutside(container, body);
      const group = body.querySelector(".article-image-text-group");
      assert.ok(group?.querySelector("img"));
      assert.equal(group?.querySelector("p")?.textContent, "写真の説明");
    },
  );
});

test("a following piece stays outside the previous image group", async () => {
  await renderPreview(
    ["![写真](/assets/photo.webp)", "次のかけら"],
    tags,
    (container, body) => {
      assertTagsOutside(container, body);
      const paragraph = [...body.querySelectorAll("p")].find(
        (p) => p.textContent === "次のかけら",
      );
      assert.ok(paragraph);
      assert.ok(paragraph.parentElement === body);
      assert.equal(paragraph.closest(".article-image-text-group"), null);
    },
  );
});

test("empty tags do not mark the article", async () => {
  await renderPreview(["本文"], [], (container) => {
    assert.equal(
      container.querySelector("article")?.hasAttribute("data-tags"),
      false,
    );
  });
});

test("legacy bodies do not mark the article even with tags", async () => {
  await renderPreview(undefined, tags, (container) => {
    assert.equal(
      container.querySelector("article")?.hasAttribute("data-tags"),
      false,
    );
  });
});
