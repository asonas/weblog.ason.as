import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, type ComponentProps, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  connections,
  dateText,
  distanceLabel,
  type RelatedPage,
} from "./universeConnections";

const dom = new JSDOM("<!doctype html><body></body>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }),
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
});
const { UniverseGraph } = await import("./UniverseGraph");
window.matchMedia = globalThis.matchMedia;
type GraphProps = ComponentProps<typeof UniverseGraph>;
const baseProps: GraphProps = {
  groups: [],
  pages: [],
  route: "article",
  hasMore: false,
  loading: false,
  loadMore() {},
};

async function withGraph(
  props: Partial<GraphProps>,
  check: (container: HTMLElement) => Promise<void>,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(UniverseGraph, { ...baseProps, ...props })),
    );
    await check(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

async function activate(container: HTMLElement, name: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent?.trim() === name,
  );
  assert.ok(button, `button for ${name}`);
  await act(async () => button.click());
  return button;
}

function page(route: string, related_by: string[] = []): RelatedPage {
  return {
    id: route,
    route,
    title: route,
    excerpt: `${route}の記事`,
    related_by,
  };
}

test("keeps outgoing topics, dates and incoming links separate and encodes routes", () => {
  const previous = page("2026-09-18", ["金曜日", "公園"]);
  const incoming = page("関連/記事", ["2026-09-25"]);
  const model = connections(
    "2026-09-25",
    [
      { kind: "wiki", name: "公園", pages: [previous] },
      { kind: "wiki", name: "0925", pages: [] },
      { kind: "wiki", name: "日記", pages: [] },
      { kind: "wiki", name: "202609", pages: [previous] },
      { kind: "wiki", name: "金曜日", pages: [previous] },
    ],
    [previous, incoming],
  );
  assert.deepEqual(
    model.dates.map((group) => group.hub?.label),
    ["金曜日", "202609", "0925", "日記"],
  );
  assert.equal(model.topics[0].entries[0].href, model.dates[0].entries[0].href);
  assert.notEqual(model.topics[0].entries[0].id, model.dates[0].entries[0].id);
  assert.equal(
    model.incoming.entries[0].href,
    `/${encodeURIComponent("関連/記事")}`,
  );
  assert.equal(dateText("2026-09-25"), "2026年9月25日（金）");
  assert.equal(dateText("2026-02-30"), "2026-02-30");
  assert.equal(distanceLabel("2026-01-02", "2025-12-19"), "2週間前");
  assert.equal(distanceLabel("2026-01-02", "2026-01-03"), "1日後");
});

test("shows an initial preview and never moves nodes or covers the map when selecting another", async () => {
  const previous = page("first");
  const incoming = {
    ...page("backlink", ["article"]),
    image_url: "https://example.org/cover.png",
  };
  await withGraph(
    {
      pages: [previous, incoming],
      groups: [{ kind: "wiki", name: "Topic", pages: [previous] }],
    },
    async (container) => {
      const positions = () =>
        Array.from(container.querySelectorAll(".ug-node")).map((node) =>
          node.getAttribute("style"),
        );
      const before = positions();
      assert.equal(
        container.querySelector(".ug-detail a")?.getAttribute("href"),
        "/first",
      );
      assert.equal(container.querySelector(".ug-detail img"), null);
      const active = await activate(container, "backlink");
      assert.equal(active.getAttribute("aria-pressed"), "true");
      assert.equal(
        container.querySelectorAll(".ug-node[aria-pressed=true]").length,
        1,
      );
      assert.deepEqual(positions(), before);
      assert.equal(container.querySelector(".ug-map .ug-detail"), null);
      assert.match(
        container.querySelector(".ug-side")?.textContent ?? "",
        /この記事へのリンク元/,
      );
      assert.equal(
        container.querySelector(".ug-detail img")?.getAttribute("src"),
        incoming.image_url,
      );
      assert.equal(
        container.querySelector(".ug-detail a")?.getAttribute("href"),
        "/backlink",
      );
      await activate(container, "一覧");
      const hrefs = Array.from(container.querySelectorAll(".ug-list a")).map(
        (link) => link.getAttribute("href"),
      );
      assert.deepEqual(hrefs, ["/Topic", "/first", "/backlink"]);
      await activate(container, "関係図");
      assert.equal(
        container.querySelector(".ug-detail a")?.getAttribute("href"),
        "/backlink",
      );
    },
  );
});

