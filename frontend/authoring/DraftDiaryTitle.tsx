import { useEffect, useLayoutEffect, useRef } from "react";
import { AuthoringIcon } from "./AuthoringIcon";
import type { DraftSession } from "./draftSession";

export type HeadingEdit = { original: string; value: string };

export function DraftDiaryTitle({
  session,
  edit,
  onEdit,
}: {
  session: DraftSession;
  edit?: HeadingEdit;
  onEdit: (edit?: HeadingEdit) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const editing = !!edit;
  const day = session.metadata.page_date || session.metadata.title;
  const heading = session.metadata.diary_heading;
  const tooLong =
    edit && new TextEncoder().encode(edit.value.trim()).length > 4096;
  const invalidLine =
    edit && /[\p{Cc}\p{Zl}\p{Zp}]/u.test(edit.value.replaceAll("\t", ""));
  const problem = invalidLine
    ? "日記のタイトルは1行の文字列で指定してください。"
    : tooLong
      ? "タイトルを4,096バイト以内にしてください。"
      : "";
  const conflict = session.metadataConflicts.some(
    ({ field }) => field === "diary_heading",
  );

  useLayoutEffect(() => {
    composing.current = false;
    if (editing) input.current?.focus({ preventScroll: true });
  }, [editing]);

  useEffect(() => {
    if (!edit || edit.value === edit.original) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edit]);

  function complete() {
    if (!edit || problem || composing.current) return;
    session.commitDiaryHeading(edit.original, edit.value);
    onEdit();
  }

  return (
    <fieldset
      className="draft-diary-title"
      aria-label="日記のタイトル"
      data-compact={!!heading || editing}
      onKeyDown={(event) => {
        if (
          !editing ||
          composing.current ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        if (event.key === "Escape") {
          event.preventDefault();
          onEdit();
        } else if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          complete();
        }
      }}
    >
      <div className="draft-diary-title__row">
        <time dateTime={day}>
          <AuthoringIcon name="calendar" />
          {day}
        </time>
        {edit ? (
          <>
            <button
              type="button"
              className="draft-diary-title__cancel"
              onClick={() => onEdit()}
            >
              キャンセル
            </button>
            <button type="button" disabled={!!problem} onClick={complete}>
              <AuthoringIcon name="check" />
              完了
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={session.isPublishing || conflict}
            onClick={() => onEdit({ original: heading, value: heading })}
          >
            <AuthoringIcon name={heading ? "edit" : "plus"} />
            {heading ? "タイトルを編集" : "タイトルをつける"}
          </button>
        )}
      </div>
      {edit ? (
        <>
          <div className="draft-diary-title__field">
            <input
              ref={input}
              aria-label="日記のタイトル（任意）"
              placeholder="日記のタイトル（任意）"
              value={edit.value}
              aria-invalid={!!problem}
              onChange={(event) =>
                onEdit({ ...edit, value: event.target.value })
              }
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
            />
            {edit.value && (
              <button
                type="button"
                aria-label="日記のタイトルをクリア"
                onClick={() => {
                  onEdit({ ...edit, value: "" });
                  input.current?.focus({ preventScroll: true });
                }}
              >
                <AuthoringIcon name="close" />
              </button>
            )}
          </div>
          {problem && <p role="alert">{problem}</p>}
        </>
      ) : (
        heading && <div className="draft-diary-title__value">{heading}</div>
      )}
    </fieldset>
  );
}
