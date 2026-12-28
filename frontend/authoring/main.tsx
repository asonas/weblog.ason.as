import type { ReactNode, RefObject } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { CardHome, type HomePage } from "./CardHome";
import { DraftAdministration } from "./DraftAdministration";
import { DraftEditor } from "./DraftEditor";
import { DesignSystemPage } from "./designSystem";
import { resolveDraftRoute } from "./draftRoute";
import { HomeCardsSkeleton } from "./HomeCards";
import { HomeTags } from "./HomeTags";
import { AuthenticationUnchecked, LoginRequired } from "./LoginRequired";
import { MobileDevices } from "./MobileDevices";
import { SearchPage, SiteSearch } from "./search";
import { WebmentionModerationPage } from "./webmentions";
import "./homeLoading.css";
import "./styles.css";
import "./universeGraph.css";
// Agents also imports authoringTheme.css. Loading it first would put the theme
// before draftEditor.css, whose colors the theme overrides.
import { Agents } from "./Agents";

type AuthState = {
  authenticated: boolean;
  authentication_required: boolean;
  can_edit: boolean;
  login: string | null;
  csrf_token: string;
  draft_authoring?: boolean;
  piece_authoring?: boolean;
};

const DEFAULT_AUTH_STATE: AuthState = {
  authenticated: false,
  authentication_required: true,
  can_edit: false,
  login: null,
  csrf_token: "",
};

async function setupAuthentication(): Promise<AuthState> {
  const auth = await fetchBootstrap<AuthState>("/api/auth/session", {
    timeoutMs: null,
  });
  document.documentElement.dataset.canEdit = String(auth.can_edit);
  document.documentElement.dataset.csrfToken = auth.csrf_token;
  const articleManagement = document.querySelector<HTMLElement>(
    "#authoring-articles-action",
  );
  if (articleManagement) articleManagement.hidden = !auth.can_edit;

  document
    .querySelectorAll<HTMLElement>("#new-page-action, #daily-page-action")
    .forEach((action) => {
      action.hidden = !auth.can_edit;
      if (action instanceof HTMLAnchorElement)
        action.href =
          action.id === "daily-page-action"
            ? "/authoring/articles?daily=1"
            : "/draft-editor";
    });
  const webmentionsAction = document.querySelector<HTMLElement>(
    "#webmentions-action",
  );
  if (webmentionsAction) webmentionsAction.hidden = !auth.can_edit;
  return auth;
}

function setupPublicHeader() {
  const update = () => {
    document.documentElement.dataset.headerScrolled = String(
      window.scrollY > 8,
    );
  };
  update();
  window.addEventListener("scroll", update, { passive: true });
}

document.documentElement.dataset.universe = "on";
setupPublicHeader();

type HomeBootstrap = {
  mode: "home";
  tags?: string[];
  pages: HomePage[];
  newer_cursor?: string | null;
  older_cursor?: string | null;
  has_newer?: boolean;
  has_older?: boolean;
  archive?: Array<{
    year: number;
    months: number[];
  }>;
};

export function HeaderSearch() {
  const navigation = document.querySelector<HTMLElement>(
    ".site-header .header-nav",
  );
  return navigation ? createPortal(<SiteSearch />, navigation) : null;
}

declare const __DEPLOYMENT_ENVIRONMENT__: string;

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const PUBLIC_LOAD_ERROR =
  "読み込めませんでした。時間をおいて、もう一度お試しください。";

// The detail only helps whoever runs the dev server; readers get one fixed sentence.
// import.meta.env does not exist when the tests load this module in Node.
function loadError(detail: string) {
  return new Error(import.meta.env?.DEV ? detail : PUBLIC_LOAD_ERROR);
}

