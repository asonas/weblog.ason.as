import { useEffect, useState } from "react";
import { SessionExpiredError } from "./LoginRequired";

type Status = "connected" | "reauthorization_required" | "disconnected";

// Shows whether the inbox can read the author's Bluesky posts and, when it
// cannot, starts the OAuth flow again. A status that cannot be read shows
// nothing: the column still works from the posts it already has.
export function BlueskyConnection({
  refreshKey,
  onError,
}: {
  refreshKey: number;
  onError: (cause: unknown) => void;
}) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-reads the status after a sync.
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/inbox/sources/bluesky/status", {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const result: { status?: string } = await response.json();
        if (
          result.status === "connected" ||
          result.status === "reauthorization_required" ||
          result.status === "disconnected"
        )
          setStatus(result.status);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [refreshKey]);

  async function connect() {
    setBusy(true);
    try {
      const csrfToken = document.documentElement.dataset.csrfToken;
      const response = await fetch("/api/inbox/sources/bluesky/connect", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        },
        body: "{}",
      });
      if (response.status === 401) throw new SessionExpiredError();
      const result: { authorization_url?: unknown } = response.ok
        ? await response.json()
        : {};
      const target =
        typeof result.authorization_url === "string"
          ? new URL(result.authorization_url)
          : null;
      if (target?.protocol !== "https:")
        throw new Error("Blueskyへの接続を開始できませんでした");
      window.location.assign(target.href);
    } catch (cause) {
      onError(cause);
      setBusy(false);
    }
  }

  if (!status) return null;
  return (
    <div className="draft-inbox__connection">
      {status === "connected" ? (
        <span>接続済み</span>
      ) : (
        <button type="button" disabled={busy} onClick={() => void connect()}>
          {status === "disconnected" ? "接続する" : "再接続する"}
          <span className="visually-hidden">
            {status === "disconnected"
              ? "（Blueskyは未接続です）"
              : "（Blueskyの認可が失効しています）"}
          </span>
        </button>
      )}
    </div>
  );
}
