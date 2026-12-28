import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { MarkdownTooLargeError, reconstructDraft } from "./reconstruct.js";

type Base = Omit<ReturnType<typeof reconstructDraft>, "data"> & {
  data: Uint8Array | string;
};
type Change =
  | { piece_id: string; old_text: string; new_text: string }
  | { piece_id: string; body: string }
  | { after?: string | null; body: string };
type Request = { changes: Change[]; tags?: string[] };

export function buildAgentCreate(body: unknown, tags: unknown) {
  const piece_id = randomUUID();
  const base = reconstructDraft({
    protocol: 1,
    generation: 1,
    format: "pieces",
    structure: {
      revision: 0,
      piece_ids: [piece_id],
      deleted_ids: [],
      tags: [],
    },
    through: 0,
    updates: [],
  });
  return {
    ...buildAgentEdit(base, { changes: [{ piece_id, body }], tags }),
    piece_id,
  };
}
class EditError extends Error {
  constructor(
    readonly code: string,
    readonly change_index?: number,
    readonly piece_id?: string,
  ) {
    super(code);
  }
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new EditError("invalid_request");
  return Object.fromEntries(Object.entries(value));
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.isWellFormed())
    throw new EditError("invalid_request");
  return value.replace(/\r\n?/g, "\n");
}
function parseRequest(value: unknown): Request {
  const input = record(value);
  if (
    Object.keys(input).some((key) => !["changes", "tags"].includes(key)) ||
    !Array.isArray(input.changes)
  )
    throw new EditError("invalid_request");
  let tags: string[] | undefined;
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags)) throw new EditError("invalid_request");
    tags = [
      ...new Set(
        input.tags.map((tag) => {
          const value = text(tag).trim();
          if (!value || /[[\]\n]/.test(value))
            throw new EditError("invalid_request");
          return value;
        }),
      ),
    ];
    if (Buffer.byteLength(JSON.stringify(tags)) > 4096)
      throw new EditError("invalid_request");
  }
  const changes = input.changes.map((value: unknown, index: number): Change => {
    try {
      const change = record(value);
      if ("piece_id" in change) {
        if (typeof change.piece_id !== "string" || !change.piece_id)
          throw new EditError("invalid_request");
        if ("body" in change) {
          if (
            Object.keys(change).some(
              (key) => !["piece_id", "body"].includes(key),
            )
          )
            throw new EditError("invalid_request");
          return { piece_id: change.piece_id, body: text(change.body) };
        }
        if (
          Object.keys(change).some(
            (key) => !["piece_id", "old_text", "new_text"].includes(key),
          )
        )
          throw new EditError("invalid_request");
        return {
          piece_id: change.piece_id,
          old_text: text(change.old_text),
          new_text: text(change.new_text),
        };
      }
      if (
        Object.keys(change).some((key) => !["after", "body"].includes(key)) ||
        ("after" in change &&
          change.after !== null &&
          typeof change.after !== "string")
      )
        throw new EditError("invalid_request");
      return {
        body: text(change.body),
        ...("after" in change ? { after: change.after as string | null } : {}),
      };
    } catch (error) {
      if (error instanceof EditError) throw new EditError(error.code, index);
      throw error;
    }
  });
  return { changes, tags };
}

// Indices passed to Y.Text are UTF-16 offsets; compare code points first so
// trimming a common edge never bisects a surrogate pair.
function narrow(text: Y.Text, offset: number, old: string, next: string) {
  const a = Array.from(old),
    b = Array.from(next);
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const prefix = a.slice(0, start).join("").length;
  const remove = a.slice(start, a.length - end).join("").length;
  const insert = b.slice(start, b.length - end).join("");
  if (remove) text.delete(offset + prefix, remove);
  if (insert) text.insert(offset + prefix, insert);
}

// Hirschberg LCS: quadratic time, linear auxiliary space. Strip common lines
// first, making a small edit in a large article inexpensive.
function matches(a: string[], b: string[]): [number, number][] {
  const score = (x: string[], y: string[]) => {
    let row = new Uint32Array(y.length + 1);
    for (const line of x) {
      const next = new Uint32Array(y.length + 1);
      for (let j = 0; j < y.length; j++)
        next[j + 1] =
          line === y[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]);
      row = next;
    }
    return row;
  };
  if (!a.length || !b.length) return [];
  if (a.length === 1) {
    const j = b.indexOf(a[0]);
    return j < 0 ? [] : [[0, j]];
  }
  const mid = Math.floor(a.length / 2);
  const left = score(a.slice(0, mid), b);
  const right = score(a.slice(mid).reverse(), [...b].reverse());
  let split = 0;
  for (let j = 1; j <= b.length; j++)
    if (left[j] + right[b.length - j] > left[split] + right[b.length - split])
      split = j;
  return [
    ...matches(a.slice(0, mid), b.slice(0, split)),
    ...matches(a.slice(mid), b.slice(split)).map(([i, j]): [number, number] => [
      i + mid,
      j + split,
    ]),
  ];
}

