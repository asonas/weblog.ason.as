import type { DraftMetadata, LocalDraftSummary } from "./draftSession";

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
export type Row = Article & { local?: LocalDraftSummary; localOnly?: boolean };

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
  if (cursor === null && (!available || query === ""))
    for (const saved of local)
      if (!remoteIds.has(saved.id))
        rows.push({
          id: saved.id,
          metadata: saved.metadata,
          head: 0,
          updated_at: "",
          published_at: null,
          webmention_count: null,
          public_route: null,
          public_hash: null,
          state: available ? "draft" : "unknown",
          publication: null,
          local: saved,
          localOnly: true,
        });
  return rows.sort(
    (a, b) =>
      b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id),
  );
}
