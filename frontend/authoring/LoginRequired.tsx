// The server only follows a return_to that starts with a single "/".
export function loginHref(): string {
  const query = new URLSearchParams({
    return_to: window.location.pathname + window.location.search,
  });
  return `/api/auth/github?${query}`;
}

export function LoginRequired({ message }: { message: string }) {
  return (
    <div className="authoring-access">
      <p>{message}</p>
      <a href={loginHref()}>GitHubでログイン</a>
    </div>
  );
}

// Signed-out visitors get a successful answer from the session API, so a
// failure here means the state is unknown, not that the visitor is signed out.
export function AuthenticationUnchecked({ retry }: { retry: () => void }) {
  return (
    <div className="authoring-access">
      <p role="alert">
        ログイン状態を確認できません。通信を確認して、もう一度お試しください。
      </p>
      <button type="button" onClick={retry}>
        再試行
      </button>
    </div>
  );
}

// Thrown for a 401 so each screen can offer signing in again instead of a
// generic failure.
export class SessionExpiredError extends Error {
  constructor() {
    super("ログインの有効期限が切れています。");
  }
}

export function SessionExpired() {
  return (
    <p role="alert">
      ログインの有効期限が切れています。
      <a href={loginHref()}>ログインし直す</a>
    </p>
  );
}
