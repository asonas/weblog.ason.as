import { AuthoringIcon } from "./AuthoringIcon";
import type { DraftSession } from "./draftSession";

export function DraftTagInput({ session }: { session: DraftSession }) {
  const pieces = session.pieces;
  if (!pieces || session.metadata.page_type !== "date") return null;
  const tags = pieces.local.tags;
  const value = tags.join(", ");
  return (
    <div className="draft-editor__tag-field">
      <input
        className="draft-editor__tags"
        aria-label="タグ"
        title="タグを編集"
        placeholder="タグ"
        key={value}
        defaultValue={value}
        disabled={session.isPublishing}
        onBlur={(event) => {
          const input = event.currentTarget;
          if (input.value === value) return;
          session.setTags(input.value.split(/[,、]/));
          input.value = pieces.local.tags.join(", ");
        }}
      />
      <div className="draft-editor__tag-summary" aria-hidden="true">
        {tags.length ? tags.map((tag) => <span key={tag}>{tag}</span>) : "タグ"}
        <AuthoringIcon name="edit" />
      </div>
    </div>
  );
}

export function DraftPieceControls({ session }: { session: DraftSession }) {
  const pieces = session.pieces;
  if (!pieces) return null;
  if (!pieces.conflicts.length && !pieces.recovery.length) return null;
  return (
    <section className="draft-pieces" aria-label="日記のかけら">
      {pieces.conflicts.length > 0 && (
        <fieldset className="draft-editor__conflict">
          <legend>かけらの並び順・タグが別の画面で変更されています</legend>
          <p>
            この端末:{" "}
            {pieces.local.piece_ids
              .map(
                (id) =>
                  session.doc.getText(`piece:${id}`).toString().slice(0, 40) ||
                  "空のかけら",
              )
              .join(" → ")}{" "}
            / {pieces.local.tags.join("、")}
          </p>
          <p>
            別の編集:{" "}
            {pieces.conflicts[0].piece_ids
              .map(
                (id) =>
                  session.doc.getText(`piece:${id}`).toString().slice(0, 40) ||
                  "空のかけら",
              )
              .join(" → ")}{" "}
            / {pieces.conflicts[0].tags.join("、")}
          </p>
          <button
            type="button"
            onClick={() => session.resolveStructure("local")}
          >
            この端末の並び順・タグを使う
          </button>
          <button
            type="button"
            onClick={() => session.resolveStructure("remote")}
          >
            別の編集を使う
          </button>
        </fieldset>
      )}
      {pieces.recovery.map((id) => (
        <div key={id} className="draft-editor__conflict">
          <p>別の画面で削除されたかけらに、未送信の文章があります。</p>
          <pre>{session.doc.getText(`piece:${id}`).toString()}</pre>
          <button type="button" onClick={() => session.recoverPiece(id)}>
            新しいかけらとして残す
          </button>
        </div>
      ))}
    </section>
  );
}