export async function fetchBootstrap<T>(
  url: string,
  { timeoutMs = 10_000 }: { timeoutMs?: number | null } = {},
): Promise<T> {
  // The signal also covers reading the body, so a stalled response ends the wait too.
  const signal =
    timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs);
  let response: Response;
  let responseText: string;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal,
    });
    responseText = await response.text();
  } catch (_error) {
    throw loadError(
      "APIに接続できません。Sinatraを127.0.0.1:8000で起動してください",
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(responseText);
  } catch (_error) {
    throw loadError(
      `APIからJSONではない応答が返されました（HTTP ${response.status}）`,
    );
  }

  if (!response.ok) {
    const result = isJsonObject(raw) ? raw : {};
    throw loadError(
      typeof result.error === "string"
        ? result.error
        : "ページを読み込めませんでした",
    );
  }

  return raw as T;
}

function isHomeRoute(): boolean {
  return window.location.pathname === "/";
}

// SiteSearch lives in a DOM host of its own so it survives the swap between the
// loading, error and loaded home screens; each screen only moves the host into its header.
type SearchDock = { host: HTMLElement; hadFocus: boolean };
const SearchDockContext = createContext<SearchDock | null>(null);

function createSearchDock(): SearchDock {
  const host = document.createElement("div");
  host.style.display = "contents";
  return { host, hadFocus: false };
}

export function HomeLoading() {
  return (
    <div className="home-loading card-home cover-journal" aria-busy="true">
      <p className="home-loading__status" role="status">
        記事を読み込んでいます
      </p>
      <div className="cover-journal__hero" data-has-cover="false">
        <HeaderDock />
        <div className="cover-journal__lead" aria-hidden="true">
          <strong className="home-loading__hero-title">
            <span className="home-loading__shimmer" />
            <span className="home-loading__shimmer" />
          </strong>
          <small className="home-loading__hero-excerpt">
            <span className="home-loading__shimmer" />
            <span className="home-loading__shimmer" />
          </small>
        </div>
      </div>
      <HomeTags />
      <section className="card-home__content" aria-hidden="true">
        <HomeCardsSkeleton />
      </section>
    </div>
  );
}

export function App({
  initialBootstrap,
  auth,
}: {
  initialBootstrap?: HomeBootstrap;
  auth: AuthState;
}) {
  const [bootstrap, setBootstrap] = useState<HomeBootstrap | null>(
    initialBootstrap || null,
  );
  const [error, setError] = useState<string | null>(null);
  const [requestVersion, setRequestVersion] = useState(0);
  const [searchDock] = useState(() =>
    isHomeRoute() ? createSearchDock() : null,
  );

  useEffect(() => {
    if (initialBootstrap) return;
    void requestVersion;

    let active = true;
    void fetchBootstrap<HomeBootstrap>("/api/pages")
      .then((nextBootstrap) => {
        if (active) setBootstrap(nextBootstrap);
      })
      .catch((reason: unknown) => {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : "ページを読み込めませんでした",
          );
      });

    return () => {
      active = false;
    };
  }, [initialBootstrap, requestVersion]);

  const retry = () => {
    setError(null);
    setBootstrap(null);
    setRequestVersion((version) => version + 1);
  };
  let content: ReactNode;
  if (error) {
    content = isHomeRoute() ? (
      <div className="home-loading home-error card-home cover-journal">
        <div className="cover-journal__hero" data-has-cover="false">
          <HeaderDock />
          <div className="cover-journal__lead">
            <strong>記事を読み込めませんでした</strong>
            <small role="alert">{error}</small>
            <button type="button" onClick={retry}>
              再読み込み
            </button>
          </div>
        </div>
      </div>
    ) : (
      <>
        <p role="alert">{error}</p>
        <button type="button" onClick={retry}>
          再読み込み
        </button>
      </>
    );
  } else if (!bootstrap) {
    content = isHomeRoute() ? (
      <HomeLoading />
    ) : (
      <p className="loading-state" role="status">
        記事を読み込んでいます
      </p>
    );
  } else {
    content = <Home bootstrap={bootstrap} auth={auth} />;
  }
  return (
    <SearchDockContext.Provider value={searchDock}>
      {searchDock && createPortal(<SiteSearch />, searchDock.host)}
      {content}
    </SearchDockContext.Provider>
  );
}