function edit(text: Y.Text, next: string) {
  const old = text.toString();
  if (old === next) return;
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = lines(old),
    b = lines(next);
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  if ((a.length - start - end) * (b.length - start - end) > 10_000_000) {
    narrow(
      text,
      a.slice(0, start).join("").length,
      a.slice(start, a.length - end).join(""),
      b.slice(start, b.length - end).join(""),
    );
    return;
  }
  const anchors: [number, number][] = [
    ...matches(
      a.slice(start, a.length - end),
      b.slice(start, b.length - end),
    ).map(([i, j]): [number, number] => [i + start, j + start]),
    [a.length - end, b.length - end],
  ];
  let ai = start,
    bi = start,
    offset = a.slice(0, start).join("").length;
  for (const [i, j] of anchors) {
    const before = a.slice(ai, i).join(""),
      after = b.slice(bi, j).join("");
    if (i - ai === j - bi) {
      let lineOffset = offset;
      for (let k = 0; k < i - ai; k++) {
        narrow(text, lineOffset, a[ai + k], b[bi + k]);
        lineOffset += b[bi + k].length;
      }
    } else narrow(text, offset, before, after);
    offset += after.length + (a[i]?.length ?? 0);
    ai = i + 1;
    bi = j + 1;
  }
}

export function buildAgentEdit(base: Base, input: unknown) {
  const source_head = base.through;
  const doc = new Y.Doc({ gc: false });
  try {
    const request = parseRequest(input);
    const original =
      typeof base.data === "string"
        ? Buffer.from(base.data, "base64")
        : base.data;
    Y.applyUpdate(doc, original);
    const vector = Y.encodeStateVector(doc);
    const structure = base.structure
      ? structuredClone(base.structure)
      : undefined;
    const initialStructure = JSON.stringify(structure);
    if (!structure && request.tags !== undefined)
      throw new EditError("legacy_draft");
    if (structure && request.tags !== undefined) structure.tags = request.tags;
    const expected = new Map<string, string>(
      structure
        ? (base.pieces ?? []).map((piece) => [piece.id, piece.body])
        : [["body", base.markdown]],
    );
    const before: Record<string, string> = {};
    const created_piece_ids: string[] = [];
    for (const [index, change] of request.changes.entries()) {
      if (!("piece_id" in change)) {
        if (!structure) throw new EditError("legacy_draft", index);
        const at =
          change.after === undefined
            ? structure.piece_ids.length - 1
            : change.after === null
              ? -1
              : structure.piece_ids.indexOf(change.after);
        if (change.after != null && at < 0)
          throw new EditError("piece_not_found", index, change.after);
        const id = randomUUID();
        structure.piece_ids.splice(at + 1, 0, id);
        expected.set(id, change.body);
        created_piece_ids.push(id);
        continue;
      }
      const id = change.piece_id;
      if (!expected.has(id)) throw new EditError("piece_not_found", index, id);
      const old = expected.get(id) ?? "";
      if (!Object.hasOwn(before, id)) before[id] = old;
      let next: string;
      if ("body" in change) next = change.body;
      else {
        const at = old.indexOf(change.old_text);
        if (at < 0) throw new EditError("text_not_found", index, id);
        if (!change.old_text || old.indexOf(change.old_text, at + 1) >= 0)
          throw new EditError("text_not_unique", index, id);
        next =
          old.slice(0, at) +
          change.new_text +
          old.slice(at + change.old_text.length);
      }
      expected.set(id, next);
    }
    for (const id of Object.keys(before))
      if (expected.get(id) === before[id]) delete before[id];
    const changed = initialStructure !== JSON.stringify(structure);
    if (!changed && !Object.keys(before).length)
      return { source_head, unchanged: true as const };
    if (
      [...expected.values()].reduce(
        (bytes, body) => bytes + Buffer.byteLength(body),
        0,
      ) >
      512 * 1024
    )
      throw new EditError("too_large");
    if (
      structure &&
      Buffer.byteLength(JSON.stringify(structure.piece_ids)) > 64 * 1024
    )
      throw new EditError("invalid_request");
    doc.transact(() => {
      for (const [id, body] of expected)
        edit(doc.getText(structure ? `piece:${id}` : "body"), body);
    });
    const data = Buffer.from(Y.encodeStateAsUpdate(doc, vector));
    const digest = createHash("sha256").update(data).digest("hex");
    const result = reconstructDraft({
      protocol: base.protocol,
      generation: base.generation,
      format: base.format,
      structure,
      through: source_head + 1,
      checkpoint: { data: original, digest: base.digest, through: source_head },
      updates: [{ data, digest, sequence: source_head + 1 }],
    });
    const actual = new Map(
      result.pieces
        ? result.pieces.map((piece) => [piece.id, piece.body])
        : [["body", result.markdown]],
    );
    for (const [id, body] of expected)
      if (actual.get(id) !== body)
        throw new Error("Agent edit reconstruction mismatch");
    return {
      source_head,
      data: data.toString("base64"),
      digest,
      body_bytes: result.bodyBytes,
      ...(changed && structure
        ? {
            structure: {
              piece_ids: structure.piece_ids,
              tags: structure.tags,
            },
          }
        : {}),
      changed_piece_ids: Object.keys(before),
      created_piece_ids,
      before,
    };
  } catch (error) {
    if (error instanceof EditError)
      return {
        source_head,
        error: {
          code: error.code,
          ...(error.change_index === undefined
            ? {}
            : { change_index: error.change_index }),
          ...(error.piece_id === undefined ? {} : { piece_id: error.piece_id }),
        },
      };
    if (error instanceof MarkdownTooLargeError)
      return { source_head, error: { code: "too_large" } };
    throw error;
  } finally {
    doc.destroy();
  }
}
