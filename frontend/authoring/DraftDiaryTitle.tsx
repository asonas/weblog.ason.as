import { useEffect, useLayoutEffect, useRef } from "react";
import { AuthoringIcon } from "./AuthoringIcon";
import type { DraftSession } from "./draftSession";

export type HeadingEdit = {
  value: string;
  base: string;
  problem?: string;
  composing?: boolean;
};

function headingProblem(value: string) {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.replaceAll("\t", "")))
    return "日記のタイトルは1行の文字列で指定してください。";
  if (new TextEncoder().encode(value.trim()).length > 4096)
    return "タイトルを4,096バイト以内にしてください。";
}

export function DraftDiaryTitle({
  session,
  edit,
  onEdit,
}: {
  session: DraftSession;
  edit?: HeadingEdit;
  onEdit: (edit?: HeadingEdit, focusBody?: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const editing = !!edit;
  const day = session.metadata.page_date || session.metadata.title;
  const heading = session.metadata.diary_heading;
  const pending = !!edit?.problem || !!edit?.composing;
  // A synced change can arrive while the field is still focused.
  const currentEdit = pending || edit?.base === heading ? edit : undefined;
  const conflict = session.metadataConflicts.some(
    ({ field }) => field === "diary_heading",
  );

  useLayoutEffect(() => {
    composing.current = false;
    if (editing) input.current?.focus({ preventScroll: true });
  }, [editing]);

  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  function update(value: string) {
    const base = currentEdit?.base ?? heading;
    const problem = headingProblem(value);
    if (composing.current || problem) {
      onEdit({ base, value, problem, composing: composing.current });
      return;
    }
    // Keep spaces in the input, but compare against our last normalized edit
    // so only changes from another tab or device trigger a conflict.
    session.commitDiaryHeading(base, value);
    onEdit({ base: value.trim(), value });
  }

  return (
    <fieldset
      className="draft-diary-title"
      aria-label="日記のタイトル"
      data-compact={!!heading || editing}
      onBlur={(event) => {
        if (!pending && !event.currentTarget.contains(event.relatedTarget))
          onEdit();
      }}
      onKeyDown={(event) => {
        if (
          !editing ||
          composing.current ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        if (
          event.key === "Escape" ||
          (event.key === "Enter" && event.target === input.current && !pending)
        ) {
          event.preventDefault();
          onEdit(undefined, true);
        }
      }}
    >
      <div className="draft-diary-title__row">
        <time dateTime={day}>
          <AuthoringIcon name="calendar" />
          {day}
        </time>
        {edit || heading ? (
          <div className="draft-diary-title__field">
            <input
              ref={input}
              aria-label="日記のタイトル（任意）"
              placeholder="日記のタイトル（任意）"
              value={currentEdit?.value ?? heading}
              disabled={session.isPublishing || conflict}
              aria-invalid={!!edit?.problem}
              onFocus={() => {
                if (!edit) onEdit({ base: heading, value: heading });
              }}
              onChange={(event) => update(event.currentTarget.value)}
              onCompositionStart={(event) => {
                composing.current = true;
                update(event.currentTarget.value);
              }}
              onCompositionEnd={(event) => {
                composing.current = false;
                update(event.currentTarget.value);
              }}
            />
            <button
              type="button"
              aria-label="日記のタイトルをクリア"
              title="日記のタイトルをクリア"
              disabled={session.isPublishing || conflict}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                session.commitDiaryHeading(currentEdit?.base ?? heading, "");
                onEdit(undefined, true);
              }}
            >
              <AuthoringIcon name="close" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={session.isPublishing || conflict}
            onClick={() => onEdit({ base: heading, value: heading })}
          >
            <AuthoringIcon name="plus" />
            タイトルをつける
          </button>
        )}
      </div>
      {edit?.problem && <p role="alert">{edit.problem}</p>}
    </fieldset>
  );
}