function RootApp({
  initialBootstrap,
  initialAuth,
}: {
  initialBootstrap?: HomeBootstrap;
  initialAuth: AuthState;
}) {
  const [auth, setAuth] = useState(initialAuth);
  const [authenticationPending, setAuthenticationPending] = useState(
    __DEPLOYMENT_ENVIRONMENT__ === "production",
  );
  const [authenticationFailed, setAuthenticationFailed] = useState(false);
  const [isLocalDraft, setIsLocalDraft] = useState(false);
  const authenticate = useRef(() => {});
  const authentication = useRef(Promise.resolve(initialAuth));
  const draftCsrf = useCallback(
    async () => (await authentication.current).csrf_token,
    [],
  );

  useEffect(() => {
    let active = true;
    authenticate.current = () => {
      authentication.current = setupAuthentication();
      void authentication.current
        .then((nextAuth) => {
          if (active) {
            setAuth(nextAuth);
            setAuthenticationFailed(false);
            setAuthenticationPending(false);
            if (nextAuth.can_edit) window.dispatchEvent(new Event("focus"));
          }
        })
        .catch(() => {
          document.documentElement.dataset.canEdit = "false";
          if (active) {
            setAuthenticationFailed(true);
            setAuthenticationPending(false);
            if (
              !navigator.onLine &&
              (new URLSearchParams(location.search).has("id") ||
                location.pathname === "/authoring/articles")
            )
              setIsLocalDraft(true);
          }
        });
    };
    const check = () => authenticate.current();
    check();
    window.addEventListener("online", check);

    return () => {
      active = false;
      window.removeEventListener("online", check);
    };
  }, []);
  const accessDenied = (message: string) =>
    authenticationFailed ? (
      <AuthenticationUnchecked
        retry={() => {
          setAuthenticationFailed(false);
          setAuthenticationPending(true);
          authenticate.current();
        }}
      />
    ) : (
      <LoginRequired message={message} />
    );

  if (window.location.pathname === "/search") {
    return <SearchPage />;
  }
  const draftRoute = resolveDraftRoute(window.location.pathname, {
    deploymentEnvironment: __DEPLOYMENT_ENVIRONMENT__,
    authenticationPending,
    draftAuthoring: Boolean(auth.draft_authoring),
    localDraft: isLocalDraft,
  });
  if (draftRoute?.kind === "administration") {
    if (draftRoute.state === "pending")
      return <p className="loading-state">記事を読み込んでいます</p>;
    if (draftRoute.state === "unavailable")
      return accessDenied("記事を管理するにはログインしてください。");
    return auth.can_edit || isLocalDraft ? (
      <DraftAdministration csrf={draftCsrf} />
    ) : (
      accessDenied("記事を管理するにはログインしてください。")
    );
  }
  if (draftRoute?.kind === "editor") {
    if (draftRoute.state === "pending")
      return <p className="loading-state">下書きを読み込んでいます</p>;
    if (draftRoute.state === "unavailable")
      return accessDenied("下書きを編集するにはログインしてください。");
    return auth.can_edit || isLocalDraft ? (
      <>
        <HeaderSearch />
        <DraftEditor
          csrf={draftCsrf}
          piecesEnabled={auth.piece_authoring === true}
        />
      </>
    ) : (
      accessDenied("下書きを編集するにはログインしてください。")
    );
  }
  if (window.location.pathname === "/authoring/webmentions") {
    if (authenticationPending)
      return <p role="status">ログイン状態を確認しています…</p>;
    if (!auth.can_edit && authenticationFailed)
      return accessDenied("Webmentionを確認するにはログインしてください。");
    return <WebmentionModerationPage canEdit={auth.can_edit} />;
  }
  if (window.location.pathname === "/authoring/agents") {
    if (authenticationPending)
      return <p role="status">ログイン状態を確認しています…</p>;
    return auth.can_edit ? (
      <Agents csrf={draftCsrf} />
    ) : (
      accessDenied("エージェントを管理するにはログインしてください。")
    );
  }
  if (window.location.pathname === "/authoring/devices") {
    if (authenticationPending)
      return <p role="status">ログイン状態を確認しています…</p>;
    return auth.can_edit ? (
      <MobileDevices csrf={draftCsrf} />
    ) : (
      accessDenied("端末を管理するにはログインしてください。")
    );
  }
  return <App initialBootstrap={initialBootstrap} auth={auth} />;
}

