const SITE_ORIGIN = "https://weblog.ason.as";

// Preserve the author's Markdown and resolve only our own asset URLs against
// the current environment for display, dimensions and cover selection.
export function localImagePath(src: string): string | null {
  const path = src.startsWith(SITE_ORIGIN)
    ? src.slice(SITE_ORIGIN.length)
    : src;
  return /^\/assets\/[^\s]+$/.test(path) ? path : null;
}

export function uploadedImageMarkdown(path: string, absolute: boolean) {
  return `![](${absolute ? SITE_ORIGIN : ""}${path})`;
}
