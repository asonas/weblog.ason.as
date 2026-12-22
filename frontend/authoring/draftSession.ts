import * as Y from "yjs";
import {
  acceptCheckpointChunk,
  type CheckpointChunk,
  type CheckpointDownload,
} from "./draftCheckpoint";
import { draftCoverMetadata } from "./draftCoverMetadata";
import { recoverLegacyFormat } from "./draftFormatRecovery";
import { mergeLocalDraft } from "./draftLocalMerge";
import { insertMarkdownBlock } from "./draftMarkdown";
import {
  DEFAULT_METADATA,
  type DraftMetadata,
  METADATA_FIELDS as FIELDS,
} from "./draftMetadata";
import {
  type DraftPieces,
  type PieceStructure,
  pieceContent,
  pieceMarkdown,
  receiveStructure,
  sameStructure,
} from "./draftPieces";
import { draftMetadataForTitle } from "./draftTitle";

export const DRAFT_BODY_LIMIT = 512 * 1024;
const LOCAL_ORIGIN = "local-input";
const REMOTE_ORIGIN = "server";
const UPLOAD_CHUNK_BYTES = 256 * 1024;
const OFFLINE_MESSAGE = "通信できません。本文を保持して再接続を待っています。";
const LOGIN_MESSAGE =
  "ログインが切れました。本文は端末に保存しています。ログインし直すとサーバーへの保存を再開します。";
const RESEND_MESSAGE = "サーバーへの保存をやり直しています。";

export type { DraftMetadata } from "./draftMetadata";

type Field = keyof DraftMetadata;
export function draftRoute(metadata: DraftMetadata): string {
  return metadata.title;
}
type VersionedMetadata = Record<
  Field,
  { value: string | null; revision: number }
>;
type Changes = Partial<
  Record<Field, { value: string | null; expected_revision: number }>
>;
type MetadataConflicts = Partial<VersionedMetadata>;
type Pending = { id: string; data: Uint8Array; piece_id?: string };
type Flight = {
  format?: "pieces";
  protocol: number;
  generation: number;
  update_id: string;
  data: string;
  digest: string;
  body_bytes: number;
  metadata: Changes;
  included: string[];
};
export type SavedDraft = {
  legacyRecovery?: { body: string; metadata: DraftMetadata; state: Uint8Array };
  pieces?: DraftPieces;
  state: Uint8Array;
  metadata: DraftMetadata;
  serverMetadata: VersionedMetadata;
  pending: Pending[];
  cursor: number;
  flight?: Flight;
  conflicts?: MetadataConflicts;
  tabConflicts?: Partial<Record<Field, (string | null)[]>>;
};
type Page = {
  format?: "legacy" | "pieces";
  structure?: PieceStructure;
  protocol: number;
  generation: number;
  metadata: VersionedMetadata;
  through: number;
  cursor: number;
  updates: { sequence: number; digest: string; data: string }[];
  checkpoint?: CheckpointChunk;
  published?: boolean;
};
export type UploadAnchor = {
  at: Y.RelativePosition;
  through?: Y.RelativePosition;
  selected?: string;
};
type Receipt = {
  update_id: string;
  digest: string;
  sequence: number;
  metadata: VersionedMetadata;
};
type UploadManifest = {
  update_id: string;
  digest: string;
  chunks: number;
};
export type PublicationConfirmation = {
  format?: "pieces";
  structure_revision?: number;
  protocol: number;
  generation: number;
  head: number;
  metadata_revisions: Record<Field, number>;
  content_hash: string;
  article_state: "draft" | "public" | "unpublished_changes";
  rename?: {
    revision: number;
    from: string;
    to: string;
    references: Array<{
      article_id: string;
      version_id: string;
      title: string;
    }>;
  } | null;
};
type PublicationRequest = PublicationConfirmation & { request_id: string };
type PublicationJob = {
  id: string;
  dispatch?: {
    id: string;
    status: "queued" | "running" | "completed" | "failed";
    error?: string;
  };
  status:
    | "accepted"
    | "unchanged"
    | "completed"
    | "superseded"
    | "needs_attention";
  error?: string;
  stages?: Array<{
    stage: string;
    status: string;
    attempts: number;
    error?: string;
  }>;
};

function initialServerMetadata(): VersionedMetadata {
  return {
    title: { value: "", revision: 0 },
    diary_heading: { value: "", revision: 0 },
    page_type: { value: "named", revision: 0 },
    page_date: { value: "", revision: 0 },
    cover_mode: { value: "auto", revision: 0 },
    cover_image_url: { value: null, revision: 0 },
  };
}

function encode(data: Uint8Array): string {
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function decode(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
}
async function digest(data: Uint8Array): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new Uint8Array(data));
  return Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// Match DraftPublications.content_hash, including the pre-heading format.
export function draftContentHash(
  body: string,
  metadata: DraftMetadata,
  pieces?: ReturnType<typeof pieceContent>,
) {
  const content: unknown[] = [
    body.replaceAll("\r\n", "\n"),
    metadata.title.trim(),
    metadata.page_type,
    metadata.cover_mode,
    metadata.cover_mode === "explicit" ? metadata.cover_image_url : null,
  ];
  if (metadata.page_type === "date") {
    if (metadata.page_date) content.push(metadata.page_date);
    const heading = metadata.diary_heading?.trim();
    if (heading) content.push(heading);
  }
  if (pieces) content.push(pieces);
  return digest(new TextEncoder().encode(JSON.stringify(content)));
}

function normalizeSavedMetadata(saved: SavedDraft) {
  saved.serverMetadata = {
    ...initialServerMetadata(),
    ...saved.serverMetadata,
  };
  // Older tabs may have cached the receipt but never copied this field into the editor.
  saved.metadata = {
    ...DEFAULT_METADATA,
    ...saved.metadata,
    diary_heading:
      saved.metadata.diary_heading ??
      saved.serverMetadata.diary_heading.value ??
      "",
  };
}

async function openLocalDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("weblog-working-drafts-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(
        new Error(
          "端末内の保存領域を開けません。他の編集タブを確認してください。",
        ),
      );
  });
}

