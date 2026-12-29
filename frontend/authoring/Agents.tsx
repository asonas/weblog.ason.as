import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AgentEdit,
  type AgentEditDetail,
  agentArticle,
  agentBefore,
} from "./agentEdits";
import { DraftNavigation } from "./DraftNavigation";
import { SessionExpired, SessionExpiredError } from "./LoginRequired";
import "./authoringTheme.css";
import "./draftAdministration.css";
import "./agents.css";

type AgentToken = {
  id: string;
  name: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  status: "active" | "expired";
};
type EditsPage = { agent_edits: AgentEdit[]; cursor: string | null };
const endpoint = "/api/authoring/agent-tokens";
const mcpUrl = "https://weblog.ason.as/api/authoring/mcp";
const runbookUrl =
  "https://github.com/asonas/weblog.ason.as/blob/main/docs/runbooks/agent-drafts.md";
const dateLabel = (value: string) => new Date(value).toLocaleString("ja-JP");

async function check(response: Response) {
  if (response.status === 401) throw new SessionExpiredError();
  if (!response.ok)
    throw new Error("通信に失敗しました。もう一度お試しください。");
  return response;
}

function BeforeEdit({ detail }: { detail: AgentEditDetail }) {
  const display = agentBefore(detail);
  return (
    <div className="agents-before">
      {display.title !== null && <p>変更前の題名：{display.title}</p>}
      {display.tags !== null && <p>変更前のタグ：{display.tags}</p>}
      {display.addedPieces && <p>かけらが追加されました。</p>}
      {detail.pieces.map((piece) => (
        // biome-ignore lint/a11y/useSemanticElements: 本文の空白と改行を保持する。
        <pre
          key={piece.piece_id}
          role="group"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 長い本文をキーボードでスクロールするため。
          tabIndex={0}
          aria-label="変更前の本文"
        >
          {piece.body}
        </pre>
      ))}
      {display.missing && (
        <p>
          変更前の本文は、90日を過ぎたか、記事が削除されたため残っていません。
        </p>
      )}
    </div>
  );
}

