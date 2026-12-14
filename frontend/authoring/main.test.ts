/// <reference types="node" />

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { JSDOM } from "jsdom";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";

const dom = new JSDOM(
  `<!doctype html><html><body>
  <header class="site-header"><nav class="header-nav"><div class="header-actions"></div></nav></header>
</body></html>`,
  { url: "http://127.0.0.1:5173/" },
);

Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  HTMLAnchorElement: dom.window.HTMLAnchorElement,
  MouseEvent: dom.window.MouseEvent,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle,
  IS_REACT_ACT_ENVIRONMENT: true,
});
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: dom.window.navigator,
});

window.matchMedia = () => ({
  matches: false,
  media: "",
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => true,
});

class TestIntersectionObserver {
  disconnect() {}
  observe() {}
  takeRecords() {
    return [];
  }
  unobserve() {}
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds = [];
}

Object.assign(globalThis, { IntersectionObserver: TestIntersectionObserver });

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, { ResizeObserver: TestResizeObserver });

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return {
        format: "module",
        source: "export default {};",
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
const { App, CoverJournalHome, HeaderSearch, fetchBootstrap } = await import(
  "./main"
);
const { CardHome } = await import("./CardHome");
const { CoverPhoto } = await import("./CoverPhoto");
const { HomeCards } = await import("./HomeCards");

test("cards without a cover retain their title, category and article link", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const entries = [
    {
      id: "empty",
      route: "empty",
      title: "画像なし",
      excerpt: "本文",
      image_url: null,
      is_diary: false,
      created_at: "",
      updated_at: "",
    },
    {
      id: "photo",
      route: "photo",
      title: "写真あり",
      excerpt: "本文",
      image_url: "/assets/photo.jpg",
      is_diary: false,
      created_at: "",
      updated_at: "",
    },
  ];
  try {
    await act(async () => root.render(createElement(HomeCards, { entries })));
    assert.equal(container.querySelectorAll(".cf-photo").length, 1);
    assert.equal(container.querySelector(".cf-title")?.textContent, "画像なし");
    assert.equal(container.querySelector(".cf-category")?.textContent, "記事");
    assert.equal(
      container.querySelector(".cf-card a")?.getAttribute("href"),
      "/empty",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

test("cover photos fall back to the original when a preview is unavailable", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(CoverPhoto, { url: "/assets/photo.png", hero: true }),
    );
  });
  const image = container.querySelector("img");
  assert.ok(image);
  assert.equal(image.getAttribute("src"), "/assets/photo.png");
  const source = container.querySelector("picture source");
  assert.ok(source);
  assert.equal(source.getAttribute("media"), "(max-width: 600px)");
  assert.equal(
    source.getAttribute("srcset"),
    "/assets/previews/640/photo.png.webp 640w, /assets/previews/1280/photo.png.webp 1280w",
  );
  await act(async () => {
    image.dispatchEvent(new dom.window.Event("error"));
  });
  assert.equal(image.getAttribute("src"), "/assets/photo.png");
  assert.equal(container.querySelector("source"), null);
  await act(async () => root.unmount());
});

test("shows a home skeleton while initial home data is pending", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise<Response>(() => {});

  try {
    await act(async () =>
      root.render(
        createElement(App, {
          auth: {
            authenticated: false,
            authentication_required: false,
            can_edit: false,
            login: null,
            csrf_token: "",
          },
        }),
      ),
    );

    assert.ok(container.querySelector(".home-loading"));
    assert.ok(container.querySelectorAll(".home-loading__shimmer").length > 1);
    assert.equal(container.querySelector(".loading-state"), null);
    assert.equal(
      container.querySelector(".card-home__about")?.getAttribute("aria-label"),
      "このサイトについて",
    );
    assert.equal(
      container.querySelector(".card-home__tags-message")?.textContent,
      "タグを読み込み中…",
    );
    assert.equal(
      container.querySelector('[role="status"]')?.textContent,
      "記事を読み込んでいます",
    );
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    container.remove();
  }
});

