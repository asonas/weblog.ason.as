import { useCallback, useEffect, useRef, useState } from "react";
import { AuthoringIcon } from "./AuthoringIcon";
import { type Article, buildRows, type Row, serverStatus } from "./articleRows";
import { DraftArticleMenu } from "./DraftArticleMenu";
import { DraftNavigation } from "./DraftNavigation";
import { DraftWebmentionStatus } from "./DraftWebmentionStatus";
import { localDiaryDate, requestedDiaryDate } from "./diaryDate";
import { storeDraftInitialBody } from "./draftInitialBody";
import {
  DraftSession,
  draftRoute,
  type LocalDraftSummary,
  readLocalDraftSummaries,
} from "./draftSession";
import { draftDisplayTitle } from "./draftTitle";
import { SessionExpired, SessionExpiredError } from "./LoginRequired";
import { PublicCacheUsage } from "./PublicCacheUsage";
import "./draftEditor.css";
import "./draftAdministration.css";
import "./authoringTheme.css";

const FILTERS = [
  ["all", "すべて"],
  ["draft", "下書き"],
  ["unpublished_changes", "未公開の変更あり"],
  ["public", "公開中"],
  ["attention", "要確認"],
] as const;
type Filter = (typeof FILTERS)[number][0];
const STATES = {
  draft: "下書き",
  public: "公開中",
  unpublished_changes: "未公開の変更あり",
  unknown: "状態を確認できません",
};
const STAGES: Record<string, string> = {
  html: "ページ",
  atom: "フィード",
  search: "検索",
  cache: "公開キャッシュ",
};
type ArticlePage = { articles: Article[]; cursor: string | null };
function needsAttention(row: Row) {
  return (
    row.state === "unknown" ||
    Boolean(row.state_error) ||
    row.publication?.status === "needs_attention" ||
    row.publication?.status === "superseded" ||
    row.publication?.stages.some((stage) =>
      ["needs_attention", "retry_wait"].includes(stage.status),
    )
  );
}
export function DraftAdministration({ csrf }: { csrf: () => Promise<string> }) {
  const [articles, setArticles] = useState<Article[]>([]);
  const [local, setLocal] = useState<LocalDraftSummary[]>([]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [localError, setLocalError] = useState("");
  const [busy, setBusy] = useState(false);
  const [webmentionRefresh, setWebmentionRefresh] = useState(0);
  const request = useRef<AbortController | null>(null);
  const loadedCount = useRef(0);
  const [dispatches, setDispatches] = useState<
    Record<string, { version: string; id: string }>
  >({});

  const load = useCallback(
    async (nextCursor: string | null = null, background = false) => {
      const isReload = nextCursor === null;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      if (!background) {
        if (isReload) {
          setLoading(true);
          setLoadingMore(false);
        } else setLoadingMore(true);
      }
      setError("");
      if (isReload && !background) setAvailable(false);
      if (isReload)
        void readLocalDraftSummaries()
          .then((value) => {
            if (!controller.signal.aborted) {
              setLocal(value);
              setLocalError("");
            }
          })
          .catch(() => {
            if (!controller.signal.aborted)
              setLocalError(
                "この端末の保存領域を読めません。サーバー上の記事のみ表示します。",
              );
          });
      try {
        let page: ArticlePage;
        const refreshed: Article[] = [];
        let pageCursor = nextCursor;
        do {
          const params = new URLSearchParams({ q: debouncedQuery });
          if (pageCursor) params.set("cursor", pageCursor);
          const response = await fetch(`/api/authoring/drafts?${params}`, {
            signal: controller.signal,
          });
          if (response.status === 401) throw new SessionExpiredError();
          if (!response.ok)
            throw new Error(
              "サーバーの記事一覧を取得できません。通信やログイン状態を確認してください。",
            );
          page = await response.json();
          refreshed.push(...page.articles);
          pageCursor = page.cursor;
        } while (
          background &&
          pageCursor &&
          refreshed.length < loadedCount.current
        );
        if (controller.signal.aborted) return;
        setArticles((current) => {
          const next = isReload ? refreshed : [...current, ...refreshed];
          loadedCount.current = next.length;
          return next;
        });
        setCursor(page.cursor);
        setAvailable(true);
        setSessionExpired(false);
      } catch (failure) {
        if (failure instanceof SessionExpiredError) {
          if (!controller.signal.aborted) setSessionExpired(true);
        } else if (!controller.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "一覧を取得できません。",
          );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [debouncedQuery],
  );
  const reload = useCallback(() => load(), [load]);
  useEffect(() => {
    document.title = "記事の管理 · weblog.ason.as";
  }, []);
  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timeout);
  }, [query]);
  useEffect(() => {
    void load();
    // Refresh quietly: keep the rows already loaded and the scroll position.
    const refresh = () => {
      void load(null, true);
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      request.current?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [load]);

  useEffect(() => {
    const pending = articles.filter(
      (row) =>
        row.publication?.status === "accepted" ||
        row.publication?.stages.some((stage) =>
          ["queued", "running", "retry_wait"].includes(stage.status),
        ),
    );
    if (
      (!pending.length && !Object.keys(dispatches).length) ||
      loading ||
      loadingMore ||
      busy
    )
      return;
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      let failureMessage = "";
      const finished: string[] = [];
      try {
        for (const [id, dispatch] of Object.entries(dispatches)) {
          const response = await fetch(
            `/api/authoring/drafts/${id}/publications/${dispatch.version}?dispatch_id=${encodeURIComponent(dispatch.id)}`,
            { signal: controller.signal },
          );
          if (!response.ok)
            throw new Error("公開処理の再試行結果を取得できません。");
          const job = await response.json();
          if (!["queued", "running"].includes(job.dispatch?.status)) {
            finished.push(id);
            if (job.dispatch?.status === "failed")
              failureMessage =
                "公開処理の起動に失敗しました。再試行してください。";
          }
        }
        for (const row of pending) {
          const cache = row.publication?.stages.find(
            (stage) => stage.stage === "cache",
          );
          if (
            cache?.status !== "retry_wait" ||
            (cache.next_attempt_at &&
              Date.parse(cache.next_attempt_at) > Date.now())
          )
            continue;
          const response = await fetch(
            `/api/authoring/drafts/${row.id}/publications/${row.publication?.id}/run`,
            {
              method: "POST",
              signal: controller.signal,
              headers: {
                "content-type": "application/json",
                "x-csrf-token": await csrf(),
              },
              body: "{}",
            },
          );
          if (!response.ok)
            throw new Error(
              "公開キャッシュの更新状況を確認できません。再試行してください。",
            );
        }
      } catch (failure) {
        failureMessage =
          failure instanceof Error
            ? failure.message
            : "公開結果を確認できません。";
      }
      if (controller.signal.aborted) return;
      await load(null, true);
      if (!controller.signal.aborted && finished.length)
        setDispatches((current) => {
          const next = { ...current };
          for (const id of finished)
            if (next[id]?.id === dispatches[id]?.id) delete next[id];
          return next;
        });
      if (!controller.signal.aborted && failureMessage)
        setError(failureMessage);
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 3000);
    };
    timer = window.setTimeout(refresh, 3000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [articles, busy, csrf, dispatches, load, loading, loadingMore]);

  const rows = buildRows({
    articles,
    local,
    cursor,
    available,
    query: debouncedQuery,
  });
  const matches = (row: Row, value: Filter) =>
    value === "all" ||
    (value === "attention"
      ? !(loading && row.localOnly) && needsAttention(row)
      : row.state === value);
  const visible = rows.filter(
    (row) =>
      matches(row, filter) &&
      [
        draftDisplayTitle(row.metadata),
        row.metadata.title,
        row.local?.pending ? draftDisplayTitle(row.local.metadata) : "",
        row.local?.metadata.title,
        row.public_route,
        draftRoute(row.local?.metadata || row.metadata),
        `${window.location.origin}/${row.public_route || draftRoute(row.metadata)}`,
        `${window.location.origin}/${encodeURIComponent(row.public_route || draftRoute(row.metadata))}`,
      ].some((value) =>
        value?.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
      ),
  );

  const create = useCallback(
    async (daily: boolean, date = localDiaryDate(new Date())) => {
      setBusy(true);
      setError("");
      try {
        const id = crypto.randomUUID();
        const response = await fetch(
          daily ? "/api/authoring/drafts/daily" : `/api/authoring/drafts/${id}`,
          {
            method: daily ? "POST" : "PUT",
            headers: {
              "content-type": "application/json",
              "x-csrf-token": await csrf(),
            },
            body: JSON.stringify(
              daily ? { date } : { protocol: 1, generation: 1 },
            ),
          },
        );
        if (!response.ok)
          throw new Error(
            "下書きを作成できません。オンライン状態で再試行してください。",
          );
        const created: { id: string; initial_body?: string } =
          await response.json();
        if (created.initial_body)
          storeDraftInitialBody(
            sessionStorage,
            created.id,
            created.initial_body,
          );
        window.location.assign(
          `/draft-editor?id=${encodeURIComponent(created.id)}`,
        );
      } catch (failure) {
        setError(
          failure instanceof Error ? failure.message : "作成できません。",
        );
        setBusy(false);
      }
    },
    [csrf],
  );
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("daily") !== "1") return;
    const date = requestedDiaryDate(url.searchParams.get("date"), new Date());
    url.searchParams.delete("daily");
    url.searchParams.delete("date");
    window.history.replaceState(null, "", url);
    void create(true, date);
  }, [create]);
  async function retry(row: Row) {
    if (!row.publication) return;
    const version = row.publication.id;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/authoring/drafts/${row.id}/publications/${row.publication.id}/run`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": await csrf(),
          },
          body: "{}",
        },
      );
      if (!response.ok)
        throw new Error(
          "公開処理を再試行できませんでした。保存済みの本文は保持されています。",
        );
      const job = await response.json();
      if (job.dispatch && ["queued", "running"].includes(job.dispatch.status))
        setDispatches((current) => ({
          ...current,
          [row.id]: { version, id: job.dispatch.id },
        }));
      await reload();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "再試行できません。",
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: Row) {
    if (busy || row.state !== "draft") return;
    const title = draftDisplayTitle(
      row.local?.pending ? row.local.metadata : row.metadata,
    );
    if (
      !window.confirm(
        `「${title}」の未公開の下書きを削除しますか？\nこの操作は取り消せません。端末の未送信の内容も削除されます。`,
      )
    )
      return;
    setBusy(true);
    setError("");
    let session: DraftSession | undefined;
    try {
      session = await DraftSession.open(row.id, csrf);
      await session.deleteDraft();
      await reload();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "下書きを削除できませんでした。",
      );
    } finally {
      session?.close();
      setBusy(false);
    }
  }

  return (
    <div className="draft-admin">
      <a className="draft-admin-skip" href="#draft-admin-ledger">
        記事一覧へ移動
      </a>
      <DraftNavigation />
      <section
        id="draft-admin-ledger"
        className="draft-admin-ledger"
        aria-label="記事一覧"
      >
        <header className="draft-admin-heading">
          <h1>記事の管理</h1>
        </header>
        <div className="draft-admin-tools">
          <label className="draft-admin-search-label">
            記事を検索
            <input
              className="draft-admin-search"
              type="search"
              aria-label="タイトルまたはURLで検索"
              placeholder="タイトルまたはURL"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={loading || busy}
            onClick={() => {
              void reload();
              setWebmentionRefresh((value) => value + 1);
            }}
          >
            <AuthoringIcon name="refresh" />
            再読み込み
          </button>
        </div>
        <nav className="draft-admin-filters" aria-label="記事の状態">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="draft-admin-count">
          <span role="status">
            {loading
              ? "記事を読み込み中…"
              : `${cursor && filter !== "all" ? "読み込み済みの記事のうち" : ""}${visible.length}件を表示${cursor ? "・続きあり" : ""}${available ? "" : "（取得済み分）"}`}
          </span>
        </div>
        {sessionExpired && <SessionExpired />}
        {error && <p role="alert">{error}</p>}
        {localError && <p role="alert">{localError}</p>}
        {!loading && !visible.length && (
          <p>
            {cursor
              ? "読み込み済みの記事には該当がありません。「さらに読み込む」で続きを確認できます。"
              : query
                ? "一致する記事はありません。"
                : "この状態の記事はありません。"}
          </p>
        )}
        <table className="draft-admin-table">
          <caption className="visually-hidden">
            記事の状態と承認済みWebmention、投稿日、最終更新日
          </caption>
          <thead>
            <tr>
              <th scope="col">記事タイトル</th>
              <th scope="col">
                <span className="visually-hidden">操作</span>
              </th>
              <th scope="col">ステータス</th>
              <th scope="col">公開処理</th>
              <th scope="col">
                Webmention
                <span className="draft-admin-column-note">承認済み</span>
              </th>
              <th scope="col">投稿日</th>
              <th scope="col">最終更新日</th>
              <th scope="col">
                <span className="visually-hidden">公開記事</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const working = row.local?.pending
                ? row.local.metadata
                : row.metadata;
              const title = draftDisplayTitle(working) || "無題";
              const editHref = `/draft-editor?id=${encodeURIComponent(row.id)}${row.state === "draft" ? "" : `&state=${row.state}`}`;
              const checking = loading && row.localOnly;
              const attention = !checking && needsAttention(row);
              const saveStatus = checking
                ? {
                    label: "確認中",
                    detail: "サーバーの保存状態を確認中",
                    tone: "checking",
                  }
                : serverStatus(row, available);
              const retryable =
                row.publication &&
                row.publication.status !== "superseded" &&
                (attention || row.publication.status === "accepted");
              return (
                <tr
                  key={row.id}
                  data-state={attention ? "attention" : row.state}
                >
                  <th scope="row" className="draft-admin-article">
                    <a className="draft-admin-title" href={editHref}>
                      {title}
                    </a>
                    <span className="draft-admin-route">
                      /{row.public_route || draftRoute(working)}
                    </span>
                  </th>
                  <td className="draft-admin-menu-cell">
                    <DraftArticleMenu
                      title={title}
                      editHref={editHref}
                      migrationRequired={
                        !row.localOnly && row.format === "legacy"
                      }
                      busy={busy}
                      onRetry={retryable ? () => void retry(row) : undefined}
                      onDelete={
                        row.state === "draft"
                          ? () => void remove(row)
                          : undefined
                      }
                    />
                  </td>
                  <td
                    className="draft-admin-status-cell"
                    data-label="ステータス"
                  >
                    <div className="draft-admin-row-status">
                      <span
                        className="draft-admin-state"
                        data-state={checking ? "checking" : row.state}
                      >
                        {STATES[row.state]}
                      </span>
                      <span
                        className="draft-admin-save-status"
                        role="img"
                        data-tone={saveStatus.tone}
                        aria-label={saveStatus.detail}
                        title={saveStatus.detail}
                      >
                        {saveStatus.tone === "saved" && (
                          <AuthoringIcon name="check" />
                        )}
                        {saveStatus.label}
                      </span>
                      {attention && (
                        <span
                          className="draft-admin-state"
                          data-state="attention"
                        >
                          要確認
                        </span>
                      )}
                    </div>
                    {row.state_error && (
                      <p className="draft-admin-row-error">{row.state_error}</p>
                    )}
                  </td>
                  <td
                    className="draft-admin-publication-cell"
                    data-label="公開処理"
                  >
                    {row.publication ? (
                      <div className="draft-admin-publication">
                        {row.publication.stages.length === 0 && (
                          <p>
                            {row.publication.status === "completed"
                              ? "詳細記録なし"
                              : row.publication.status === "superseded"
                                ? "失効済み"
                                : "処理中"}
                          </p>
                        )}
                        {row.publication.status === "superseded" && (
                          <p>
                            この公開処理は失効しました。エディタで内容を再確認してください。
                          </p>
                        )}
                        <ul className="draft-admin-stages">
                          {row.publication.stages.map((stage) => (
                            <li key={stage.stage} data-state={stage.status}>
                              <span>{STAGES[stage.stage] || stage.stage}</span>
                              {stage.status === "completed" && (
                                <span
                                  className="draft-admin-stage-check"
                                  role="img"
                                  aria-label="反映済み"
                                  title="反映済み"
                                >
                                  <AuthoringIcon name="check" />
                                </span>
                              )}
                              {stage.status === "completed"
                                ? null
                                : stage.status === "retry_wait"
                                  ? "再試行待ち"
                                  : stage.status === "needs_attention"
                                    ? "要確認"
                                    : stage.status === "superseded"
                                      ? "失効済み"
                                      : "処理中"}
                            </li>
                          ))}
                        </ul>
                        {row.publication.stages
                          .filter((stage) => stage.error)
                          .map((stage) => (
                            <p
                              className="draft-admin-row-error"
                              key={stage.stage}
                            >
                              {STAGES[stage.stage] || stage.stage}：
                              {stage.error}
                            </p>
                          ))}
                      </div>
                    ) : (
                      "—"
                    )}
                    {row.publication?.error && (
                      <p className="draft-admin-row-error">
                        {row.publication.error}
                      </p>
                    )}
                  </td>
                  <td
                    className="draft-admin-mentions"
                    data-label="Webmention（承認済み）"
                  >
                    {row.webmention_count ?? "—"}
                    {row.public_route && row.publication && (
                      <DraftWebmentionStatus
                        id={row.id}
                        refresh={webmentionRefresh}
                        csrf={csrf}
                        onSessionExpired={() => setSessionExpired(true)}
                      />
                    )}
                  </td>
                  <td className="draft-admin-date" data-label="投稿日">
                    <ArticleDate
                      value={row.published_at}
                      empty={row.localOnly ? "未確認" : "未公開"}
                    />
                  </td>
                  <td className="draft-admin-date" data-label="最終更新日">
                    <ArticleDate value={row.updated_at} empty="未保存" />
                  </td>
                  <td className="draft-admin-open">
                    {row.public_route && (
                      <a
                        className="draft-admin-icon"
                        href={`/${encodeURIComponent(row.public_route)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${title}の公開記事を開く（新しいタブ）`}
                        title="公開記事を開く（新しいタブ）"
                      >
                        <AuthoringIcon name="external" />
                      </a>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {cursor && (
          <button
            className="draft-admin-more"
            type="button"
            disabled={loadingMore || busy}
            onClick={() => void load(cursor)}
          >
            {loadingMore ? "読み込み中…" : "さらに読み込む"}
          </button>
        )}
        <PublicCacheUsage csrf={csrf} />
      </section>
    </div>
  );
}

function ArticleDate({
  value,
  empty,
}: {
  value: string | null;
  empty: string;
}) {
  if (!value) return <span>{empty}</span>;
  const date = new Date(value);
  return (
    <time dateTime={value}>
      <span>
        {date.toLocaleDateString("ja-JP", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        })}
      </span>
      <span>
        {date.toLocaleTimeString("ja-JP", {
          hour: "2-digit",
          minute: "2-digit",
        })}
      </span>
    </time>
  );
}
