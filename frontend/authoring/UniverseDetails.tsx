import { useEffect, useState } from "react";
import { UniversePhoto } from "./UniverseMap";
import {
  type Cluster,
  type Connection,
  connectionReason,
  dateText,
  diaryDate,
  httpUrl,
} from "./universeConnections";

type Embed = { title: string; description?: string; image: string | null };

// Fetch an external preview only after an explicit choice. The external link
// stays usable when the request or the picture fails.
export function useExternalPreview(url?: string) {
  const [embeds, setEmbeds] = useState<Record<string, Embed | null>>({});
  const embed = url ? embeds[url] : undefined;
  useEffect(() => {
    if (!url || embed !== undefined) return;
    const controller = new AbortController();
    async function load(address: string) {
      try {
        const response = await fetch(
          `/api/embed?${new URLSearchParams({ url: address })}`,
          {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(10000),
            ]),
          },
        );
        if (!response.ok) throw new Error("Embed unavailable");
        const data = await response.json();
        if (typeof data?.title !== "string")
          throw new Error("Invalid embed metadata");
        const value = {
          title: data.title,
          description:
            typeof data.description === "string" ? data.description : undefined,
          image: httpUrl(data.image_url),
        };
        if (!controller.signal.aborted)
          setEmbeds((current) => ({ ...current, [address]: value }));
      } catch {
        if (!controller.signal.aborted)
          setEmbeds((current) => ({ ...current, [address]: null }));
      }
    }
    void load(url);
    return () => controller.abort();
  }, [url, embed]);
  return embed;
}

export function Reason({
  children,
  calendar,
}: {
  children: string;
  calendar: boolean;
}) {
  return (
    <span className="ug-reason" data-calendar={calendar}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {calendar ? (
          <path d="M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4M17 3v4M3 10h18M7 15h3" />
        ) : (
          <>
            <circle cx="4" cy="5" r="2.5" />
            <circle cx="19" cy="7" r="2.5" />
            <circle cx="11" cy="17" r="3" />
            <path d="m5 7 4 7m4 1 5-6" />
          </>
        )}
      </svg>
      {children}
    </span>
  );
}

function title(item: Connection, year?: string) {
  const day = item.page?.route;
  if (!day || !diaryDate(day)) return item.page?.title || item.label;
  const date = year ? dateText(day).replace(/^\d{4}年/, "") : dateText(day);
  return item.page?.title && item.page.title !== day
    ? `${date} ${item.page.title}`
    : date;
}

// The related API returns plain excerpts that can still contain upload URLs.
// Keep the caption or link text without spending the preview on a file path.
function Excerpt({ text }: { text?: string }) {
  const content = text
    ?.replace(
      /!?\[([^\]\n]*)\]\((?:https?:\/\/[^/\s)]+)?\/assets\/[^\s)]+\)/g,
      "$1",
    )
    .trim();
  return content ? <span className="ug-excerpt">{content}</span> : null;
}

function externalProps(item: Connection) {
  return item.kind === "external"
    ? { target: "_blank", rel: "noreferrer" }
    : {};
}

export function UniversePreview({
  item,
  route,
  requested,
  embed,
}: {
  item: Connection;
  route: string;
  requested: boolean;
  embed?: Embed | null;
}) {
  const external = item.kind === "external";
  const name = embed?.title || title(item);
  const excerpt = embed?.description || item.page?.excerpt;
  const action = external
    ? "リンク先を開く"
    : item.page
      ? "この記事を読む"
      : "関連する記事を見る";
  return (
    <section
      className="ug-detail"
      aria-live="polite"
      aria-atomic="true"
      aria-label="選択したつながり"
    >
      <a
        href={item.href}
        {...externalProps(item)}
        aria-label={`${action} ${name}`}
      >
        <UniversePhoto src={embed?.image ?? item.page?.image_url} />
        <Reason calendar={item.kind === "date"}>
          {connectionReason(item, route)}
        </Reason>
        <h3>{name}</h3>
        <Excerpt text={excerpt} />
        {external && <p className="ug-origin">{new URL(item.href).hostname}</p>}
        {requested && embed === undefined && <p>プレビューを読み込み中…</p>}
        {requested && embed === null && (
          <p>プレビューを取得できませんでした。リンク先は開けます。</p>
        )}
        <span className="ug-open">
          <span>{action}</span>
          <span aria-hidden="true">{external ? "↗" : "→"}</span>
        </span>
      </a>
    </section>
  );
}

export function UniverseRows({
  entries,
  selected,
  feature = false,
  year,
}: {
  entries: Connection[];
  selected?: Connection;
  feature?: boolean;
  year?: string;
}) {
  return (
    <ul className="ug-rows">
      {entries.map((entry, index) => (
        <li key={entry.id}>
          <a
            href={entry.href}
            {...externalProps(entry)}
            data-selected={entry.id === selected?.id}
            data-feature={feature && index === 0}
          >
            <UniversePhoto src={entry.page?.image_url} />
            <span>
              <strong>{title(entry, year)}</strong>
              <Excerpt text={entry.page?.excerpt} />
            </span>
            <span aria-hidden="true" className="ug-chevron">
              ›
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function UniverseList({
  groups,
  selected,
  route,
  dateCount,
}: {
  groups: Cluster[];
  selected?: Connection;
  route: string;
  dateCount?: string;
}) {
  return (
    <div className="ug-list">
      {groups.map(({ key, hub, entries }) => {
        const calendar = hub?.kind === "date";
        const external = hub?.kind === "external";
        const label = !hub
          ? "この記事へのリンク元"
          : external
            ? "外部リンク"
            : "本文のリンク先";
        const year =
          calendar &&
          key.endsWith("曜日") &&
          diaryDate(route) &&
          entries.length > 0 &&
          entries.every((entry) =>
            entry.page?.route.startsWith(route.slice(0, 5)),
          )
            ? route.slice(0, 4)
            : undefined;
        return (
          <section key={hub?.id ?? key}>
            {!calendar && <Reason calendar={false}>{label}</Reason>}
            {hub && (
              <h3>
                <a
                  href={hub.href}
                  {...externalProps(hub)}
                  data-selected={hub.id === selected?.id}
                >
                  {calendar ? (
                    <Reason calendar>
                      {year ? `${year}年の${hub.label}` : hub.label}
                    </Reason>
                  ) : (
                    <span>
                      {hub.label}
                      {external && <small>{new URL(hub.href).hostname}</small>}
                    </span>
                  )}
                  {dateCount && <small>{dateCount}</small>}
                  <span className="ug-chevron" aria-hidden="true">
                    {external ? "↗" : "›"}
                  </span>
                </a>
              </h3>
            )}
            {hub && !calendar && entries.length > 0 && (
              <p className="ug-sources">このリンク先を参照している記事</p>
            )}
            <UniverseRows
              year={year}
              entries={entries}
              selected={selected}
              feature={!calendar && !!hub}
            />
          </section>
        );
      })}
    </div>
  );
}
