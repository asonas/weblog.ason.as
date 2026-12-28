import { useEffect, useRef, useState } from "react";
import { type AgentEdit, agentUpdateMessage } from "./agentEdits";
import type { DraftSession } from "./draftSession";

export function AgentUpdateNotice({
  session,
  articleId,
}: {
  session: DraftSession;
  articleId: string;
}) {
  const seen = useRef<number | undefined>(undefined);
  const [notice, setNotice] = useState<{
    sequence: number;
    message: string;
  } | null>(null);
  useEffect(() => {
    let active = true;
    const controllers: AbortController[] = [];
    const changed = () => {
      const sequence = session.agentUpdate;
      if (sequence === undefined || seen.current === sequence) return;
      seen.current = sequence;
      setNotice({ sequence, message: agentUpdateMessage() });
      const controller = new AbortController();
      controllers.push(controller);
      void fetch(
        `/api/authoring/agent-edits?article_id=${encodeURIComponent(articleId)}`,
        { signal: controller.signal, cache: "no-store" },
      )
        .then(async (response) => {
          if (!response.ok) throw new Error();
          return response.json() as Promise<{ agent_edits: AgentEdit[] }>;
        })
        .then(({ agent_edits }) => {
          if (active)
            setNotice((current) =>
              current?.sequence === sequence
                ? {
                    sequence,
                    message: agentUpdateMessage(
                      agent_edits.find(
                        (edit) => edit.version_after === sequence,
                      ),
                    ),
                  }
                : current,
            );
        })
        .catch(() => {});
    };
    changed();
    session.addEventListener("change", changed);
    return () => {
      active = false;
      for (const controller of controllers) controller.abort();
      session.removeEventListener("change", changed);
    };
  }, [session, articleId]);
  if (!notice) return null;
  return (
    <div className="draft-agent-update">
      <span role="status">{notice.message}</span>{" "}
      <a href="/authoring/agents">記録を見る</a>{" "}
      <button type="button" onClick={() => setNotice(null)}>
        閉じる
      </button>
    </div>
  );
}
