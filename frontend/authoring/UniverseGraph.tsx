import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Reason,
  UniverseList,
  UniversePreview,
  UniverseRows,
  useExternalPreview,
} from "./UniverseDetails";
import { UniverseMap } from "./UniverseMap";
import {
  type Cluster,
  type Connection,
  connectionReason,
  connections,
  type Lane,
  type RelatedGroup,
  type RelatedPage,
} from "./universeConnections";
import { mapLayout } from "./universeMapLayout";

export type UniverseView = {
  lane?: Lane;
  date?: string;
  selection?: string;
  list?: boolean;
};

type Props = {
  groups: RelatedGroup[];
  pages: RelatedPage[];
  route: string;
  cover?: string | null;
  hasMore: boolean;
  loading: boolean;
  error?: string;
  loadMore: () => void;
  initialView?: UniverseView;
  onViewChange?: (view: UniverseView) => void;
};

function useReaderSize() {
  const [mobileQuery] = useState(() =>
    window.matchMedia("(max-width: 63.99rem)"),
  );
  const [mobile, setMobile] = useState(mobileQuery.matches);
  const [preferList, setPreferList] = useState(
    () => window.matchMedia("(max-width: 22rem)").matches,
  );
  const measure = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const update = () => {
      const unit = measure.current?.getBoundingClientRect().width || 16;
      setPreferList(window.innerWidth <= 22 * unit || unit >= 24);
      setMobile(mobileQuery.matches);
    };
    const observer = new ResizeObserver(update);
    if (measure.current) observer.observe(measure.current);
    window.addEventListener("resize", update);
    mobileQuery.addEventListener("change", update);
    update();
    return () => {
      observer.disconnect();
      mobileQuery.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [mobileQuery]);
  return { mobile, preferList, measure };
}

function choices(clusters: Cluster[]) {
  return clusters.flatMap(({ hub, entries }) =>
    hub ? [...entries, hub] : entries,
  );
}

function Alternatives({
  route,
  topics,
  dates,
  selected,
}: {
  route: string;
  topics: Cluster[];
  dates: Cluster[];
  selected?: Connection;
}) {
  const weekday = dates.find((group) => group.key.endsWith("曜日"));
  const otherDays = weekday?.entries
    .filter((item) => item.href !== selected?.href)
    .slice(0, 2);
  if (selected && otherDays?.length) {
    return (
      <aside className="ug-other">
        <h3>同じ{weekday?.key}の日記</h3>
        <UniverseRows entries={otherDays} />
      </aside>
    );
  }
  const candidates = [topics, dates].flatMap((clusters) => {
    const item = choices(clusters).find(
      (entry) => entry.href !== selected?.href,
    );
    return item ? [item] : [];
  });
  if (!candidates.length) return null;
  return (
    <aside className="ug-other">
      <h3>ほかのつながり</h3>
      {candidates.map((item) => (
        <div key={item.id}>
          <Reason calendar={item.kind === "date"}>
            {connectionReason(item, route)}
          </Reason>
          <UniverseRows entries={[item]} />
        </div>
      ))}
    </aside>
  );
}

