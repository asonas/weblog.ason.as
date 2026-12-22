import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { insertAfterArticleBody } from "./articleBodyEnd";
import { DiaryNavigation } from "./DiaryNavigation";
import { SiteSearch } from "./search";
import { UniverseGraph, type UniverseView } from "./UniverseGraph";
import { httpUrl, type RelatedPage } from "./universeConnections";

type Article = { id: string; route: string; wiki: string[]; urls: string[] };
type ReturnState = {
  id: string;
  view: UniverseView;
  count: number;
  offset: number;
  readingY: number;
  focus?: string;
};

function validRelatedPage(page: RelatedPage) {
  return (
    !!page &&
    typeof page.id === "string" &&
    typeof page.route === "string" &&
    typeof page.title === "string" &&
    typeof page.excerpt === "string" &&
    (page.image_url == null || typeof page.image_url === "string") &&
    (page.related_by == null || Array.isArray(page.related_by)) &&
    (page.related_urls == null || Array.isArray(page.related_urls))
  );
}

function PublicUniverse({
  article,
  cover,
  labels,
  saved,
  onViewChange,
  onLoaded,
}: {
  article: Article;
  cover?: string;
  labels: Map<string, string>;
  saved?: ReturnState;
  onViewChange: (view: UniverseView) => void;
  onLoaded: (count: number) => void;
}) {
  const [results, setResults] = useState<RelatedPage[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const loadMore = useCallback(async () => {
    if (pending.current || !hasMore) return;
    pending.current = true;
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({
        route: article.route,
        excluding_id: article.id,
        offset: String(results.length),
      });
      const response = await fetch(`/api/related?${query}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("Related articles unavailable");
      const result: { pages: RelatedPage[]; has_more: boolean } =
        await response.json();
      if (
        !Array.isArray(result.pages) ||
        !result.pages.every(validRelatedPage) ||
        typeof result.has_more !== "boolean" ||
        (result.has_more && !result.pages.length)
      )
        throw new Error("Invalid related articles");
      setResults((current) => [...current, ...result.pages]);
      setHasMore(result.has_more);
    } catch {
      setError("関連する記事を読み込めませんでした。");
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }, [article.route, article.id, results.length, hasMore]);

  useEffect(() => {
    if (!error && hasMore && results.length < Math.max(1, saved?.count ?? 0))
      void loadMore();
    else if (!loading) onLoaded(results.length);
  }, [loadMore, results.length, hasMore, loading, error, onLoaded, saved]);

  // Newly published articles can shift a page boundary between requests.
  // Count every result for the offset but show an article only once.
  const pages = Array.from(
    new Map(results.map((page) => [page.id, page])).values(),
  );
  const groups = [
    ...article.wiki
      .filter((name) => name !== article.route)
      .map((name) => ({
        kind: "wiki" as const,
        name,
        pages: pages.filter(
          (page) => page.related_by?.includes(name) && page.route !== name,
        ),
      })),
    ...article.urls.map((name) => ({
      kind: "url" as const,
      name,
      label: labels.get(httpUrl(name) ?? ""),
      pages: pages.filter((page) => page.related_urls?.includes(name)),
    })),
  ];
  return (
    <UniverseGraph
      route={article.route}
      cover={cover}
      groups={groups}
      pages={pages}
      hasMore={hasMore}
      loading={loading}
      error={error}
      loadMore={() => void loadMore()}
      initialView={saved?.view}
      onViewChange={onViewChange}
    />
  );
}

export function mountPublicReader() {
  const navigation = document.querySelector(".header-nav");
  if (navigation) {
    const search = document.createElement("div");
    search.style.display = "contents";
    navigation.insertBefore(
      search,
      navigation.querySelector(".header-actions"),
    );
    createRoot(search).render(<SiteSearch />);
    document.querySelector("#public-search-fallback")?.remove();
  }
  const container = document.querySelector<HTMLElement>(
    "[data-public-universe]",
  );
  if (!container?.dataset.publicUniverse) return;
  const article: Article = JSON.parse(container.dataset.publicUniverse);
  const page = container.closest("article");
  if (/^\d{4}-\d{2}-\d{2}$/.test(article.route)) {
    const diaryNavigation =
      page?.querySelector<HTMLElement>(".diary-navigation-slot") ??
      document.createElement("div");
    if (page && insertAfterArticleBody(page, diaryNavigation)) {
      createRoot(diaryNavigation).render(
        <DiaryNavigation
          route={article.route}
          onSettled={() => {
            diaryNavigation.dataset.settled = "";
          }}
        />,
      );
    }
  }

  // Store only the controls and position on this particular history entry.
  // On a cold Back the data may require several batches before scrolling.
  const saved: ReturnState | undefined =
    window.history.state?.universe?.id === article.id
      ? window.history.state.universe
      : undefined;
  const jump = navigation?.querySelector<HTMLAnchorElement>(".reader-jump");
  const header = navigation?.closest("header");
  let readingY = saved?.readingY ?? 0;
  let view = saved?.view ?? {};
  let count = 0;
  let restore = saved;
  let mounted = false;
  let observer: IntersectionObserver | undefined;
  const top = () => container.getBoundingClientRect().top;
  const headerHeight = () => header?.getBoundingClientRect().height ?? 0;
  // The sticky bar can reflow and scrolling can stop a little before the
  // section boundary, especially after switching between the map and list.
  const inUniverse = () =>
    mounted && top() <= headerHeight() + window.innerHeight * 0.1;
  const syncJump = () => {
    if (!jump) return;
    const inside = inUniverse();
    if (inside === jump.hasAttribute("data-return")) return;
    jump.toggleAttribute("data-return", inside);
    jump.setAttribute(
      "aria-label",
      inside ? "本文に戻る" : "この記事のつながり",
    );
    jump.href = inside ? "#main" : "#universe";
  };
  const remember = () => {
    const state: ReturnState = {
      id: article.id,
      view,
      count,
      readingY,
      offset: top(),
      focus:
        document.activeElement instanceof HTMLAnchorElement &&
        container.contains(document.activeElement)
          ? (document.activeElement.getAttribute("href") ?? undefined)
          : undefined,
    };
    window.history.replaceState(
      { ...window.history.state, universe: state },
      "",
    );
  };
  const goToUniverse = () => {
    container.querySelector("h2")?.focus({ preventScroll: true });
    window.scrollBy({ top: top() - headerHeight(), behavior: "instant" });
    syncJump();
  };
  const onLoaded = (loaded: number) => {
    count = loaded;
    if (!restore) return;
    const { offset, focus } = restore;
    restore = undefined;
    window.scrollBy({ top: top() - offset, behavior: "instant" });
    if (focus)
      Array.from(container.querySelectorAll("a"))
        .find((link) => link.getAttribute("href") === focus)
        ?.focus({ preventScroll: true });
    syncJump();
  };
  const mount = () => {
    if (mounted) return;
    mounted = true;
    observer?.disconnect();
    const labels = new Map<string, string>();
    for (const link of page?.querySelectorAll<HTMLAnchorElement>(
      ".public-article-body a[data-external]",
    ) ?? []) {
      if (link.textContent?.trim())
        labels.set(link.href, link.textContent.trim());
    }
    const cover = page?.querySelector<HTMLImageElement>(
      ".article-reading-header > img",
    )?.src;
    // The Markdown URL extractor also sees absolute uploads. A photo alone
    // is not a topic, while an explicit link to that URL remains reachable.
    const media = new Set(
      Array.from(
        page?.querySelectorAll<HTMLImageElement | HTMLVideoElement>(
          ".public-article-body img, .public-article-body video",
        ) ?? [],
        (item) => item.src,
      ),
    );
    const urls = article.urls.filter((value) => {
      const url = httpUrl(value);
      return url && (!media.has(url) || labels.has(url));
    });
    createRoot(container).render(
      <PublicUniverse
        article={{ ...article, urls }}
        cover={cover}
        labels={labels}
        saved={saved}
        onViewChange={(value) => {
          view = value;
        }}
        onLoaded={onLoaded}
      />,
    );
  };
  container.addEventListener(
    "click",
    (event) => {
      if (event.target instanceof Element && event.target.closest("a[href]"))
        remember();
    },
    true,
  );
  window.addEventListener("pagehide", () => {
    if (mounted && top() < window.innerHeight) remember();
    else if (window.history.state?.universe)
      window.history.replaceState(
        { ...window.history.state, universe: undefined },
        "",
      );
  });
  window.addEventListener("scroll", syncJump, { passive: true });
  window.addEventListener("pageshow", syncJump);
  if (jump) {
    jump.hidden = false;
    jump.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      restore = undefined;
      if (jump.hasAttribute("data-return")) {
        window.scrollTo({ top: readingY, behavior: "instant" });
        jump.focus({ preventScroll: true });
        syncJump();
      } else {
        readingY = window.scrollY;
        mount();
        window.requestAnimationFrame(goToUniverse);
      }
    });
  }
  if (
    saved ||
    window.location.hash === "#universe" ||
    !("IntersectionObserver" in window)
  ) {
    mount();
    if (!saved && window.location.hash === "#universe")
      window.requestAnimationFrame(goToUniverse);
    return;
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) mount();
    },
    { rootMargin: "600px" },
  );
  observer.observe(container);
}
