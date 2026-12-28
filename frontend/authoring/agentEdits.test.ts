import assert from "node:assert/strict";
import test from "node:test";
import {
  type AgentEdit,
  agentArticle,
  agentBefore,
  agentUpdateMessage,
} from "./agentEdits";

const edit: AgentEdit = {
  id: "edit",
  agent_name: "Claude Code",
  tool: "update",
  article_id: "draft",
  article_title: "題名",
  version_before: 1,
  version_after: 2,
  created_at: new Date(2026, 11, 28, 14, 3).toISOString(),
};

test("agent notice includes time today, date on another day, and a fallback", () => {
  assert.equal(
    agentUpdateMessage(edit, new Date(2026, 11, 28, 16)),
    "Claude Code が 14:03 にこの下書きを更新しました。",
  );
  assert.equal(
    agentUpdateMessage(edit, new Date(2026, 11, 29)),
    "Claude Code が 12月28日 14:03 にこの下書きを更新しました。",
  );
  assert.equal(
    agentUpdateMessage(),
    "エージェントがこの下書きを更新しました。",
  );
});

test("deleted articles have no link; empty titles remain editable", () => {
  assert.deepEqual(agentArticle({ ...edit, article_title: null }), {
    title: "削除された記事",
    href: null,
  });
  assert.deepEqual(agentArticle({ ...edit, article_title: "" }), {
    title: "無題",
    href: "/draft-editor?id=draft",
  });
});

test("metadata-only edits do not claim that body backups have expired", () => {
  assert.deepEqual(
    agentBefore({ before: { title: "", tags: [] }, pieces: [] }),
    { title: "無題", tags: "タグなし", addedPieces: false, missing: false },
  );
  assert.equal(
    agentBefore({ before: { title: "前の題名" }, pieces: [] }).missing,
    false,
  );
  assert.equal(
    agentBefore({ before: { piece_ids: [] }, pieces: [] }).addedPieces,
    true,
  );
  assert.equal(
    agentBefore({
      before: { piece_ids: [], title: "前の題名", tags: [] },
      pieces: [{ piece_id: "one", body: "<script>literal</script>" }],
    }).addedPieces,
    true,
  );
  assert.equal(agentBefore({ before: {}, pieces: [] }).missing, true);
  assert.equal(
    agentBefore({ before: {}, pieces: [{ piece_id: "one", body: "" }] })
      .missing,
    false,
  );
});