export function UniverseGraph({
  groups,
  pages,
  route,
  cover,
  hasMore,
  loading,
  error,
  loadMore,
  initialView,
  onViewChange,
}: Props) {
  const heading = useId();
  const listButton = useRef<HTMLButtonElement>(null);
  const [request, setRequest] = useState<{
    count: number;
    loaded: number;
    fromMap: boolean;
  } | null>(null);
  const { mobile, preferList, measure } = useReaderSize();
  const [view, setView] = useState<UniverseView>(initialView ?? {});
  const { topics, dates, incoming } = useMemo(
    () => connections(route, groups, pages),
    [route, groups, pages],
  );
  const lane =
    mobile && (!view.lane || view.lane === "all")
      ? topics.length
        ? "topics"
        : dates.length
          ? "dates"
          : incoming.entries.length
            ? "incoming"
            : "topics"
      : (view.lane ?? "all");
  const list = view.list ?? preferList;
  const date = dates.find((group) => group.key === view.date) ?? dates[0];
  const backlinks = incoming.entries.length ? [incoming] : [];
  const clusters = {
    all: [...topics, ...dates, ...backlinks],
    topics,
    dates: date ? [date] : [],
    incoming: backlinks,
  }[lane];
  const items = choices(clusters);
  const sources = items.filter((item) => item.via || item.kind === "incoming");
  const selected =
    items.find((item) => item.id === view.selection) ?? sources[0] ?? items[0];
  const external =
    !list && selected?.kind === "external" && selected.id === view.selection
      ? selected.href
      : undefined;
  const embed = useExternalPreview(external);
  const lanes: [Lane, string][] = [
    ["topics", "リンク先"],
    ["dates", mobile ? "日付" : "日付で探す"],
    ["incoming", "リンク元"],
  ];
  if (!mobile) lanes.unshift(["all", "すべて"]);

  function change(next: Partial<UniverseView>) {
    if (next.lane || next.date || next.list !== undefined) setRequest(null);
    const updated = { ...view, ...next };
    setView(updated);
    onViewChange?.(updated);
  }
  const missing = !items.length;
  const layout = !list && !missing ? mapLayout(clusters, mobile, lane) : null;
  const shown = new Set(layout?.points.map((point) => point.item.href));
  // The date filter represents the tag on narrow maps.
  if (mobile && lane === "dates" && date?.hub) shown.add(date.hub.href);
  const omitted = layout
    ? new Set(
        items.filter((item) => !shown.has(item.href)).map((item) => item.href),
      ).size
    : 0;
  const noSources = missing && lane === "incoming";
  const count = new Set(sources.map((item) => item.href)).size;
  const dateCount =
    lane === "dates" && (pages.length || !hasMore)
      ? hasMore
        ? `読み込み済み ${count}件`
        : `全${count}件`
      : undefined;
  const added = request ? count - request.count : 0;
  const loaded = request ? pages.length - request.loaded : 0;
  const noMatch =
    loaded > 0 && lane === "dates" && date
      ? `新たに読み込んだ${loaded}件に「${date.key}」の記事はありませんでした。`
      : "今回はこの条件に合う記事がありませんでした。";
  const status = loading
    ? "関連する記事を読み込んでいます…"
    : !request || missing
      ? ""
      : added > 0
        ? `${added}件の記事を追加しました。`
        : hasMore
          ? noMatch
          : `${noMatch}全${count}件です。`;
  const openList = !list && !missing && !error;
  const retryAtTop = !!request?.fromMap && !!error;

  function focusList() {
    listButton.current?.focus({ preventScroll: true });
    listButton.current?.scrollIntoView?.({ block: "start" });
  }

  function showMore() {
    // A newly loaded article can sort ahead of the current selection. Keep
    // the same path without treating an external preview as an explicit click.
    if (openList || list) {
      change({
        list: true,
        selection:
          selected?.kind === "external" ? view.selection : selected?.id,
      });
    }
    if (openList) focusList();
    setRequest({
      count,
      loaded: pages.length,
      fromMap: openList || retryAtTop,
    });
    loadMore();
  }
  const empty = {
    all: hasMore
      ? "読み込んだ範囲に関連する記事はありません。"
      : "リンクはありません",
    topics: "日付・曜日以外のリンク先はありません。",
    dates: "日付や曜日へのリンクはありません",
    incoming: hasMore
      ? "読み込んだ記事の中には、この記事へのリンク元がありません。"
      : "この記事にリンクしている記事はありません。",
  }[lane];
  const more = (hasMore || error) && (
    <button
      type="button"
      className="ug-more"
      disabled={loading}
      onClick={showMore}
    >
      {error
        ? "もう一度読み込む"
        : openList
          ? "続きを一覧で見る"
          : "続きを読み込む"}
      <span aria-hidden="true">{openList ? "→" : "＋"}</span>
    </button>
  );
  const filters = lane === "dates" && dates.length > 0 && (
    <nav className="ug-filters" aria-label="日付の絞り込み">
      {dates.map((group) => (
        <button
          type="button"
          key={group.key}
          aria-pressed={date === group}
          onClick={() => {
            if (date !== group)
              change({ date: group.key, selection: undefined });
          }}
        >
          <span>{group.key}</span>
        </button>
      ))}
    </nav>
  );
  return (
    <section
      className="ug-root"
      id="universe"
      aria-labelledby={heading}
      aria-busy={loading}
    >
      <span className="ug-measure" ref={measure} aria-hidden="true" />
      <div className="ug-intro">
        <h2 id={heading} tabIndex={-1}>
          リンクをたどる
        </h2>
        <fieldset className="ug-views" aria-label="つながりの表示形式">
          <button
            type="button"
            aria-pressed={!list}
            onClick={() => {
              if (list) change({ list: false });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="4" cy="6" r="2.5" />
              <circle cx="19" cy="7" r="2.5" />
              <circle cx="11" cy="17" r="3" />
              <path d="m5 8 4 6m4 1 5-6" />
            </svg>
            関係図
          </button>
          <button
            type="button"
            ref={listButton}
            aria-pressed={list}
            onClick={() => {
              if (!list) change({ list: true });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5" />
            </svg>
            一覧
          </button>
        </fieldset>
      </div>
      <div className="ug-tools">
        <nav className="ug-lanes" aria-label="リンクの種類">
          {lanes.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={lane === key}
              onClick={() => {
                if (lane !== key) change({ lane: key, selection: undefined });
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        {(!mobile || list) && filters}
      </div>
      {missing ? (
        <>
          <div className="ug-empty-panel">
            {noSources && <h3>この記事へのリンク元</h3>}
            {!loading && !error && <p className="ug-empty">{empty}</p>}
            <p className="ug-status" role="status">
              {error || status}
            </p>
            {more}
          </div>
          {lane !== "all" && (
            <Alternatives route={route} topics={topics} dates={dates} />
          )}
        </>
      ) : (
        <div className={list ? "ug-list-layout" : "ug-discovery"}>
          {!layout ? (
            <>
              {request?.fromMap && (
                <p className="ug-status" role="status">
                  {error || status}
                </p>
              )}
              {retryAtTop && more}
              <UniverseList
                groups={clusters}
                selected={selected}
                route={route}
                dateCount={dateCount}
              />
            </>
          ) : (
            <>
              <UniverseMap
                layout={layout}
                lane={lane}
                mobile={mobile}
                route={route}
                cover={cover}
                selected={selected}
                select={(item) => change({ selection: item.id })}
              />
              {mobile && filters}
              <div className="ug-side">
                {selected && (
                  <UniversePreview
                    item={selected}
                    route={route}
                    requested={!!external}
                    embed={embed}
                  />
                )}
                {!mobile && (
                  <Alternatives
                    route={route}
                    topics={topics}
                    dates={dates}
                    selected={selected}
                  />
                )}
              </div>
            </>
          )}
          <div className="ug-footer">
            {!list && !mobile && (
              <div className="ug-key" aria-hidden="true">
                <span>本文のリンク先</span>
                <span>日付・曜日</span>
                <span>選択中</span>
              </div>
            )}
            {!request?.fromMap && (
              <p className="ug-status" role="status">
                {error || status}
              </p>
            )}
            {!retryAtTop && more}
            {!more && !loading && omitted > 0 && (
              <button
                type="button"
                className="ug-more"
                onClick={() => {
                  change({ list: true });
                  focusList();
                }}
              >
                ほか{omitted}件を一覧で見る
                <span aria-hidden="true">→</span>
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
