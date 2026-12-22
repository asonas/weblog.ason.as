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
  const selected =
    items.find((item) => item.id === view.selection) ??
    items.find((item) => item.via || item.kind === "incoming") ??
    items[0];
  const external =
    !list && selected?.kind === "external" && selected.id === view.selection
      ? selected.href
      : undefined;
  const embed = useExternalPreview(external);
  const lanes: [Lane, string][] = mobile
    ? [
        ["topics", "話題"],
        ["dates", "日付"],
        ["incoming", "リンク元"],
      ]
    : [
        ["all", "すべて"],
        ["topics", "話題で探す"],
        ["dates", "日付で探す"],
      ];
  if (!mobile && (lane === "incoming" || incoming.entries.length))
    lanes.push(["incoming", "リンク元"]);

  function change(next: Partial<UniverseView>) {
    const updated = { ...view, ...next };
    setView(updated);
    onViewChange?.(updated);
  }
  const toggle = () => change({ list: !list });
  const missing = !items.length;
  const noSources = missing && lane === "incoming";
  const status = loading ? "関連する記事を読み込んでいます…" : "";
  const empty = {
    all: hasMore
      ? "読み込んだ範囲に関連する記事はありません。"
      : "リンクはありません",
    topics: "本文に話題や外部サイトへのリンクはありません。",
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
      onClick={loadMore}
    >
      {error
        ? "もう一度読み込む"
        : noSources
          ? "続きを読み込む"
          : list && lane === "dates"
            ? "さらに日記を表示"
            : "さらに表示"}
      <span aria-hidden="true">＋</span>
    </button>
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
        <div>
          <h2 id={heading} tabIndex={-1}>
            この記事のつながり
          </h2>
          {!mobile && (
            <p>
              {list
                ? "タイトルや抜粋から記事を開けます。"
                : "写真を選ぶと記事の一部を読めます。話題や日付からもたどれます。"}
            </p>
          )}
        </div>
        <nav className="ug-lanes" aria-label="つながりの領域">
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
        <button type="button" className="ug-toggle" onClick={toggle}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {list ? (
              <>
                <circle cx="4" cy="6" r="2.5" />
                <circle cx="19" cy="7" r="2.5" />
                <circle cx="11" cy="17" r="3" />
                <path d="m5 8 4 6m4 1 5-6" />
              </>
            ) : (
              <path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5" />
            )}
          </svg>
          {list ? "関係図" : "一覧"}
        </button>
      </div>
      {lane === "dates" && dates.length > 0 && (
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
              <span>{group.hub?.label.replace(/^\d{4}年/, "")}</span>
            </button>
          ))}
        </nav>
      )}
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
          {list ? (
            <UniverseList groups={clusters} selected={selected} route={route} />
          ) : (
            <>
              <UniverseMap
                clusters={clusters}
                lane={lane}
                mobile={mobile}
                route={route}
                cover={cover}
                selected={selected}
                select={(item) => change({ selection: item.id })}
              />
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
                <span>共通の話題</span>
                <span>日付・曜日</span>
                <span>選択中の記事</span>
              </div>
            )}
            <p className="ug-status" role="status">
              {error || status}
            </p>
            {more}
          </div>
        </div>
      )}
    </section>
  );
}