function GitHubAuthentication({ auth }: { auth: AuthState }) {
  if (!auth.authentication_required) return null;

  const icon = (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 .7a11.5 11.5 0 0 0-3.64 22.41c.58.11.79-.25.79-.56v-2.23c-3.22.7-3.9-1.37-3.9-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.72 1.27 3.38.97.1-.75.4-1.27.74-1.56-2.57-.29-5.27-1.29-5.27-5.68 0-1.26.45-2.28 1.2-3.09-.12-.29-.52-1.47.11-3.05 0 0 .98-.31 3.16 1.18A11 11 0 0 1 12 6.12c.98 0 1.95.13 2.86.39 2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.76.11 3.05.75.81 1.2 1.83 1.2 3.09 0 4.4-2.71 5.38-5.29 5.67.42.36.79 1.06.79 2.14v3.27c0 .31.21.68.8.56A11.5 11.5 0 0 0 12 .7Z" />
    </svg>
  );

  if (auth.authenticated) {
    return (
      <form className="home-auth" action="/api/auth/logout" method="post">
        <input type="hidden" name="csrf_token" value={auth.csrf_token} />
        <button
          type="submit"
          aria-label={`${auth.login || "GitHub"}からログアウト`}
          title="GitHubからログアウト"
        >
          {icon}
        </button>
      </form>
    );
  }

  const query = new URLSearchParams({
    return_to: window.location.pathname + window.location.search,
  });
  return (
    <div className="home-auth">
      <a
        href={`/api/auth/github?${query}`}
        aria-label="GitHubでログイン"
        title="GitHubでログイン"
      >
        {icon}
      </a>
    </div>
  );
}

function HeaderDock() {
  const actionsDockRef = useRef<HTMLDivElement | null>(null);
  const searchSlotRef = useRef<HTMLDivElement | null>(null);
  const searchDock = useContext(SearchDockContext);

  useLayoutEffect(() => {
    const slot = searchSlotRef.current;
    if (!slot || !searchDock) return;
    slot.append(searchDock.host);
    if (searchDock.hadFocus) {
      searchDock.hadFocus = false;
      searchDock.host
        .querySelector<HTMLInputElement>("input")
        ?.focus({ preventScroll: true });
    }
    return () => {
      // Moving the host blurs the field, so remember whether the reader was typing.
      searchDock.hadFocus = searchDock.host.contains(document.activeElement);
    };
  }, [searchDock]);

  useEffect(() => {
    const dock = actionsDockRef.current;
    const header = document.querySelector<HTMLElement>(".site-header");
    const navigation = header?.querySelector<HTMLElement>(".header-nav");
    const actions = navigation?.querySelector<HTMLElement>(".header-actions");
    if (!dock || !header || !navigation || !actions) return;

    dock.append(actions);
    header.hidden = true;
    return () => {
      navigation.append(actions);
      header.hidden = false;
    };
  }, []);

  return (
    <div className="atlas-header">
      <h1>
        <a href="/">weblog.ason.as</a>
      </h1>
      <div className="atlas-header__actions" ref={actionsDockRef}>
        <a
          className="card-home__about"
          href="/about"
          aria-label="このサイトについて"
          title="このサイトについて"
        >
          <span className="visually-hidden">このサイトについて</span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0ZM12 8v.01M12 12L12 16" />
          </svg>
        </a>
      </div>
      <div className="atlas-header__search" ref={searchSlotRef}>
        {!searchDock && <SiteSearch />}
      </div>
    </div>
  );
}