test("the sidebar follows the chosen link and excludes the previewed page", async () => {
  const server = page("自宅サーバー");
  const first = { ...page("2026-09-27", ["自宅サーバー"]), is_diary: true };
  const second = { ...page("2026-09-12", ["自宅サーバー"]), is_diary: true };
  const monday = { ...page("2026-12-14", ["月曜日"]), is_diary: true };
  await withGraph(
    {
      route: "2026-12-21",
      pages: [server, first, second, monday],
      groups: [
        { kind: "wiki", name: "自宅サーバー", pages: [first, second] },
        { kind: "wiki", name: "未参照", pages: [] },
        { kind: "wiki", name: "月曜日", pages: [monday] },
      ],
    },
    async (container) => {
      const heading = () =>
        container.querySelector(".ug-other h3")?.textContent;
      const links = () =>
        Array.from(container.querySelectorAll(".ug-other a"), (link) =>
          link.getAttribute("href"),
        );
      await activate(container, "月曜日");
      assert.equal(heading(), "同じ月曜日の日記");
      assert.deepEqual(links(), ["/2026-12-14"]);

      await activate(container, "自宅サーバー");
      assert.equal(
        container.querySelector(".ug-detail h3")?.textContent,
        "自宅サーバー",
      );
      assert.equal(heading(), "「自宅サーバー」にリンクしている日記");
      assert.deepEqual(links(), ["/2026-09-27", "/2026-09-12"]);

      await activate(container, "2026年9月27日（日）");
      assert.deepEqual(links(), ["/2026-09-12"]);
      await activate(container, "未参照");
      assert.equal(container.querySelectorAll(".ug-other").length, 0);
    },
  );
});

test("the sidebar distinguishes paths to the same page and keeps numeric tags literal", async () => {
  const shared = page("shared", ["article", "202610", "猫"]);
  const other = page("other", ["article"]);
  const tag = page("tag", ["202610"]);
  await withGraph(
    {
      pages: [shared, other, tag],
      groups: [
        { kind: "wiki", name: "猫", pages: [shared] },
        { kind: "wiki", name: "202610", pages: [shared, tag] },
      ],
    },
    async (container) => {
      assert.equal(container.querySelectorAll(".ug-other").length, 0);
      await activate(container, "日付で探す");
      await activate(container, "shared");
      assert.equal(
        container.querySelector(".ug-other h3")?.textContent,
        "「202610」にリンクしている記事",
      );
      assert.equal(
        container.querySelector(".ug-other a")?.getAttribute("href"),
        "/tag",
      );
      await activate(container, "リンク元");
      assert.equal(
        container.querySelector(".ug-other h3")?.textContent,
        "この記事へのほかのリンク元",
      );
      assert.equal(
        container.querySelector(".ug-other a")?.getAttribute("href"),
        "/other",
      );
    },
  );
});