function localRecord(
  db: IDBDatabase,
  id: string,
  value?: SavedDraft,
  base?: SavedDraft,
): Promise<SavedDraft | undefined> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      "drafts",
      value ? "readwrite" : "readonly",
    );
    const store = transaction.objectStore("drafts");
    const request = store.get(id);
    let result: SavedDraft | undefined;
    request.onsuccess = () => {
      try {
        const stored: SavedDraft | undefined = request.result;
        if (stored) normalizeSavedMetadata(stored);
        result =
          value && base && stored
            ? mergeLocalDraft(base, value, stored)
            : value || stored;
        if (value) store.put(result, id);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () =>
      reject(transaction.error || new Error("端末内保存に失敗しました"));
    transaction.onerror = () => reject(transaction.error);
  });
}

export type LocalDraftSummary = {
  id: string;
  metadata: DraftMetadata;
  cursor: number;
  pending: boolean;
  contentHash: string;
};

// Read persisted summaries without starting synchronization or opening editors.
export async function readLocalDraftSummaries(): Promise<LocalDraftSummary[]> {
  const db = await openLocalDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("drafts", "readonly");
      const request = transaction.objectStore("drafts").openCursor();
      const summaries: Promise<LocalDraftSummary>[] = [];
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const saved: SavedDraft = cursor.value;
        normalizeSavedMetadata(saved);
        const summary = {
          id: String(cursor.key),
          metadata: saved.metadata,
          cursor: saved.cursor,
          pending: Boolean(
            saved.pending.length ||
              (saved.pieces &&
                (!sameStructure(saved.pieces.local, saved.pieces.server) ||
                  saved.pieces.conflicts.length ||
                  saved.pieces.recovery.length)) ||
              saved.flight ||
              Object.keys(saved.conflicts || {}).length ||
              Object.keys(saved.tabConflicts || {}).length ||
              Object.entries(saved.metadata).some(
                ([key, value]) =>
                  saved.serverMetadata[key as Field]?.value !== value,
              ),
          ),
        };
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, saved.state);
          const hash = draftContentHash(
            saved.pieces
              ? pieceMarkdown(doc, saved.pieces.local)
              : doc.getText("body").toString(),
            saved.metadata,
            saved.pieces && pieceContent(doc, saved.pieces.local),
          );
          summaries.push(
            hash.then((contentHash) => ({
              ...summary,
              contentHash,
            })),
          );
        } catch (error) {
          transaction.abort();
          reject(error);
          return;
        } finally {
          doc.destroy();
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve(Promise.all(summaries));
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export class DraftRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// The message tells the author what to change; a new draft would not help.
class DraftActionError extends Error {}

// The draft API answers 401 and 403 only for the login and its CSRF token.
export class DraftLoginError extends DraftRequestError {}

export class DraftSession extends EventTarget {
  legacyRecovery?: SavedDraft["legacyRecovery"];
  readonly doc = new Y.Doc();
  pieces?: DraftPieces;
  activePieceId?: string;
  get body() {
    return this.doc.getText(
      this.pieces
        ? `piece:${this.activePieceId || this.pieces.local.piece_ids[0]}`
        : "body",
    );
  }
  get markdown() {
    return this.pieces
      ? pieceMarkdown(this.doc, this.pieces.local)
      : this.body.toString();
  }
  get contentPieces() {
    return this.pieces
      ? pieceContent(this.doc, this.pieces.local).pieces
      : undefined;
  }
  private undos = new Map<string, Y.UndoManager>();
  get undo() {
    const key = this.pieces
      ? this.activePieceId || this.pieces.local.piece_ids[0] || "empty"
      : "body";
    let undo = this.undos.get(key);
    if (!undo) {
      undo = new Y.UndoManager(this.body, {
        trackedOrigins: new Set([LOCAL_ORIGIN]),
      });
      this.undos.set(key, undo);
    }
    return undo;
  }
  metadata: DraftMetadata = { ...DEFAULT_METADATA };
  isTitlePrefilled = false;
  localStatus = "読み込み中";
  serverStatus = "未同期";
  error = "";
  private serverMetadata = initialServerMetadata();
  private conflicts: MetadataConflicts = {};
  private tabConflicts: SavedDraft["tabConflicts"] = {};
  private baseline?: SavedDraft;
  private failedBase?: SavedDraft;
  private channel?: BroadcastChannel;
  private pending: Pending[] = [];
  private cursor = 0;
  private flight?: Flight;
  private database?: IDBDatabase;
  private writes: Promise<void> = Promise.resolve();
  private revision = 0;
  private persistedRevision = 0;
  private isSyncing = false;
  isPublishing = false;
  publicationStatus = "";
  published = false;
  pendingPublication?: PublicationRequest;
  private isClosed = false;
  private isComposing = false;
  private isBackgroundPaused = false;
  private recoverableError = "";
  private retryCount = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private continuousTimer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;

  // Saving stopped for a reason that neither waiting nor an edit removes.
  get needsRecovery() {
    return this.error !== "" && this.error === this.recoverableError;
  }

  get needsLogin() {
    return this.error === LOGIN_MESSAGE;
  }

  private readonly refresh = () => {
    if (document.visibilityState === "visible" && !this.isBackgroundPaused)
      void this.sync();
  };

  private constructor(
    readonly id: string,
    private readonly csrf: () => Promise<string>,
  ) {
    super();
  }

  static async open(
    id: string,
    csrf: () => Promise<string>,
    newDraft?: { piecesEnabled: boolean; initialTitle: string | null },
  ): Promise<DraftSession> {
    if (
      !/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(
        id,
      )
    ) {
      throw new Error("下書きのIDが不正です。");
    }
    const session = new DraftSession(id, csrf);
    if (newDraft?.piecesEnabled) {
      const structure: PieceStructure = {
        revision: 0,
        piece_ids: [crypto.randomUUID()],
        deleted_ids: [],
        tags: [],
      };
      session.pieces = {
        local: structure,
        server: structuredClone(structure),
        conflicts: [],
        recovery: [],
      };
    }
    const pendingPublication = sessionStorage.getItem(
      `draft-publication:${id}`,
    );
    if (pendingPublication) {
      session.pendingPublication = JSON.parse(pendingPublication);
      session.publicationStatus = "公開処理の結果を再確認してください";
    }
    let saved: SavedDraft | undefined;
    try {
      session.database = await openLocalDatabase();
      saved = await localRecord(session.database, id);
      if (saved) {
        session.legacyRecovery = saved.legacyRecovery;
        session.pieces = saved.pieces;
        Y.applyUpdate(session.doc, saved.state, REMOTE_ORIGIN);
        session.metadata = saved.metadata;
        session.serverMetadata = saved.serverMetadata;
        session.pending = saved.pending;
        session.cursor = saved.cursor;
        session.flight = saved.flight;
        session.conflicts = saved.conflicts || {};
        session.tabConflicts = saved.tabConflicts || {};
      } else if (newDraft?.initialTitle) {
        // A missing link suggests a title. Only an edit makes it a draft.
        Object.assign(
          session.metadata,
          draftMetadataForTitle(newDraft.initialTitle),
        );
        session.isTitlePrefilled = true;
        session.serverStatus = "未編集";
      }
      session.ensureActivePiece();
      session.baseline = session.snapshot();
      session.localStatus = saved
        ? "端末に保存済み"
        : "入力すると下書き保存します";
    } catch (error) {
      session.database?.close();
      throw error;
    }
    try {
      await navigator.locks.request(`draft-sync:${id}`, async () => {
        if (session.isTitlePrefilled) return;
        await session.readShared();
        await session.catchUp(Boolean(newDraft || saved));
      });
    } catch (error) {
      if (!saved && !newDraft) {
        session.database?.close();
        throw error;
      }
      session.error =
        error instanceof Error ? error.message : "下書きを読み込めませんでした";
    }
    void session.undo;
    session.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return;
      session.pending.push({
        id: crypto.randomUUID(),
        data: update,
        piece_id: session.pieces
          ? session.activePieceId || session.pieces.local.piece_ids[0]
          : undefined,
      });
      session.changed();
    });
    if (
      session.pieces &&
      session.metadata.page_type === "named" &&
      session.pieces.local.piece_ids.length === 0
    ) {
      session.addPiece();
    }
    if (session.hasPendingChanges()) session.schedule();
    session.pollTimer = setInterval(session.refresh, 60_000);
    session.channel = new BroadcastChannel(`draft:${id}`);
    session.channel.onmessage = () => {
      if (!session.isSyncing && !session.isComposing && !session.isPublishing)
        void session.readShared().catch((error: unknown) => {
          session.error =
            error instanceof Error
              ? error.message
              : "タブ間の同期に失敗しました";
          session.emit();
        });
    };
    window.addEventListener("online", session.refresh);
    window.addEventListener("focus", session.refresh);
    document.addEventListener("visibilitychange", session.refresh);
    return session;
  }

  private hasPendingChanges() {
    if (this.isTitlePrefilled) return false;
    return Boolean(
      this.pending.length ||
        (this.pieces &&
          (!sameStructure(this.pieces.local, this.pieces.server) ||
            this.pieces.conflicts.length ||
            this.pieces.recovery.length)) ||
        this.flight ||
        FIELDS.some(
          (field) => this.metadata[field] !== this.serverMetadata[field].value,
        ),
    );
  }

  private emit() {
    this.dispatchEvent(new Event("change"));
  }

  private async request<T>(
    suffix: string,
    method = "GET",
    payload?: unknown,
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      // The token comes from the login check, which fails while offline.
      const token = await this.csrf().catch(() => {
        throw new DraftRequestError(OFFLINE_MESSAGE, 0);
      });
      const response = await fetch(
        `/api/authoring/drafts/${encodeURIComponent(this.id)}${suffix}`,
        {
          method,
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
          },
          body: payload === undefined ? undefined : JSON.stringify(payload),
        },
      );
      if (response.status === 401 || response.status === 403)
        throw new DraftLoginError(LOGIN_MESSAGE, response.status);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new DraftRequestError(
          result.error || `下書きの通信に失敗しました (${response.status})`,
          response.status,
        );
      }
      return await response.json();
    } catch (error) {
      if (error instanceof DraftRequestError) throw error;
      if (!(error instanceof TypeError) && !controller.signal.aborted)
        throw error;
      throw new DraftRequestError(OFFLINE_MESSAGE, 0);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async catchUp(allowMissing = false) {
    let through: number | undefined;
    let checkpoint: CheckpointDownload | undefined;
    while (true) {
      const query = new URLSearchParams({
        protocol: "1",
        generation: "1",
        format: "auto",
        cursor: String(this.cursor),
        include_state: "1",
      });
      if (through !== undefined) query.set("through", String(through));
      if (checkpoint) {
        query.set("checkpoint_through", String(checkpoint.through));
        query.set("checkpoint_position", String(checkpoint.data.length));
      }
      let page: Page;
      try {
        page = await this.request<Page>(`?${query}`);
      } catch (error) {
        if (
          error instanceof DraftRequestError &&
          error.status === 404 &&
          allowMissing &&
          this.cursor === 0
        )
          return;
        if (error instanceof DraftRequestError && error.status === 410) {
          through = undefined;
          checkpoint = undefined;
          continue;
        }
        throw error;
      }
      if (page.generation !== 1 || page.protocol !== 1)
        throw new Error("保存形式が対応していません。本文を退避してください。");
      if (this.isComposing || this.isClosed) return;
      through = page.through;
      if (page.published) this.published = true;
      if (page.format === "pieces" && page.structure) {
        const recovered = recoverLegacyFormat(this.snapshot());
        if (
          recovered.legacyRecovery &&
          (recovered.pending.length !== this.pending.length ||
            recovered.flight !== this.flight)
        ) {
          this.legacyRecovery = recovered.legacyRecovery;
          this.pending = recovered.pending;
          this.flight = recovered.flight;
          await this.persist();
        }
        if (this.pieces) {
          const recovery = this.pending.flatMap((update) =>
            update.piece_id &&
            page.structure?.deleted_ids.includes(update.piece_id)
              ? [update.piece_id]
              : [],
          );
          this.pieces = receiveStructure(this.pieces, page.structure);
          this.pieces.recovery = [
            ...new Set([...this.pieces.recovery, ...recovery]),
          ];
        } else
          this.pieces = {
            local: page.structure,
            server: page.structure,
            conflicts: [],
            recovery: [],
          };
        this.ensureActivePiece();
      }
      let appliedCheckpoint = false;
      if (page.checkpoint) {
        if (page.cursor !== this.cursor || page.updates.length)
          throw new Error("チェックポイントの構成が一致しません。");
        const accepted = await acceptCheckpointChunk(
          checkpoint,
          page.checkpoint,
          this.cursor,
          through,
        );
        checkpoint = accepted.download;
        if (!accepted.binary) continue;
        if (this.isComposing || this.isClosed) return;
        Y.applyUpdate(this.doc, accepted.binary, REMOTE_ORIGIN);
        this.cursor = page.checkpoint.through;
        checkpoint = undefined;
        appliedCheckpoint = true;
      } else if (checkpoint) {
        throw new Error("チェックポイントが不足しています。");
      }
      for (const update of page.updates) {
        const binary = decode(update.data);
        if (
          (await digest(binary)) !== update.digest ||
          update.sequence !== this.cursor + 1
        )
          throw new Error(
            "同期データが一致しません。本文を保持して同期を停止しました。",
          );
        if (this.isComposing || this.isClosed) return;
        Y.applyUpdate(this.doc, binary, REMOTE_ORIGIN);
        this.cursor = update.sequence;
      }
      if (
        (!appliedCheckpoint && page.cursor !== this.cursor) ||
        (this.cursor < through &&
          page.updates.length === 0 &&
          !appliedCheckpoint)
      )
        throw new Error("同期データが不足しています。");
      if (!this.flight) this.mergeMetadata(page.metadata);
      await this.persist();
      if (this.cursor >= through) break;
    }
    this.serverStatus = this.metadataConflicts.length
      ? "設定の競合を確認してください"
      : this.hasPendingChanges()
        ? "未送信の変更あり"
        : "サーバーに保存済み";
  }

  private mergeMetadata(incoming: VersionedMetadata) {
    incoming = { ...initialServerMetadata(), ...incoming };
    for (const field of FIELDS) {
      const remote = incoming[field];
      const base = this.serverMetadata[field];
      if (remote.revision < base.revision) continue;
      const local = this.metadata[field];
      if (
        (!this.conflicts[field] &&
          !this.tabConflicts?.[field]?.length &&
          local === base.value) ||
        local === remote.value
      ) {
        if (field === "cover_image_url") this.metadata[field] = remote.value;
        else this.metadata[field] = remote.value ?? "";
        this.serverMetadata[field] = remote;
        delete this.conflicts[field];
      } else if (remote.revision > base.revision) {
        this.conflicts[field] = remote;
      }
    }
  }

  get metadataConflicts() {
    return FIELDS.flatMap((field) => {
      const alternative = this.tabConflicts?.[field];
      if (alternative?.length)
        return [
          {
            field,
            local: this.metadata[field],
            remote: alternative[0],
            source: "tab",
          },
        ];
      const conflict = this.conflicts[field];
      return conflict
        ? [
            {
              field,
              local: this.metadata[field],
              remote: conflict.value,
              source: "server",
            },
          ]
        : [];
    });
  }

  resolveMetadata(field: Field, choice: "local" | "remote") {
    const alternatives = this.tabConflicts?.[field];
    if (alternatives?.length && !this.flight) {
      const [value, ...remaining] = alternatives;
      if (choice === "remote") {
        if (field === "cover_image_url") this.metadata[field] = value;
        else this.metadata[field] = value ?? "";
      }
      if (this.tabConflicts) {
        if (remaining.length) this.tabConflicts[field] = remaining;
        else delete this.tabConflicts[field];
      }
      this.changed();
      return;
    }
    const conflict = this.conflicts[field];
    if (!conflict || this.flight) return;
    if (choice === "remote") {
      if (field === "cover_image_url") this.metadata[field] = conflict.value;
      else this.metadata[field] = conflict.value ?? "";
    }
    this.serverMetadata[field] = conflict;
    delete this.conflicts[field];
    this.error = "";
    this.isBackgroundPaused = false;
    this.changed();
  }

  private ensureActivePiece() {
    if (!this.pieces) return;
    if (
      !this.activePieceId ||
      !this.pieces.local.piece_ids.includes(this.activePieceId)
    )
      this.activePieceId = this.pieces.local.piece_ids[0];
    void this.undo;
  }

  selectPiece(id: string) {
    if (this.isComposing || !this.pieces?.local.piece_ids.includes(id)) return;
    this.undo.stopCapturing();
    this.activePieceId = id;
    this.ensureActivePiece();
    this.emit();
  }

  addPiece(body = "") {
    if (!this.pieces || this.isPublishing || this.isComposing) return;
    const id = crypto.randomUUID();
    this.pieces.local = {
      ...this.pieces.local,
      piece_ids: [...this.pieces.local.piece_ids, id],
    };
    this.selectPiece(id);
    this.setBody(body);
    this.changed();
  }

  splitActivePiece(before: string, after: string) {
    if (!this.pieces || this.isPublishing || this.isComposing) return;
    const index = this.pieces.local.piece_ids.indexOf(this.activePieceId || "");
    if (index < 0) return;
    this.setBody(before);
    const id = crypto.randomUUID();
    const ids = [...this.pieces.local.piece_ids];
    ids.splice(index + 1, 0, id);
    this.pieces.local = { ...this.pieces.local, piece_ids: ids };
    this.selectPiece(id);
    this.setBody(after);
    this.changed();
  }

  movePiece(id: string, direction: -1 | 1) {
    if (!this.pieces || this.isPublishing || this.isComposing) return;
    const ids = [...this.pieces.local.piece_ids];
    const index = ids.indexOf(id);
    if (index < 0 || index + direction < 0 || index + direction >= ids.length)
      return;
    [ids[index], ids[index + direction]] = [ids[index + direction], ids[index]];
    this.pieces.local = { ...this.pieces.local, piece_ids: ids };
    this.changed();
  }

  movePieceTo(id: string, target: string) {
    if (!this.pieces || this.isPublishing || this.isComposing) return;
    const ids = [...this.pieces.local.piece_ids];
    const from = ids.indexOf(id);
    const to = ids.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    this.pieces.local = { ...this.pieces.local, piece_ids: ids };
    this.changed();
  }

  removePiece(id: string) {
    if (!this.pieces || this.isPublishing || this.isComposing) return;
    this.pieces.local = {
      ...this.pieces.local,
      piece_ids: this.pieces.local.piece_ids.filter((value) => value !== id),
      deleted_ids: [...new Set([...this.pieces.local.deleted_ids, id])],
    };
    this.pending = this.pending.map((update) =>
      update.piece_id === id ? { ...update, piece_id: undefined } : update,
    );
    this.ensureActivePiece();
    this.changed();
  }

  setTags(tags: string[]) {
    if (!this.pieces || this.isPublishing) return;
    const current = this.pieces.local.tags;
    const next = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
    if (
      next.length === current.length &&
      next.every((tag, i) => tag === current[i])
    )
      return;
    this.pieces.local = { ...this.pieces.local, tags: next };
    this.changed();
  }

  previewPosition(position: number) {
    if (!this.pieces) return position;
    const index = this.pieces.local.piece_ids.indexOf(this.activePieceId || "");
    return this.pieces.local.piece_ids
      .slice(0, Math.max(0, index))
      .reduce(
        (length, id) =>
          length +
          this.doc.getText(`piece:${id}`).length +
          "\n\n---\n\n".length,
        position,
      );
  }

  resolveStructure(choice: "local" | "remote") {
    if (!this.pieces || this.isPublishing) return;
    const conflict = this.pieces.conflicts.shift();
    if (!conflict) return;
    const previous = this.pieces.local;
    if (choice === "remote") this.pieces.local = conflict;
    const deleted = [
      ...new Set([
        ...this.pieces.local.piece_ids.filter((id) =>
          this.pieces?.server.deleted_ids.includes(id),
        ),
        ...previous.piece_ids.filter(
          (id) => !this.pieces?.local.piece_ids.includes(id),
        ),
      ]),
    ];
    this.pieces.recovery = [...new Set([...this.pieces.recovery, ...deleted])];
    this.pieces.local = {
      ...this.pieces.local,
      piece_ids: this.pieces.local.piece_ids.filter(
        (id) => !deleted.includes(id),
      ),
      deleted_ids: [
        ...new Set([
          ...this.pieces.local.deleted_ids,
          ...this.pieces.server.deleted_ids,
          ...deleted,
        ]),
      ],
    };
    this.ensureActivePiece();
    this.error = "";
    this.changed();
  }

  recoverPiece(id: string) {
    if (!this.pieces?.recovery.includes(id)) return;
    const body = this.doc.getText(`piece:${id}`).toString();
    this.pieces.recovery = this.pieces.recovery.filter((value) => value !== id);
    this.pending = this.pending.map((update) =>
      update.piece_id === id ? { ...update, piece_id: undefined } : update,
    );
    this.addPiece(body);
  }

  async prepareMemoAdoption(memoId: string, memoRevision: number) {
    if (!this.pieces || this.isPublishing || this.isComposing)
      throw new Error("日記の同期が終わってから取り込んでください。");
    if (this.isTitlePrefilled) this.changed();
    await this.sync();
    if (this.error || this.hasPendingChanges())
      throw new Error(
        this.error || "未送信の変更を保存してから取り込んでください。",
      );
    await this.request("", "PUT", {
      protocol: 1,
      generation: 1,
      format: "pieces",
      piece_id: this.pieces.server.piece_ids[0] || crypto.randomUUID(),
      tags: this.pieces.server.tags,
    });
    return {
      memo_id: memoId,
      expected_revision: memoRevision,
      structure_revision: this.pieces.server.revision,
      operation_id: crypto.randomUUID(),
      piece_id: crypto.randomUUID(),
    };
  }

  async deleteDraft() {
    if (this.isPublishing || this.isComposing) return;
    await this.sync();
    if (this.error || this.hasPendingChanges())
      throw new Error(this.error || "保存を確認してから削除してください。");
    this.isPublishing = true;
    this.emit();
    try {
      await navigator.locks.request(`draft-sync:${this.id}`, async () => {
        await this.readShared();
        await this.request("", "DELETE", {
          protocol: 1,
          generation: 1,
          format: this.pieces ? "pieces" : "legacy",
          head: this.cursor,
          structure_revision: this.pieces?.server.revision,
        });
        await this.writes;
        const database = this.database;
        if (database)
          await new Promise<void>((resolve, reject) => {
            const transaction = database.transaction("drafts", "readwrite");
            transaction.objectStore("drafts").delete(this.id);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
          });
      });
      this.close();
    } catch (error) {
      this.isPublishing = false;
      this.emit();
      throw error;
    }
  }

  setBody(value: string) {
    if (
      this.isPublishing ||
      (this.pieces && this.pieces.local.piece_ids.length === 0)
    )
      return;
    const old = Array.from(this.body.toString());
    const next = Array.from(value);
    let prefix = 0;
    while (
      prefix < old.length &&
      prefix < next.length &&
      old[prefix] === next[prefix]
    )
      prefix++;
    let suffix = 0;
    while (
      suffix < old.length - prefix &&
      suffix < next.length - prefix &&
      old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
    )
      suffix++;
    const start = old.slice(0, prefix).join("").length;
    const removed = old.slice(prefix, old.length - suffix).join("").length;
    const added = next.slice(prefix, next.length - suffix).join("");
    if (!removed && !added) return;
    this.doc.transact(() => {
      if (removed) this.body.delete(start, removed);
      if (added) this.body.insert(start, added);
    }, LOCAL_ORIGIN);
  }

  // Uploads finish while the author types on, so they insert at a place that
  // moves with the text instead of at a fixed offset. A selection is removed
  // only when an upload arrives and only if it is unchanged, so a failed
  // upload or an edit inside it keeps the text. Its ends stick to the
  // selected characters, so text typed beside it stays.
  anchorAt(start: number, end = start): UploadAnchor {
    if (start === end)
      return {
        at: Y.createRelativePositionFromTypeIndex(this.body, start, -1),
      };
    return {
      at: Y.createRelativePositionFromTypeIndex(this.body, start),
      through: Y.createRelativePositionFromTypeIndex(this.body, end, -1),
      selected: this.body.toString().slice(start, end),
    };
  }

  insertBlock(
    anchor: UploadAnchor,
    markdown: string,
  ): UploadAnchor | undefined {
    if (this.isPublishing) return;
    const at = Y.createAbsolutePositionFromRelativePosition(
      anchor.at,
      this.doc,
    );
    const text = at?.type;
    if (!at || !(text instanceof Y.Text)) return;
    if (
      this.pieces &&
      !this.pieces.local.piece_ids.some(
        (id) => this.doc.getText(`piece:${id}`) === text,
      )
    )
      return;
    const through =
      anchor.through &&
      Y.createAbsolutePositionFromRelativePosition(anchor.through, this.doc);
    const end =
      through?.type === text ? Math.max(at.index, through.index) : at.index;
    const current = text.toString();
    const replace = current.slice(at.index, end) === (anchor.selected ?? "");
    const index = replace ? at.index : end;
    const removed = replace ? end - at.index : 0;
    const body = current.slice(0, index) + current.slice(index + removed);
    const next = insertMarkdownBlock(body, index, index, markdown);
    this.doc.transact(() => {
      if (removed) text.delete(index, removed);
      text.insert(
        index,
        next.body.slice(index, next.body.length - body.length + index),
      );
    }, LOCAL_ORIGIN);
    return { at: Y.createRelativePositionFromTypeIndex(text, next.caret, -1) };
  }

  commitDiaryHeading(original: string, input: string) {
    if (this.isPublishing || this.metadata.page_type !== "date") return;
    const heading = input.trim();
    const current = this.metadata.diary_heading;
    if (heading === original || heading === current) return;
    // A refresh or another tab can change the saved value while the input is open.
    if (current !== original) {
      if (current === this.serverMetadata.diary_heading.value) {
        this.conflicts.diary_heading = this.serverMetadata.diary_heading;
      } else {
        this.tabConflicts ||= {};
        this.tabConflicts.diary_heading = [
          ...(this.tabConflicts.diary_heading || []),
          current,
        ];
      }
    }
    this.setMetadata({ diary_heading: heading });
  }

  setMetadata(values: Partial<DraftMetadata>) {
    if (this.isPublishing) return;
    if (
      values.title !== undefined &&
      this.metadata.page_type === "date" &&
      !this.metadata.page_date &&
      /^\d{4}-\d{2}-\d{2}$/.test(this.metadata.title)
    ) {
      // Older drafts stored the diary date only in the title.
      values = { page_date: this.metadata.title, ...values };
    }
    this.metadata = draftCoverMetadata({ ...this.metadata, ...values });
    this.changed();
  }

  setComposing(value: boolean) {
    this.isComposing = value;
    if (!value) this.schedule();
  }

  private changed() {
    this.isTitlePrefilled = false;
    this.revision++;
    this.serverStatus = "未送信の変更あり";
    void this.persist().catch(() => {});
    this.schedule();
    this.emit();
  }

  private schedule() {
    if (this.isClosed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), 1000);
    this.continuousTimer ??= setTimeout(() => void this.sync(), 5000);
  }

  private snapshot(): SavedDraft {
    return structuredClone({
      state: Y.encodeStateAsUpdate(this.doc),
      legacyRecovery: this.legacyRecovery,
      pieces: this.pieces,
      metadata: this.metadata,
      serverMetadata: this.serverMetadata,
      pending: this.pending,
      cursor: this.cursor,
      flight: this.flight,
      conflicts: this.conflicts,
      tabConflicts: this.tabConflicts,
    });
  }

  private adopt(saved: SavedDraft) {
    this.legacyRecovery = saved.legacyRecovery;
    this.pieces = saved.pieces;
    this.ensureActivePiece();
    Y.applyUpdate(this.doc, saved.state, REMOTE_ORIGIN);
    this.metadata = saved.metadata;
    this.serverMetadata = saved.serverMetadata;
    this.pending = saved.pending;
    this.cursor = saved.cursor;
    this.flight = saved.flight;
    this.conflicts = saved.conflicts || {};
    this.tabConflicts = saved.tabConflicts || {};
  }

  private async readShared() {
    await this.writes;
    if (!this.database || this.isClosed || this.isComposing) return;
    const base = this.baseline || this.snapshot();
    const saved = await localRecord(this.database, this.id);
    if (!saved || this.isComposing || this.isClosed) return;
    const merged = mergeLocalDraft(base, this.snapshot(), saved);
    this.adopt(merged);
    this.baseline = structuredClone(merged);
    this.emit();
  }

  private persist(): Promise<void> {
    const revision = this.revision;
    const value = this.snapshot();
    const base = this.baseline || value;
    this.baseline = value;
    this.localStatus = "端末に保存中";
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        if (!this.database) throw new Error("端末内の保存領域を利用できません");
        try {
          await localRecord(
            this.database,
            this.id,
            value,
            this.failedBase || base,
          );
          this.failedBase = undefined;
        } catch (error) {
          this.failedBase ||= base;
          throw error;
        }
        this.channel?.postMessage(null);
        this.persistedRevision = revision;
        if (revision === this.revision) this.localStatus = "端末に保存済み";
      })
      .catch(() => {
        this.localStatus = "端末に保存できません。本文を退避してください";
        const failure = new DraftActionError(
          "端末に保存できません。記事の設定からMarkdownをダウンロードして本文を退避してください。",
        );
        this.error = failure.message;
        throw failure;
      })
      .finally(() => this.emit());
    return this.writes;
  }

  async sync() {
    if (
      this.isTitlePrefilled ||
      this.isSyncing ||
      this.isClosed ||
      this.isComposing ||
      this.isPublishing
    )
      return;
    this.isSyncing = true;
    try {
      await navigator.locks.request(`draft-sync:${this.id}`, async () => {
        if (this.isClosed || this.isComposing) return;
        if (this.failedBase) await this.persist();
        await this.readShared();
        await this.syncLocked();
      });
    } catch (error) {
      this.error =
        error instanceof Error ? error.message : "タブ間の同期に失敗しました";
      this.emit();
    } finally {
      this.isSyncing = false;
    }
  }

  async migrateIfNeeded() {
    if (this.pieces) return;
    await this.sync();
    if (this.error || this.hasPendingChanges() || this.isSyncing)
      throw new Error(
        this.error || "未送信の変更を保存してから移行してください。",
      );
    this.isPublishing = true;
    try {
      await navigator.locks.request(`draft-sync:${this.id}`, async () => {
        await this.readShared();
        if (this.hasPendingChanges())
          throw new Error("未送信の変更を保存してから移行してください。");
        await this.request("/migration", "POST", {
          protocol: 1,
          generation: 1,
          head: this.cursor,
        });
        await this.catchUp();
      });
    } finally {
      this.isPublishing = false;
    }
  }

  private contentHash() {
    return draftContentHash(
      this.markdown,
      this.metadata,
      this.pieces && pieceContent(this.doc, this.pieces.local),
    );
  }

  async preparePublication(): Promise<PublicationConfirmation> {
    if (this.isComposing || this.isPublishing || this.isClosed)
      throw new Error("入力の確定後に公開してください。");
    if (this.isTitlePrefilled) this.changed();
    this.isPublishing = true;
    this.emit();
    try {
      const seen = await this.contentHash();
      await navigator.locks.request(`draft-sync:${this.id}`, async () => {
        this.isSyncing = true;
        try {
          if (this.failedBase) await this.persist();
          await this.readShared();
          await this.syncLocked();
        } finally {
          this.isSyncing = false;
        }
      });
      if (
        this.error ||
        this.hasPendingChanges() ||
        this.metadataConflicts.length ||
        this.localStatus !== "端末に保存済み"
      )
        throw new Error(
          this.error ||
            "未保存の変更または設定の競合を解決してから公開してください。",
        );
      if (seen !== (await this.contentHash()))
        throw new Error(
          "別の編集が合流しました。本文と設定を確認して、もう一度公開してください。",
        );
      const confirmation = await this.request<PublicationConfirmation>(
        "/publications/prepare",
        "POST",
        {},
      );
      if (
        confirmation.content_hash !== seen ||
        confirmation.head !== this.cursor ||
        (this.pieces &&
          confirmation.structure_revision !== this.pieces.server.revision) ||
        FIELDS.some(
          (field) =>
            (confirmation.metadata_revisions[field] ??
              (field === "diary_heading" ? 0 : undefined)) !==
            this.serverMetadata[field].revision,
        )
      )
        throw new Error(
          "確認中に別の編集が届きました。再同期して内容を確認してください。",
        );
      return confirmation;
    } catch (error) {
      this.cancelPublication();
      throw error;
    }
  }

  cancelPublication() {
    this.isPublishing = false;
    this.emit();
  }

  async publish(confirmation?: PublicationConfirmation) {
    this.isPublishing = true;
    this.emit();
    try {
      if (!this.pendingPublication) {
        if (!confirmation) throw new Error("公開内容を確認してください。");
        this.pendingPublication = {
          ...confirmation,
          request_id: crypto.randomUUID(),
        };
        sessionStorage.setItem(
          `draft-publication:${this.id}`,
          JSON.stringify(this.pendingPublication),
        );
      }
      const accepted = await this.request<PublicationJob>(
        "/publications",
        "POST",
        this.pendingPublication,
      );
      this.publicationStatus =
        accepted.status === "unchanged"
          ? "公開版と同じ内容です"
          : "公開を受け付けました。";
      this.emit();
      this.pendingPublication = undefined;
      sessionStorage.removeItem(`draft-publication:${this.id}`);
      return accepted.status;
    } catch (error) {
      if (error instanceof DraftRequestError && error.status === 409) {
        this.pendingPublication = undefined;
        sessionStorage.removeItem(`draft-publication:${this.id}`);
      }
      this.publicationStatus =
        error instanceof Error
          ? error.message
          : "公開結果を確認できません。再試行してください。";
      throw error;
    } finally {
      this.cancelPublication();
    }
  }

  private async syncLocked() {
    clearTimeout(this.timer);
    clearTimeout(this.continuousTimer);
    clearTimeout(this.retryTimer);
    this.continuousTimer = undefined;
    this.isSyncing = true;
    try {
      await this.writes;
      if (this.persistedRevision !== this.revision) return;
      if (new TextEncoder().encode(this.markdown).length > DRAFT_BODY_LIMIT)
        throw new DraftActionError(
          "本文が512 KiBを超えています。端末内には保持していますが、サーバーへは保存できません。",
        );
      if (!this.flight) await this.catchUp(true);
      if (this.isClosed || this.isComposing) return;
      if (this.metadataConflicts.length && !this.flight) return;
      if (
        this.pieces &&
        (this.pieces.conflicts.length || this.pieces.recovery.length)
      )
        return;
      if (this.hasPendingChanges())
        await this.request("", "PUT", {
          protocol: 1,
          generation: 1,
          ...(this.pieces
            ? {
                format: "pieces",
                piece_id:
                  this.pieces.server.piece_ids[0] || crypto.randomUUID(),
                tags: this.pieces.server.tags,
              }
            : {}),
        });
      if (
        this.pieces &&
        !sameStructure(this.pieces.local, this.pieces.server)
      ) {
        const sent = structuredClone(this.pieces.local);
        const saved = await this.request<PieceStructure>(
          "/structure",
          "PATCH",
          {
            protocol: 1,
            generation: 1,
            format: "pieces",
            expected_revision: this.pieces.server.revision,
            piece_ids: sent.piece_ids,
            deleted_ids: sent.deleted_ids,
            tags: sent.tags,
          },
        );
        if (sameStructure(sent, this.pieces.local)) this.pieces.local = saved;
        this.pieces.server = saved;
        await this.persist();
      }
      if (!this.flight) {
        this.metadata = draftCoverMetadata(this.metadata);
        const metadata: Changes = {};
        for (const field of FIELDS) {
          if (this.metadata[field] !== this.serverMetadata[field].value)
            metadata[field] = {
              value: this.metadata[field],
              expected_revision: this.serverMetadata[field].revision,
            };
        }
        if (this.pending.length || Object.keys(metadata).length) {
          const pending = [...this.pending];
          const binary = pending.length
            ? Y.mergeUpdates(pending.map((item) => item.data))
            : new Uint8Array([0, 0]);
          const flight: Flight = {
            ...(this.pieces ? { format: "pieces" as const } : {}),
            protocol: 1,
            generation: 1,
            update_id: crypto.randomUUID(),
            data: encode(binary),
            digest: "",
            body_bytes: new TextEncoder().encode(this.markdown).length,
            metadata,
            included: pending.map((item) => item.id),
          };
          flight.digest = await digest(binary);
          this.flight = flight;
          await this.persist();
        }
      }
      if (this.flight) {
        const flight = this.flight;
        this.serverStatus = "サーバーに保存中";
        this.emit();
        let receipt: Receipt;
        try {
          receipt = await this.uploadFlight(flight);
        } catch (error) {
          if (
            error instanceof DraftRequestError &&
            error.status === 409 &&
            error.message.startsWith(
              "Article format requires a compatible editor",
            ) &&
            flight.format !== "pieces"
          ) {
            await this.catchUp();
            this.error = "";
            return;
          }
          if (
            error instanceof DraftRequestError &&
            (error.status === 400 || error.status === 422) &&
            (error.message.startsWith("cover_image_url ") ||
              error.message.startsWith("cover_mode ") ||
              error.message === "Invalid cover mode")
          ) {
            this.flight = undefined;
            await this.persist();
            throw new DraftActionError(
              "カバー設定を保存できません。カバー設定で「自動」「なし」、またはアップロード済みの画像を選んでください。本文は端末に保持しています。",
            );
          }
          // The route check rejects the transaction before recording the update.
          if (
            error instanceof DraftRequestError &&
            error.status === 409 &&
            (error.message === "このURLは別の記事で使用中です。" ||
              error.message === "このURLは別の下書きが予約しています。")
          ) {
            this.flight = undefined;
            await this.persist();
            throw new DraftActionError(
              `${error.message}タイトルを変えると保存を再開します。本文は端末に保持しています。`,
            );
          }
          // Metadata validation rejects the transaction before recording the update.
          if (
            error instanceof DraftRequestError &&
            error.status === 409 &&
            error.message.startsWith("Metadata conflict:")
          ) {
            this.flight = undefined;
            await this.persist();
            await this.catchUp();
            this.error = "";
            return;
          }
          throw error;
        }
        if (
          receipt.update_id !== flight.update_id ||
          receipt.digest !== flight.digest
        )
          throw new Error("保存応答が一致しません。本文を保持しています。");
        receipt.metadata = { ...initialServerMetadata(), ...receipt.metadata };
        this.pending = this.pending.filter(
          (item) => !flight.included.includes(item.id),
        );
        // Only sent fields were acknowledged. Merge other fields against
        // their previous base so a concurrent edit is surfaced as a conflict.
        for (const field of FIELDS) {
          if (flight.metadata[field])
            this.serverMetadata[field] = receipt.metadata[field];
        }
        this.mergeMetadata(receipt.metadata);
        this.flight = undefined;
        await this.persist();
      }
      await this.catchUp(true);
      this.error = "";
      this.retryCount = 0;
      this.isBackgroundPaused = false;
    } catch (error) {
      this.serverStatus = "サーバー保存を確認できません";
      this.error =
        error instanceof Error ? error.message : "保存できませんでした";
      const isTransient =
        error instanceof DraftRequestError &&
        (error.status === 0 ||
          error.status === 408 ||
          error.status === 429 ||
          (error.status === 404 &&
            error.message === "Upload manifest not found") ||
          // Another save reached the server first and this one was rolled
          // back, so the same update can be sent again.
          (error.status === 409 &&
            error.message === "Draft changed; retry this update") ||
          error.status >= 500);
      // Those two are protocol words, not text for the author.
      if (isTransient && (error.status === 404 || error.status === 409))
        this.error = RESEND_MESSAGE;
      this.isBackgroundPaused = !isTransient;
      this.recoverableError =
        isTransient ||
        error instanceof DraftActionError ||
        error instanceof DraftLoginError
          ? ""
          : this.error;
      if (isTransient && !this.isClosed) {
        const delay = Math.min(
          30_000,
          1000 * 2 ** Math.min(this.retryCount++, 5),
        );
        this.retryTimer = setTimeout(() => void this.sync(), delay);
      }
    } finally {
      if (
        !this.error &&
        !this.metadataConflicts.length &&
        this.hasPendingChanges()
      )
        this.schedule();
      this.emit();
    }
  }

  private async uploadFlight(flight: Flight): Promise<Receipt> {
    const binary = decode(flight.data);
    const chunks = Math.ceil(binary.byteLength / UPLOAD_CHUNK_BYTES);
    const started = await this.request<UploadManifest | Receipt>(
      "/uploads",
      "POST",
      {
        protocol: flight.protocol,
        format: flight.format,
        generation: flight.generation,
        update_id: flight.update_id,
        digest: flight.digest,
        body_bytes: flight.body_bytes,
        metadata: flight.metadata,
        chunks,
      },
    );
    if ("sequence" in started) return started;
    if (
      started.update_id !== flight.update_id ||
      started.digest !== flight.digest ||
      started.chunks !== chunks
    )
      throw new Error("アップロード応答が一致しません。本文を保持しています。");
    for (let position = 0; position < chunks; position++) {
      const data = binary.slice(
        position * UPLOAD_CHUNK_BYTES,
        (position + 1) * UPLOAD_CHUNK_BYTES,
      );
      await this.request(
        `/uploads/${encodeURIComponent(flight.update_id)}/chunks/${position}`,
        "PUT",
        {
          protocol: flight.protocol,
          generation: flight.generation,
          data: encode(data),
          digest: await digest(data),
        },
      );
    }
    return this.request<Receipt>(
      `/uploads/${encodeURIComponent(flight.update_id)}/commit`,
      "POST",
      {
        protocol: flight.protocol,
        generation: flight.generation,
        format: flight.format,
      },
    );
  }

  close() {
    this.isClosed = true;
    this.channel?.close();
    clearTimeout(this.timer);
    clearTimeout(this.continuousTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.pollTimer);
    window.removeEventListener("online", this.refresh);
    window.removeEventListener("focus", this.refresh);
    document.removeEventListener("visibilitychange", this.refresh);
    void this.writes.finally(() => this.database?.close()).catch(() => {});
  }
}
