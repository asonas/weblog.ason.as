export type RelatedPage = {
  id: string;
  route: string;
  title: string;
  excerpt: string;
  created_at?: string;
  image_url?: string | null;
  related_by?: string[];
  related_urls?: string[];
  is_diary?: boolean;
};

export type RelatedGroup = {
  kind: "wiki" | "url";
  name: string;
  label?: string;
  pages: RelatedPage[];
};

export type Lane = "all" | "topics" | "dates" | "incoming";
export type Connection = {
  id: string;
  kind: "topic" | "date" | "incoming" | "external";
  label: string;
  href: string;
  page?: RelatedPage;
  via?: string;
};
export type Cluster = {
  key: string;
  hub?: Connection;
  entries: Connection[];
};

const weekday = /^[日月火水木金土]曜日$/;
const month = /^\d{4}(?:0[1-9]|1[0-2])$/;
const monthDay = /^(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;

function isCalendarTag(name: string) {
  return (
    name === "日記" ||
    weekday.test(name) ||
    month.test(name) ||
    monthDay.test(name)
  );
}

export function diaryDate(route: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(route)) return null;
  const date = new Date(`${route}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== route
  )
    return null;
  return date;
}

export function dateText(route: string, short = false) {
  const date = diaryDate(route);
  if (!date) return route;
  const day = `（${"日月火水木金土"[date.getUTCDay()]}）`;
  return short
    ? route.slice(5).replace("-", "/") + day
    : date.getUTCFullYear() +
        "年" +
        (date.getUTCMonth() + 1) +
        "月" +
        date.getUTCDate() +
        "日" +
        day;
}

export function distanceLabel(from: string, to: string) {
  const source = diaryDate(from);
  const target = diaryDate(to);
  if (!source || !target) return "";
  const days = (target.getTime() - source.getTime()) / 86400000;
  if (!days) return "";
  const number = Math.abs(days);
  const amount = number % 7 === 0 ? `${number / 7}週間` : `${number}日`;
  return amount + (days < 0 ? "前" : "後");
}

export function sourceHeading(
  hub: Connection | undefined,
  entries: Connection[],
) {
  if (!hub) return "この記事へのほかのリンク元";
  if (hub.kind === "date" && hub.label === "日記") return "ほかの日記";
  const noun = entries.every((entry) => entry.page?.is_diary) ? "日記" : "記事";
  if (hub.kind === "date" && weekday.test(hub.label))
    return `同じ${hub.label}の${noun}`;
  return `「${hub.label}」にリンクしている${noun}`;
}

export function connectionReason(item: Connection, route: string) {
  if (item.kind === "incoming") return "この記事へのリンク元";
  if (item.kind === "external") return "外部リンク";
  if (item.kind === "date") {
    if (!item.via) return "日付・曜日";
    const reason = weekday.test(item.via) ? `同じ${item.via}` : item.via;
    return [reason, distanceLabel(route, item.page?.route ?? "")]
      .filter(Boolean)
      .join(" / ");
  }
  return item.via ? `「${item.via}」へのリンク元` : "本文のリンク先";
}

export function httpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

export function imageSource(value?: string | null) {
  if (value?.startsWith("/assets/")) return value;
  return httpUrl(value);
}

const href = (name: string) =>
  "/" +
  encodeURIComponent(name).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

function pageEntry(
  page: RelatedPage,
  kind: Connection["kind"],
  via?: Connection,
): Connection {
  return {
    id: JSON.stringify([via?.id ?? kind, page.id]),
    kind,
    page,
    label: page.title || page.route,
    href: href(page.route),
    via: via?.label,
  };
}

function calendarOrder(key: string) {
  if (weekday.test(key)) return 0;
  if (month.test(key)) return 1;
  return key === "日記" ? 3 : 2;
}

// The same article can link to several destinations. Its route is
// stable, but the selected edge (and the explanation) belongs to a cluster.
export function connections(
  route: string,
  groups: RelatedGroup[],
  pages: RelatedPage[],
) {
  const topics: Cluster[] = [];
  const dates: Cluster[] = [];
  const incoming: Cluster = {
    key: "incoming",
    entries: pages
      .filter((page) => page.related_by?.includes(route))
      .map((page) => pageEntry(page, "incoming")),
  };
  const byRoute = new Map(pages.map((page) => [page.route, page]));
  for (const group of groups) {
    const { name } = group;
    if (group.kind === "wiki" && name === route) continue;
    const external = group.kind === "url" ? httpUrl(name) : null;
    if (group.kind === "url" && !external) continue;
    const internal =
      external &&
      (new URL(external).hostname === "weblog.ason.as" ||
        new URL(external).origin === window.location.origin);
    const calendar = isCalendarTag(name);
    const hub: Connection = {
      id: `${group.kind}:${name}`,
      href: external ?? href(name),
      label: external
        ? group.label || external.replace(/^https?:\/\//, "")
        : name,
      kind: external && !internal ? "external" : calendar ? "date" : "topic",
      page: external ? undefined : byRoute.get(name),
    };
    const members =
      name === "日記"
        ? pages.filter((page) => page.is_diary && page.route !== name)
        : group.pages;
    const entries = members
      .filter((page) => page.route !== route && page.route !== name)
      .map((page) => pageEntry(page, calendar ? "date" : "topic", hub));
    if (calendar) {
      entries.sort((a, b) => {
        const left = a.page?.route ?? "";
        const right = b.page?.route ?? "";
        const rank = (value: string) =>
          !diaryDate(value) ? 2 : value <= route ? 0 : 1;
        return rank(left) - rank(right) || right.localeCompare(left);
      });
    }
    (calendar ? dates : topics).push({ key: name, hub, entries });
  }
  dates.sort((a, b) => calendarOrder(a.key) - calendarOrder(b.key));
  topics.sort((a, b) => Number(!a.entries.length) - Number(!b.entries.length));
  return { topics, dates, incoming };
}
