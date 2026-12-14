/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { insertAfterArticleBody } from "./articleBodyEnd";
import { mountMentionedByDays } from "./mentionedByDays";

test("diaries skip incoming mentions while ordinary articles still display them", async () => {
  const dom = new JSDOM(
    "<article><div class='editor-canvas'></div><div data-public-universe></div></article>",
  );
  const originalDocument = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const article = document.querySelector<HTMLElement>("article");
    const universe = document.querySelector<HTMLElement>(
      "[data-public-universe]",
    );
    assert.ok(article && universe);
    const requests: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      requests.push(String(input));
      return new Response(
        JSON.stringify({
          days: [
            {
              day: "2026-10-03",
              pieces: [
                {
                  id: "mention",
                  href: "/2026-10-03#piece-mention",
                  html: "<p>言及した本文</p>",
                },
              ],
            },
          ],
          cursor: null,
        }),
      );
    };
    universe.dataset.publicUniverse = JSON.stringify({
      route: "2026-10-02",
      wiki: ["日記"],
    });
    mountMentionedByDays(article, () => {}, fetcher);
    assert.deepEqual(requests, []);
    assert.equal(article.querySelector(".mentioned-by-days"), null);

    for (const metadata of [
      { route: "猫", wiki: [] },
      { route: "2026-10-02", wiki: [] },
    ]) {
      universe.dataset.publicUniverse = JSON.stringify(metadata);
      mountMentionedByDays(article, () => {}, fetcher);
      await new Promise((resolve) => setImmediate(resolve));
      const section: HTMLElement | null =
        article.querySelector(".mentioned-by-days");
      assert.ok(section);
      assert.equal(section.hidden, false);
      assert.equal(
        section.querySelector("blockquote")?.textContent,
        "言及した本文",
      );
      section.remove();
    }
    assert.equal(requests.length, 2);
  } finally {
    globalThis.document = originalDocument;
    dom.window.close();
  }
});

test("an empty body keeps quotations above the feedback link and diary navigation", () => {
  const dom = new JSDOM(
    "<article><div class='editor-canvas' hidden></div><p class='article-feedback'></p><div data-public-universe></div></article>",
  );
  const originalDocument = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const article = document.querySelector<HTMLElement>("article");
    const universe = document.querySelector<HTMLElement>(
      "[data-public-universe]",
    );
    assert.ok(article && universe);
    universe.dataset.publicUniverse = JSON.stringify({
      route: "2026-10-02",
      wiki: [],
    });
    mountMentionedByDays(
      article,
      () => {},
      async () => new Response("{}"),
    );
    const navigation = document.createElement("nav");
    insertAfterArticleBody(article, navigation);
    assert.deepEqual(
      Array.from(article.children, (child) => child.className || child.tagName),
      ["editor-canvas", "mentioned-by-days", "article-feedback", "NAV", "DIV"],
    );
  } finally {
    globalThis.document = originalDocument;
    dom.window.close();
  }
});

test("the more button says it is loading and recovers from a failed page", async () => {
  const dom = new JSDOM(
    "<article><div class='editor-canvas'></div><div data-public-universe></div></article>",
  );
  const originalDocument = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const article = document.querySelector<HTMLElement>("article");
    const universe = document.querySelector<HTMLElement>(
      "[data-public-universe]",
    );
    assert.ok(article && universe);
    universe.dataset.publicUniverse = JSON.stringify({ route: "猫", wiki: [] });
    const day = (cursor: string | null) =>
      new Response(
        JSON.stringify({
          days: [
            {
              day: "2026-10-03",
              pieces: [{ id: "a", href: "/2026-10-03#a", html: "<p>本文</p>" }],
            },
          ],
          cursor,
        }),
      );
    let release: ((response: Response) => void) | undefined;
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) return day("next");
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    };
    mountMentionedByDays(article, () => {}, fetcher);
    await new Promise((resolve) => setImmediate(resolve));
    const more = article.querySelector<HTMLButtonElement>(
      ".mentioned-by-days > button",
    );
    const status = article.querySelector(".mentioned-by-days [role=status]");
    assert.ok(more && status);
    assert.equal(more.hidden, false);
    more.click();
    assert.equal(more.disabled, true);
    assert.equal(status.textContent, "読み込み中…");
    release?.(new Response("failure", { status: 500 }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(status.textContent, "言及を読み込めませんでした。");
    assert.equal(more.textContent, "再試行");
  } finally {
    globalThis.document = originalDocument;
    dom.window.close();
  }
});