test("keeps the shared search field in the header layout", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => root.render(createElement(HeaderSearch)));

    const search = document.querySelector(".site-header .site-search");
    assert.ok(search);
    assert.equal(search.parentElement?.className, "header-nav");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("keeps the about link in the header and recent tags before the cards", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ pages: [] }));

  try {
    await act(async () =>
      root.render(
        createElement(CoverJournalHome, {
          initialWindow: { pages: [] },
          tags: ["TypeScript"],
          archive: [],
          archiveRef: createRef<HTMLDivElement>(),
          auth: {
            authenticated: false,
            authentication_required: false,
            can_edit: false,
            login: null,
            csrf_token: "",
          },
        }),
      ),
    );

    const about = container.querySelector<HTMLAnchorElement>(
      ".atlas-header a[href='/about']",
    );
    const tags = container.querySelector(".card-home__tags");
    assert.equal(container.querySelector(".card-home__tag-disclosure"), null);
    assert.equal(about?.getAttribute("aria-label"), "このサイトについて");
    assert.ok(about?.querySelector('svg[aria-hidden="true"]'));
    assert.equal(about?.getAttribute("href"), "/about");
    const aboutContainer = about?.parentElement;
    assert.ok(aboutContainer);
    assert.ok(tags);
    assert.ok(aboutContainer.compareDocumentPosition(tags) & 4);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    container.remove();
  }
});

test("selects a calendar month without navigating to its hub", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return new Response(
      JSON.stringify({ pages: [], has_newer: false, has_older: false }),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  };

  try {
    await act(async () =>
      root.render(
        createElement(CoverJournalHome, {
          initialWindow: {
            pages: [
              {
                id: "page-1",
                title: "2026-08-30",
                route: "20260830",
                created_at: "2026-08-30T00:00:00Z",
                updated_at: "2026-08-30T00:00:00Z",
                excerpt: "日記",
                image_url: null,
                is_diary: true,
              },
            ],
          },
          tags: [],
          archive: [{ year: 2026, months: [8] }],
          archiveRef: createRef<HTMLDivElement>(),
          auth: {
            authenticated: false,
            authentication_required: false,
            can_edit: false,
            login: null,
            csrf_token: "",
          },
        }),
      ),
    );
    requests.length = 0;

    const august = container.querySelector<HTMLAnchorElement>(
      '[aria-label="2026年8月の記事"]',
    );
    assert.ok(august);
    await act(async () => august.click());

    assert.equal(window.location.pathname, "/");
    assert.deepEqual(requests, ["/api/pages?kind=timeline&month=2026-08"]);
    assert.equal(window.location.search, "?month=2026-08");
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    window.history.replaceState(null, "", "/");
    container.remove();
  }
});

