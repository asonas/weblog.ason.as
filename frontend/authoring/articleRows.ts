import type { DraftMetadata, LocalDraftSummary } from "./draftSession";
import { draftDisplayTitle } from "./draftTitle";

export type Article = {
  format?: "legacy" | "pieces";
  id: string;
  head: number;
  metadata: DraftMetadata;
  updated_at: string;
  published_at: string | null;
  webmention_count: number | null;
  public_route: string | null;
  public_hash: string | null;
  state: "draft" | "public" | "unpublished_changes" | "unknown";
  state_error?: string;
  publication: {
    id: string;
    status: string;
    error?: string;
    stages: {
      stage: string;
      status: string;
      error?: string;
      next_attempt_at?: string | null;
    }[];
  } | null;
};
export type Row = Article & {
  local?: LocalDraftSummary;
  localOnly?: boolean;
};

// Merges the server's articles with this device's saved drafts, newest first.
export function buildRows({
  articles,
  local,
  cursor,
  available,
  query,
}: {
  articles: Article[];
  local: LocalDraftSummary[];
  cursor: string | null;
  available: boolean;
  query: string;
}): Row[] {
  const byId = new Map(local.map((row) => [row.id, row]));
  const rows: Row[] = articles.map((row) => ({
    ...row,
    state:
      row.public_hash && byId.get(row.id)?.pending
        ? byId.get(row.id)?.contentHash === row.public_hash
          ? "public"
          : "unpublished_changes"
        : row.state,
    local: byId.get(row.id),
  }));
  const remoteIds = new Set(articles.map((row) => row.id));
  // In the unfiltered ledger, acknowledged drafts appear on their real page.
  const partial = available && cursor !== null;
  const filtered = available && query !== "";
  const needle = query.toLocaleLowerCase();
  for (const saved of local) {
    if (remoteIds.has(saved.id)) continue;
    // A server-side search cannot see a heading this device has not sent.
    // It also cannot prove that an omitted article is unpublished.
    if (filtered) {
      if (!saved.pending) continue;
      const terms = [
        draftDisplayTitle(saved.metadata),
        `/${saved.metadata.title}`,
      ];
      if (!terms.some((term) => term.toLocaleLowerCase().includes(needle)))
        continue;
    } else if (partial && (!saved.pending || saved.cursor !== 0)) continue;
    rows.push({
      id: saved.id,
      metadata: saved.metadata,
      head: 0,
      updated_at: "",
      published_at: null,
      webmention_count: null,
      public_route: null,
      public_hash: null,
      state: available && !filtered ? "draft" : "unknown",
      publication: null,
      local: saved,
      localOnly: true,
    });
  }
  // Device-only rows have no server time; keep them in view above the rest.
  return rows.sort(
    (a, b) =>
      Number(Boolean(b.localOnly)) - Number(Boolean(a.localOnly)) ||
      b.updated_at.localeCompare(a.updated_at) ||
      a.id.localeCompare(b.id),
  );
}

export function serverStatus(row: Row, available: boolean) {
  if (row.localOnly && (!available || row.state === "draft"))
    return available
      ? { label: "端末のみ", detail: "サーバー未保存", tone: "pending" }
      : {
          label: "保存未確認",
          detail: "サーバー保存を未確認",
          tone: "unknown",
        };
  if (row.local?.pending)
    return {
      label: "未送信あり",
      detail: "端末に未送信の変更あり",
      tone: "pending",
    };
  if (row.local && row.local.cursor < row.head)
    return {
      label: "更新あり",
      detail: "サーバーに新しい変更あり",
      tone: "pending",
    };
  return { label: "保存済み", detail: "サーバーに保存済み", tone: "saved" };
}