test("draws a linked page once when it is also the source of another link", async () => {
  const cat = page("猫", ["Halo"]);
  const other = page("another", ["猫"]);
  await withGraph(
    {
      groups: [
        { kind: "wiki", name: "猫", pages: [other] },
        { kind: "wiki", name: "Halo", pages: [cat] },
      ],
      pages: [cat, other],
    },
    async (container) => {
      await activate(container, "リンク先");
      const map = container.querySelector(".ug-map");
      assert.ok(map);
      assert.equal(map.querySelectorAll('button[aria-label="猫"]').length, 1);
      assert.equal(map.querySelectorAll(".ug-edge[marker-end]").length, 4);
      const activePaths = () =>
        Array.from(map.querySelectorAll('.ug-edge[data-active="true"]'));
      // Both diaries point to 猫. Their arrowheads face one another with
      // enough room for the shared destination between the two tips.
      const ends = activePaths().map((edge) =>
        Number(edge.getAttribute("d")?.split(" ").at(-2)),
      );
      assert.equal(ends.length, 2);
      assert.match(
        map.parentElement?.querySelector(".ug-path-summary")?.textContent ?? "",
        /いまの記事→猫←another$/,
      );
      assert.ok(ends[0] < 376 - 22 && ends[1] > 376 + 22);
      assert.ok(
        map.querySelector("marker .ug-tip")?.getAttribute("d")?.endsWith("Z"),
      );
      assert.equal(
        container.querySelector(".ug-detail .ug-reason")?.textContent,
        "「猫」へのリンク元",
      );
      await activate(container, "猫");
      assert.equal(activePaths().length, 1);
      assert.match(
        map.parentElement?.querySelector(".ug-path-summary")?.textContent ?? "",
        /いまの記事→猫$/,
      );
      assert.equal(
        container.querySelector(".ug-detail .ug-reason")?.textContent,
        "本文のリンク先",
      );
      await activate(container, "一覧");
      assert.equal(
        container.querySelectorAll('.ug-list a[href="/%E7%8C%AB"]').length,
        2,
      );
    },
  );
});

test("keeps upload labels and prose readable in both previews and lists", async () => {
  const entry = {
    ...page("journey", ["park"]),
    excerpt:
      "公園にて。![花](/assets/uploads/2026/09/abc.webp)と[動画](https://weblog.ason.as/assets/movie.mp4)を撮影。",
  };
  await withGraph(
    {
      groups: [{ kind: "wiki", name: "park", pages: [entry] }],
      pages: [entry],
    },
    async (container) => {
      assert.equal(
        container.querySelector(".ug-detail .ug-excerpt")?.textContent,
        "公園にて。花と動画を撮影。",
      );
      await activate(container, "一覧");
      assert.equal(
        container.querySelector(".ug-list .ug-excerpt")?.textContent,
        "公園にて。花と動画を撮影。",
      );
    },
  );
});

test("weekday filter prioritizes previous weeks and lists every member, including those outside the map", async () => {
  const pages = ["2026-09-04", "2026-09-18", "2026-09-11"].map((day) =>
    page(day),
  );
  const base = {
    route: "2026-09-25",
    pages,
    groups: [{ kind: "wiki" as const, name: "金曜日", pages }],
  };
  const original = window.matchMedia;
  window.matchMedia = (query) => ({
    ...original(query),
    matches: query.includes("63.99"),
  });
  try {
    await withGraph(base, async (container) => {
      await activate(container, "日付");
      assert.equal(
        container.querySelectorAll(".ug-edge[marker-end]").length,
        0,
      );
      assert.ok(container.querySelector(".ug-edge"));
      assert.equal(
        container.querySelector(".ug-detail a")?.getAttribute("href"),
        "/2026-09-18",
      );
      assert.match(
        container.querySelector(".ug-detail")?.textContent ?? "",
        /同じ金曜日.*1週間前/,
      );
      await activate(container, "2026年9月11日（金）");
      assert.match(
        container.querySelector(".ug-detail")?.textContent ?? "",
        /2週間前/,
      );
      await activate(container, "一覧");
      assert.equal(container.querySelectorAll(".ug-list li").length, 3);
      assert.equal(
        container
          .querySelector(".ug-list a[data-selected=true]")
          ?.getAttribute("href"),
        "/2026-09-11",
      );
    });
  } finally {
    window.matchMedia = original;
  }
});