export function Agents({ csrf }: { csrf: () => Promise<string> }) {
  const [tokens, setTokens] = useState<AgentToken[] | null>(null);
  const [edits, setEdits] = useState<AgentEdit[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [write, setWrite] = useState(true);
  const [days, setDays] = useState(90);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [listError, setListError] = useState("");
  const [editsError, setEditsError] = useState("");
  const [error, setError] = useState("");
  const [field, setField] = useState("");
  const [notice, setNotice] = useState("");
  const [expired, setExpired] = useState(false);
  const [loadingEdits, setLoadingEdits] = useState(false);
  const [details, setDetails] = useState<Record<string, AgentEditDetail>>({});
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({});
  const [detailLoading, setDetailLoading] = useState<Record<string, boolean>>(
    {},
  );
  const lifetime = useRef<AbortController | null>(null);
  const issuing = useRef(false);
  const editsRequest = useRef(false);
  const detailRequests = useRef(new Set<string>());
  const tokenHeading = useRef<HTMLHeadingElement>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const failed = useCallback(
    (reason: unknown, report: (message: string) => void, message: string) => {
      if (lifetime.current?.signal.aborted) return;
      if (reason instanceof SessionExpiredError) setExpired(true);
      else report(message);
    },
    [],
  );

  const loadTokens = useCallback(
    async (signal = lifetime.current?.signal) => {
      try {
        const response = await check(
          await fetch(endpoint, { signal, cache: "no-store" }),
        );
        const result: { agent_tokens: AgentToken[] } = await response.json();
        if (signal?.aborted) return;
        setTokens(result.agent_tokens);
        setListError("");
      } catch (reason) {
        failed(reason, setListError, "トークン一覧を取得できませんでした。");
      }
    },
    [failed],
  );

  const loadEdits = useCallback(
    async (next?: string, signal = lifetime.current?.signal) => {
      if (editsRequest.current) return;
      editsRequest.current = true;
      setLoadingEdits(true);
      try {
        const response = await check(
          await fetch(
            `/api/authoring/agent-edits${next ? `?cursor=${encodeURIComponent(next)}` : ""}`,
            { signal, cache: "no-store" },
          ),
        );
        const result: EditsPage = await response.json();
        if (signal?.aborted) return;
        setEdits((previous) =>
          next
            ? [
                ...(previous ?? []),
                ...result.agent_edits.filter(
                  (edit) => !previous?.some((item) => item.id === edit.id),
                ),
              ]
            : result.agent_edits,
        );
        setCursor(result.cursor);
        setEditsError("");
      } catch (reason) {
        failed(reason, setEditsError, "更新の記録を取得できませんでした。");
      } finally {
        editsRequest.current = false;
        if (!signal?.aborted) setLoadingEdits(false);
      }
    },
    [failed],
  );

  useEffect(() => {
    document.title = "エージェント · weblog.ason.as";
    const controller = new AbortController();
    lifetime.current = controller;
    void loadTokens(controller.signal);
    void loadEdits(undefined, controller.signal);
    return () => controller.abort();
  }, [loadTokens, loadEdits]);

  async function issue() {
    if (issuing.current) return;
    issuing.current = true;
    setBusy(true);
    setError("");
    setField("");
    setNotice("");
    setToken(null);
    let sent = false;
    try {
      const csrfToken = await csrf();
      sent = true;
      const response = await fetch(endpoint, {
        method: "POST",
        signal: lifetime.current?.signal,
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({
          name: name.trim(),
          scopes: write ? ["drafts:read", "drafts:write"] : ["drafts:read"],
          expires_in_days: days,
        }),
      });
      if (response.status === 422) {
        const problem: { error: string; field: string } = await response.json();
        setError(problem.error);
        setField(problem.field);
        return;
      }
      if (response.status >= 400 && response.status < 500) sent = false;
      await check(response);
      const result: { token: string } = await response.json();
      if (lifetime.current?.signal.aborted) return;
      setToken(result.token);
      setNotice("トークンを発行しました。");
      await loadTokens();
    } catch (reason) {
      failed(
        reason,
        setError,
        sent
          ? "発行できたか分かりません。一覧に同じ名前があれば、失効してからやり直してください。"
          : "トークンを発行できませんでした。",
      );
      if (sent) await loadTokens();
    } finally {
      issuing.current = false;
      if (!lifetime.current?.signal.aborted) setBusy(false);
    }
  }

  async function revoke(item: AgentToken) {
    if (
      revoking ||
      !window.confirm(
        `「${item.name}」を失効しますか？\nこのエージェントは、すぐに読み書きできなくなります。取り消せません。`,
      )
    )
      return;
    setRevoking(item.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `${endpoint}/${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          body: "{}",
          signal: lifetime.current?.signal,
          headers: {
            "X-CSRF-Token": await csrf(),
            "Content-Type": "application/json",
          },
        },
      );
      if (response.status !== 404) await check(response);
      if (lifetime.current?.signal.aborted) return;
      setTokens(
        (previous) => previous?.filter((entry) => entry.id !== item.id) ?? null,
      );
      setNotice(`${item.name} を失効しました。`);
      tokenHeading.current?.focus();
    } catch (reason) {
      failed(
        reason,
        setError,
        "失効できませんでした。もう一度お試しください。",
      );
    } finally {
      setRevoking(null);
    }
  }

  async function loadDetail(id: string) {
    if (detailRequests.current.has(id) || details[id]) return;
    detailRequests.current.add(id);
    setDetailLoading((previous) => ({ ...previous, [id]: true }));
    try {
      const response = await check(
        await fetch(`/api/authoring/agent-edits/${encodeURIComponent(id)}`, {
          signal: lifetime.current?.signal,
          cache: "no-store",
        }),
      );
      const detail: AgentEditDetail = await response.json();
      if (lifetime.current?.signal.aborted) return;
      setDetails((previous) => ({ ...previous, [id]: detail }));
      setDetailErrors((previous) => ({ ...previous, [id]: "" }));
    } catch (reason) {
      failed(
        reason,
        (message) =>
          setDetailErrors((previous) => ({ ...previous, [id]: message })),
        "変更前の記録を取得できませんでした。",
      );
    } finally {
      detailRequests.current.delete(id);
      setDetailLoading((previous) => ({ ...previous, [id]: false }));
    }
  }

  return (
    <div className="draft-admin agents">
      <DraftNavigation />
      <main className="draft-admin-ledger">
        <header className="draft-admin-heading">
          <h1>エージェント</h1>
          <p>
            MCPに対応したエージェントに、下書きの作成と更新を許可できます。公開はできません。
          </p>
        </header>
        <p role="status">{notice}</p>
        {expired && <SessionExpired />}
        {error && (
          <p id="agents-error" role="alert">
            {error}
          </p>
        )}
        <form
          className="agents-form"
          onSubmit={(event) => {
            event.preventDefault();
            void issue();
          }}
        >
          <label htmlFor="agent-name">名前</label>
          <input
            id="agent-name"
            required
            minLength={1}
            maxLength={80}
            placeholder="Claude Code"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={field === "name" || undefined}
            aria-describedby={field === "name" ? "agents-error" : undefined}
          />
          <fieldset
            aria-invalid={field === "scopes" || undefined}
            aria-describedby={field === "scopes" ? "agents-error" : undefined}
          >
            <legend>権限</legend>
            <label>
              <input
                type="radio"
                name="scopes"
                checked={write}
                onChange={() => setWrite(true)}
              />
              読み取りと書き込み
            </label>
            <label>
              <input
                type="radio"
                name="scopes"
                checked={!write}
                onChange={() => setWrite(false)}
              />
              読み取りだけ
            </label>
          </fieldset>
          <label htmlFor="agent-days">有効期間</label>
          <select
            id="agent-days"
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
            aria-invalid={field === "expires_in_days" || undefined}
            aria-describedby={
              field === "expires_in_days" ? "agents-error" : undefined
            }
          >
            {[30, 90, 180, 365].map((value) => (
              <option key={value} value={value}>
                {value}日
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="agents-primary"
            disabled={busy || !name.trim()}
          >
            {busy ? "発行中…" : "トークンを発行"}
          </button>
        </form>
        {token !== null && (
          <section className="agents-issued" aria-label="発行したトークン">
            <h2>エージェントを接続する</h2>
            <p>この値は今だけ表示されます。</p>
            <code className="agents-token">{token}</code>
            <div>
              <button
                type="button"
                onClick={() => {
                  void Promise.resolve()
                    .then(() => navigator.clipboard.writeText(token))
                    .then(
                      () => setNotice("トークンをコピーしました。"),
                      () =>
                        setNotice(
                          "コピーできませんでした。トークンを手で選んでコピーしてください。",
                        ),
                    );
                }}
              >
                トークンをコピー
              </button>
              <button
                type="button"
                onClick={() => {
                  setToken(null);
                  setNotice("");
                }}
              >
                閉じる
              </button>
            </div>
            <p>
              接続先：<code>{mcpUrl}</code>
            </p>
            <p>
              トークンをmacOSのKeychainに入れ、「OK」と出てから、エージェントに登録してください。コマンドは
              <a href={runbookUrl} target="_blank" rel="noreferrer">
                接続の手順書
              </a>
              にあります。
            </p>
          </section>
        )}
        <section aria-labelledby="agents-tokens">
          <h2 id="agents-tokens" ref={tokenHeading} tabIndex={-1}>
            トークンの一覧
          </h2>
          {listError && <p role="alert">{listError}</p>}
          <button type="button" onClick={() => void loadTokens()}>
            一覧を再読み込み
          </button>
          {tokens === null && !listError && (
            <p role="status">一覧を読み込んでいます…</p>
          )}
          {tokens?.length === 0 && <p>まだトークンはありません。</p>}
          <ul>
            {tokens?.map((item) => (
              <li key={item.id}>
                <h3>{item.name}</h3>
                {item.status === "expired" && <p>期限切れ</p>}
                <dl>
                  <div>
                    <dt>権限</dt>
                    <dd>
                      {item.scopes.includes("drafts:write")
                        ? "読み取りと書き込み"
                        : "読み取りだけ"}
                    </dd>
                  </div>
                  <div>
                    <dt>発行日</dt>
                    <dd>{dateLabel(item.created_at)}</dd>
                  </div>
                  <div>
                    <dt>有効期限</dt>
                    <dd>{dateLabel(item.expires_at)}</dd>
                  </div>
                  <div>
                    <dt>最終利用</dt>
                    <dd>
                      {item.last_used_at
                        ? dateLabel(item.last_used_at)
                        : "まだ利用されていません"}
                    </dd>
                  </div>
                </dl>
                <button
                  type="button"
                  className="agents-revoke"
                  disabled={revoking !== null}
                  aria-label={`${item.name}を失効`}
                  onClick={() => void revoke(item)}
                >
                  {revoking === item.id ? "失効中…" : "失効"}
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="agents-edits">
          <h2 id="agents-edits">更新の記録</h2>
          {editsError && <p role="alert">{editsError}</p>}
          <button
            type="button"
            disabled={loadingEdits}
            onClick={() => void loadEdits()}
          >
            記録を再読み込み
          </button>
          {loadingEdits && <p role="status">記録を読み込んでいます…</p>}
          {edits?.length === 0 && <p>まだ記録はありません。</p>}
          <ul>
            {edits?.map((edit) => {
              const article = agentArticle(edit);
              return (
                <li key={edit.id}>
                  <p>
                    <time dateTime={edit.created_at}>
                      {dateLabel(edit.created_at)}
                    </time>{" "}
                    {edit.agent_name}
                    {" · "}
                    {edit.tool === "create" ? "作成" : "更新"}
                    {" · "}
                    {article.href ? (
                      <a href={article.href}>{article.title}</a>
                    ) : (
                      article.title
                    )}
                  </p>
                  {edit.tool === "update" && (
                    <button
                      type="button"
                      disabled={detailLoading[edit.id]}
                      aria-expanded={Boolean(expanded[edit.id])}
                      onClick={() => {
                        setExpanded((previous) => ({
                          ...previous,
                          [edit.id]: !previous[edit.id],
                        }));
                        if (!expanded[edit.id]) void loadDetail(edit.id);
                      }}
                    >
                      {detailLoading[edit.id]
                        ? "読み込み中…"
                        : expanded[edit.id]
                          ? "変更前を閉じる"
                          : "変更前を見る"}
                    </button>
                  )}
                  {detailErrors[edit.id] && (
                    <p role="alert">{detailErrors[edit.id]}</p>
                  )}
                  {expanded[edit.id] && details[edit.id] && (
                    <BeforeEdit detail={details[edit.id]} />
                  )}
                </li>
              );
            })}
          </ul>
          {cursor && (
            <button
              type="button"
              disabled={loadingEdits}
              onClick={() => void loadEdits(cursor)}
            >
              さらに読み込む
            </button>
          )}
        </section>
      </main>
    </div>
  );
}
