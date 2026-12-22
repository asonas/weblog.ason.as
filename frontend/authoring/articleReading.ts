// The reader and the read-only editor preview use different Markdown renderers.
export function markExternalArticleLinks(root: HTMLElement) {
  for (const link of root.querySelectorAll<HTMLAnchorElement>(
    ".public-article-body a[href]",
  )) {
    const external =
      (link.protocol === "https:" || link.protocol === "http:") &&
      link.origin !== window.location.origin &&
      link.hostname !== "weblog.ason.as" &&
      !link.querySelector("img, video") &&
      !link.closest(
        ".embed-card, .x-post, .youtube-player, .speakerdeck-player, .bluesky-player",
      );
    link.toggleAttribute("data-external", external);
  }
}

// Only the first photo can duplicate the cover. Keep the original paragraph
// and its caption available when the cover fails or the viewport grows.
export function markOpeningPhoto(article: HTMLElement) {
  const cover = article.querySelector<HTMLImageElement>(
    ".article-reading-header--covered > img",
  );
  const body = article.querySelector(".public-article-body");
  const intro =
    body?.querySelector(":scope > .article-piece:first-child") ?? body;
  const photo = intro?.querySelector<HTMLImageElement>(".article-image > img");
  if (!cover || !photo || photo.src !== cover.src) return;
  photo
    .closest(".article-image-text-group > p:first-child")
    ?.setAttribute("data-opening-photo", "");
}