test("only selected external pages request OGP, keep links usable after failure and reject invalid destinations", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    if (String(input).includes("broken"))
      return new Response("", { status: 503 });
    return Response.json({
      title: "OGP title",
      image_url: "https://example.org/image.png",
    });
  };
  try {
    await withGraph(
      {
        groups: [
          "https://example.org/page",
          "https://example.org/broken",
          "javascript:alert(1)",
          "https://user@example.com",
        ].map((name) => ({ kind: "url", name, pages: [] })),
      },
      async (container) => {
        assert.equal(requests.length, 0);
        assert.equal(container.querySelectorAll(".ug-map button").length, 2);
        await activate(container, "example.org/page");
        assert.equal(
          container.querySelector(".ug-detail h3")?.textContent,
          "OGP title",
        );
        const image = container.querySelector(".ug-detail img");
        assert.equal(
          image?.getAttribute("src"),
          "https://example.org/image.png",
        );
        await act(async () => {
          image?.dispatchEvent(new dom.window.Event("error"));
        });
        assert.equal(container.querySelector(".ug-detail img"), null);
        assert.equal(
          container.querySelector(".ug-detail a")?.getAttribute("href"),
          "https://example.org/page",
        );
        await activate(container, "example.org/broken");
        assert.match(
          container.querySelector(".ug-detail")?.textContent ?? "",
          /取得できません/,
        );
        assert.equal(
          container.querySelector(".ug-detail a")?.getAttribute("href"),
          "https://example.org/broken",
        );
        await activate(container, "example.org/page");
        assert.equal(requests.length, 2);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("incomplete, failed, empty and loading states never promise the same result", async () => {
  let calls = 0;
  const base = {
    hasMore: true,
    initialView: { lane: "incoming" as const },
    loadMore() {
      calls++;
    },
  };
  await withGraph(base, async (container) => {
    assert.match(
      container.querySelector(".ug-empty")?.textContent ?? "",
      /読み込んだ記事の中には/,
    );
    await activate(container, "続きを読み込む＋");
    assert.equal(calls, 1);
  });
  await withGraph({ ...base, error: "読み込み失敗" }, async (container) => {
    assert.equal(container.querySelector(".ug-empty"), null);
    assert.match(
      container.querySelector(".ug-status")?.textContent ?? "",
      /失敗/,
    );
    await activate(container, "もう一度読み込む＋");
    assert.equal(calls, 2);
  });
  await withGraph({ ...base, loading: true }, async (container) => {
    assert.equal(container.querySelector(".ug-empty"), null);
    assert.match(
      container.querySelector(".ug-status")?.textContent ?? "",
      /読み込んでいます/,
    );
  });
  await withGraph({ ...base, hasMore: false }, async (container) => {
    assert.equal(
      container.querySelector(".ug-empty")?.textContent,
      "この記事にリンクしている記事はありません。",
    );
    assert.equal(container.querySelector(".ug-more"), null);
  });
  await withGraph({}, async (container) => {
    assert.equal(
      container.querySelector(".ug-empty")?.textContent,
      "リンクはありません",
    );
    assert.equal(container.querySelector(".ug-map"), null);
  });
});

test("reveals omitted links in the existing list without fetching another page", async () => {
  const urls = ["one", "two", "three", "four"].map(
    (name) => `https://example.org/${name}`,
  );
  await withGraph(
    {
      groups: urls.map((name) => ({ kind: "url", name, pages: [] })),
      loadMore() {
        assert.fail("all links were already loaded");
      },
    },
    async (container) => {
      await activate(container, "リンク先");
      assert.equal(container.querySelectorAll(".ug-map button").length, 3);
      const more = container.querySelector<HTMLButtonElement>(".ug-more");
      assert.match(more?.textContent ?? "", /ほか1件を一覧で見る/);
      await act(async () => more?.click());
      assert.ok(
        container.querySelector('.ug-list a[href="https://example.org/four"]'),
      );
    },
  );
});