export function CoverJournalHome({
  initialWindow,
  tags,
  tagsStatus,
  onRetryTags,
  tagsRetrying,
  archive,
  archiveError,
  onRetryArchive,
  archiveRef,
  auth,
}: {
  initialWindow: Pick<HomeBootstrap, "pages">;
  tags: string[];
  tagsStatus?: "loading" | "ready" | "error";
  onRetryTags?: () => void;
  tagsRetrying?: boolean;
  archive: NonNullable<HomeBootstrap["archive"]>;
  archiveError?: boolean;
  onRetryArchive?: () => void;
  archiveRef: RefObject<HTMLDivElement | null>;
  auth: AuthState;
}) {
  return (
    <CardHome
      initialPages={initialWindow.pages}
      tags={tags}
      tagsStatus={tagsStatus}
      onRetryTags={onRetryTags}
      tagsRetrying={tagsRetrying}
      archive={archive}
      archiveError={archiveError}
      onRetryArchive={onRetryArchive}
      archiveRef={archiveRef}
      header={<HeaderDock />}
      authentication={<GitHubAuthentication auth={auth} />}
    />
  );
}

function Home({
  bootstrap,
  auth,
}: {
  bootstrap: HomeBootstrap;
  auth: AuthState;
}) {
  const [tags, setTags] = useState(bootstrap.tags ?? []);
  const [tagsStatus, setTagsStatus] = useState<"loading" | "ready" | "error">(
    bootstrap.tags ? "ready" : "loading",
  );
  const [tagsRetrying, setTagsRetrying] = useState(false);
  const [archive, setArchive] = useState(bootstrap.archive ?? []);
  const [archiveError, setArchiveError] = useState(false);
  const archiveRef = useRef<HTMLDivElement | null>(null);

  const loadTags = useCallback(() => {
    void fetchBootstrap<{ tags: string[] }>("/api/tags")
      .then((response) => {
        setTags(response.tags);
        setTagsStatus("ready");
      })
      // The list is already on screen by now, so a retry keeps the "error" status.
      .catch(() => setTagsStatus("error"))
      .finally(() => setTagsRetrying(false));
  }, []);
  const loadArchive = useCallback(() => {
    setArchiveError(false);
    void fetchBootstrap<{ archive: NonNullable<HomeBootstrap["archive"]> }>(
      "/api/archive",
    )
      .then((response) => setArchive(response.archive))
      .catch(() => setArchiveError(true));
  }, []);

  useEffect(loadTags, [loadTags]);

  useEffect(() => {
    const target = archiveRef.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        loadArchive();
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [loadArchive]);

  return (
    <div className="home-layout">
      <CoverJournalHome
        initialWindow={bootstrap}
        tags={tags}
        tagsStatus={tagsStatus}
        onRetryTags={() => {
          setTagsRetrying(true);
          loadTags();
        }}
        tagsRetrying={tagsRetrying}
        archive={archive}
        archiveError={archiveError}
        onRetryArchive={loadArchive}
        archiveRef={archiveRef}
        auth={auth}
      />
    </div>
  );
}

const root = document.querySelector<HTMLElement>("#authoring-root");
const data = document.querySelector<HTMLScriptElement>("#authoring-data");

function start() {
  if (root) {
    if (import.meta.env.DEV && window.location.pathname === "/design-system") {
      document.documentElement.dataset.view = "design-system";
      document.title = "Design system · weblog.ason.as";
      void import("./publicArticle.css").then(() => {
        createRoot(root).render(<DesignSystemPage />);
      });
      return;
    }
    const initialBootstrap = data?.textContent
      ? (JSON.parse(data.textContent) as HomeBootstrap)
      : undefined;
    createRoot(root).render(
      <RootApp
        initialBootstrap={initialBootstrap}
        initialAuth={DEFAULT_AUTH_STATE}
      />,
    );
  }
}

start();