test("replaces card windows on explicit navigation and ignores an obsolete month response", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  const page = (title: string) => ({
    id: title,
    title,
    route: title,
    created_at: "2026-09-07T00:00:00Z",
    updated_at: "2026-09-07T00:00:00Z",
    excerpt: "本文",
    image_url: null,
    is_diary: false,
  });
  const first = {
    pages: [page("最新の記事")],
    has_older: true,
    older_cursor: "older",
  };
  const requests: string[] = [];
  let resolveMonth: ((response: Response) => void) | undefined;
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url.includes("month="))
      return new Promise<Response>((resolve) => {
        resolveMonth = resolve;
      });
    return new Response(
      JSON.stringify(
        url.includes("before=")
          ? {
              pages: [page("古い記事")],
              has_newer: true,
              newer_cursor: "newer",
            }
          : first,
      ),
    );
  };
  try {
    await act(async () =>
      root.render(
        createElement(CardHome, {
          initialPages: [],
          tags: [],
          archive: [{ year: 2026, months: [8] }],
          archiveRef: createRef<HTMLDivElement>(),
          header: null,
          authentication: null,
        }),
      ),
    );
    assert.equal(requests.length, 1);
    assert.ok(container.querySelector(".cf-card .generated-cover"));
    // The card is named by what it says, not by a label that hides the excerpt.
    const card = container.querySelector(".cf-card a");
    assert.equal(card?.getAttribute("aria-label"), null);
    assert.match(card?.textContent ?? "", /最新の記事/);
    assert.equal(
      container.querySelector(".card-home__month"),
      null,
      "the newest page has no way back to offer",
    );
    const older = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("古い投稿"),
    );
    assert.ok(older);
    await act(async () => older.click());
    assert.equal(
      container.querySelector(".cf-card h2")?.textContent,
      "古い記事",
    );
    assert.equal(container.querySelectorAll(".cf-card").length, 1);
    assert.equal(
      container.querySelector(".card-home__month a")?.textContent,
      "最新に戻る",
      "an older page can return to the newest",
    );
    const august = container.querySelector<HTMLAnchorElement>(
      '[aria-label="2026年8月の記事"]',
    );
    assert.ok(august);
    await act(async () => august.click());
    assert.ok(container.querySelector('[aria-busy="true"]'));
    const latest = container.querySelector<HTMLAnchorElement>(
      ".card-home__month a",
    );
    assert.ok(latest);
    await act(async () => latest.click());
    assert.equal(
      container.querySelector(".cf-card h2")?.textContent,
      "最新の記事",
    );
    await act(async () =>
      resolveMonth?.(
        new Response(JSON.stringify({ pages: [page("8月の記事")] })),
      ),
    );
    assert.equal(
      container.querySelector(".cf-card h2")?.textContent,
      "最新の記事",
    );
    assert.equal(window.location.search, "");
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    window.history.replaceState(null, "", "/");
    container.remove();
  }
});

const readerAuth = {
  authenticated: false,
  authentication_required: false,
  can_edit: false,
  login: null,
  csrf_token: "",
};

test("gives up on a home request that never answers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal?.reason),
      );
    });
  try {
    await assert.rejects(
      fetchBootstrap("/api/pages", { timeoutMs: 20 }),
      /読み込めませんでした/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a failed home load keeps the site header and search and speaks to readers", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("<html>502</html>", { status: 502 });
  try {
    await act(async () =>
      root.render(createElement(App, { auth: readerAuth })),
    );
    const alert = container.querySelector('[role="alert"]');
    assert.match(alert?.textContent ?? "", /時間をおいて/);
    assert.doesNotMatch(container.textContent ?? "", /Sinatra|HTTP 502|JSON/);
    assert.ok(container.querySelector('.atlas-header a[href="/"]'));
    assert.ok(container.querySelector(".atlas-header .site-search input"));
    assert.equal(
      Array.from(container.querySelectorAll("button")).some(
        (button) => button.textContent === "再読み込み",
      ),
      true,
    );
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    container.remove();
  }
});

test("a failed archive and failed tags each offer a retry on the home page", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"pages":[]}');
  const calls: string[] = [];
  try {
    await act(async () =>
      root.render(
        createElement(CoverJournalHome, {
          initialWindow: { pages: [] },
          tags: [],
          tagsStatus: "error",
          onRetryTags: () => calls.push("tags"),
          archive: [],
          archiveError: true,
          onRetryArchive: () => calls.push("archive"),
          archiveRef: createRef<HTMLDivElement>(),
          auth: readerAuth,
        }),
      ),
    );
    const retryTags = container.querySelector<HTMLButtonElement>(
      ".card-home__tags-message button",
    );
    const retryArchive = container.querySelector<HTMLButtonElement>(
      ".card-home__archive-error button",
    );
    assert.ok(retryTags && retryArchive);
    assert.match(
      container.querySelector(".card-home__archive-error")?.textContent ?? "",
      /過去の記事を読み込めませんでした/,
    );
    await act(async () => retryTags.click());
    await act(async () => retryArchive.click());
    assert.deepEqual(calls, ["tags", "archive"]);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    container.remove();
  }
});
