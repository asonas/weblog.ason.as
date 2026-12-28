export type AgentEdit = {
  id: string;
  agent_name: string;
  tool: "create" | "update";
  article_id: string;
  article_title: string | null;
  version_before: number;
  version_after: number;
  created_at: string;
};

export type AgentEditDetail = AgentEdit & {
  before: { title?: string; tags?: string[]; piece_ids?: string[] };
  pieces: { piece_id: string; body: string }[];
};

export function agentArticle(
  edit: Pick<AgentEdit, "article_id" | "article_title">,
) {
  return {
    title:
      edit.article_title === null
        ? "削除された記事"
        : edit.article_title || "無題",
    href:
      edit.article_title === null
        ? null
        : `/draft-editor?id=${encodeURIComponent(edit.article_id)}`,
  };
}

export function agentBefore(
  detail: Pick<AgentEditDetail, "before" | "pieces">,
) {
  const { before, pieces } = detail;
  return {
    title: before.title === undefined ? null : before.title || "無題",
    tags:
      before.tags === undefined ? null : before.tags.join("、") || "タグなし",
    addedPieces: before.piece_ids !== undefined,
    missing: Object.keys(before).length === 0 && pieces.length === 0,
  };
}

export function agentUpdateSequence(
  current: number | undefined,
  update: { sequence: number; update_id?: string },
) {
  return update.update_id?.startsWith("agent-")
    ? Math.max(current ?? 0, update.sequence)
    : current;
}

export function agentUpdateMessage(edit?: AgentEdit, now = new Date()) {
  if (!edit) return "エージェントがこの下書きを更新しました。";
  const date = new Date(edit.created_at);
  const today = date.toDateString() === now.toDateString();
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return `${edit.agent_name} が ${today ? "" : `${date.getMonth() + 1}月${date.getDate()}日 `}${time} にこの下書きを更新しました。`;
}
