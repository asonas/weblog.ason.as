import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Context } from "aws-lambda";
import * as Y from "yjs";
import {
  pieceMarkdown,
  receiveStructure,
} from "../../frontend/authoring/draftPieces.js";
import { buildAgentCreate, buildAgentEdit } from "./agentEdit.js";
import { handler } from "./handler.js";
import { migrateArticle } from "./migrateArticle.js";
import { reconstructDraft } from "./reconstruct.js";

const id = "00000000-0000-0000-0000-000000000001";
const other = "00000000-0000-0000-0000-000000000002";

test("agent_create のhandlerはDSQL環境がなくても作成できる", async () => {
  const result = await handler(
    { operation: "agent_create", body: "本文", tags: [] },
    { awsRequestId: "create-test" } as Context,
    () => {},
  );
  assert.ok(result && "data" in result && result.data);
  assert.equal(result.source_head, 0);
});

test("agent_create はDBなしで版1の本文とタグを作る", () => {
  const seed = buildAgentCreate("本文\r\n次の行", ["タグ", "タグ"]);
  assert.ok("data" in seed && seed.data);
  assert.equal(seed.source_head, 0);
  const restored = reconstructDraft({
    protocol: 1,
    generation: 1,
    format: "pieces",
    through: 1,
    structure: {
      revision: 0,
      piece_ids: [seed.piece_id],
      deleted_ids: [],
      tags: ["タグ"],
    },
    updates: [
      {
        data: Buffer.from(seed.data, "base64"),
        digest: seed.digest,
        sequence: 1,
      },
    ],
  });
  assert.deepEqual(restored.pieces, [
    { id: seed.piece_id, body: "本文\n次の行" },
  ]);
  assert.deepEqual(restored.tags, ["タグ"]);
  assert.equal(
    buildAgentCreate("x".repeat(512 * 1024 + 1), []).error?.code,
    "too_large",
  );
  assert.equal(
    buildAgentCreate("body", ["bad\ntag"]).error?.code,
    "invalid_request",
  );
});
function fixture(
  body = "前半の段落です。\n\n後半の文章です。",
  legacy = false,
) {
  const author = new Y.Doc({ gc: false });
  author.clientID = 100;
  const name = legacy ? "body" : `piece:${id}`;
  author.getText(name).insert(0, body);
  const data = Y.encodeStateAsUpdate(author);
  const base = reconstructDraft({
    protocol: 1,
    generation: 1,
    through: 1,
    format: legacy ? "legacy" : "pieces",
    structure: { revision: 0, piece_ids: [id], deleted_ids: [], tags: [] },
    updates: [
      {
        data,
        digest: createHash("sha256").update(data).digest("hex"),
        sequence: 1,
      },
    ],
  });
  author.clientID = 200;
  return { base, author, name };
}
function success(base: ReturnType<typeof reconstructDraft>, request: unknown) {
  const result = buildAgentEdit(base, request);
  assert.ok("data" in result && result.data, JSON.stringify(result));
  return result as Extract<ReturnType<typeof buildAgentEdit>, { data: string }>;
}
function merge(author: Y.Doc, seed: ReturnType<typeof success>, name: string) {
  Y.applyUpdate(author, Buffer.from(seed.data, "base64"));
  return author.getText(name).toString();
}

test("別の段落と同じ文の未送信文字を元の位置に残す", () => {
  for (const same of [false, true]) {
    const { base, author, name } = fixture(
      same ? "今日は晴れです。" : undefined,
    );
    try {
      author.getText(name).insert(same ? 4 : 3, "作者");
      const seed = success(base, {
        changes: [
          { piece_id: id, old_text: same ? "晴れ" : "後半", new_text: "雨" },
        ],
      });
      const body = merge(author, seed, name);
      if (same)
        assert.ok(["今日は作者雨です。", "今日は雨作者です。"].includes(body));
      else assert.equal(body, "前半の作者段落です。\n\n雨の文章です。");
      assert.equal(seed.before[id], base.markdown);
    } finally {
      author.destroy();
    }
  }
});

test("全文の差し替えでも未送信文字の位置を保つ", () => {
  const { base, author, name } = fixture();
  try {
    author.getText(name).insert(3, "作者");
    const seed = success(base, {
      changes: [
        { piece_id: id, body: "前半の段落です。\n\n後半を更新しました。" },
      ],
    });
    assert.equal(
      merge(author, seed, name),
      "前半の作者段落です。\n\n後半を更新しました。",
    );
  } finally {
    author.destroy();
  }
});

test("同じかけらへの変更は順に解決し、元に戻る本文に差分を作らない", () => {
  const { base, author, name } = fixture("元の本文");
  try {
    author.getText(name).insert(2, "作者");
    const seed = success(base, {
      changes: [
        { piece_id: id, old_text: "元", new_text: "仮" },
        { piece_id: id, old_text: "仮", new_text: "元" },
        { body: "追加" },
      ],
    });
    assert.deepEqual(seed.changed_piece_ids, []);
    assert.deepEqual(seed.before, {});
    assert.equal(merge(author, seed, name), "元の作者本文");
  } finally {
    author.destroy();
  }
});

test("追加は末尾、先頭、指定IDの後ろに並び、未送信構造を conflicts に残す", () => {
  const { base, author } = fixture();
  try {
    const seed = success(base, {
      changes: [
        { body: "末尾1" },
        { body: "末尾2" },
        { after: null, body: "先頭" },
        { after: id, body: "直後" },
      ],
      tags: ["タグ"],
    });
    assert.equal(seed.created_piece_ids.length, 4);
    const [a, b, c, d] = seed.created_piece_ids;
    assert.deepEqual(seed.structure?.piece_ids, [c, id, d, a, b]);
    const server = base.structure;
    assert.ok(server);
    assert.ok(seed.structure);
    const remote = { ...server, ...seed.structure, revision: 1 };
    author.getText(`piece:${other}`).insert(0, "未送信");
    const state = receiveStructure(
      {
        server,
        local: { ...server, piece_ids: [id, other] },
        conflicts: [],
        recovery: [],
      },
      remote,
    );
    assert.deepEqual(state.conflicts, [remote]);
    assert.deepEqual(state.local.piece_ids, [id, other]);
    merge(author, seed, `piece:${id}`);
    assert.equal(author.getText(`piece:${other}`).toString(), "未送信");
    assert.equal(
      pieceMarkdown(author, remote),
      `先頭\n\n---\n\n${base.markdown}\n\n---\n\n直後\n\n---\n\n末尾1\n\n---\n\n末尾2\n\n[[タグ]]`,
    );
  } finally {
    author.destroy();
  }
});

test("legacy を更新してから移行できる", () => {
  const { base, author, name } = fixture("古い本文", true);
  try {
    const seed = success(base, {
      changes: [{ piece_id: "body", body: "新しい本文" }],
    });
    merge(author, seed, name);
    const migration = migrateArticle(Y.encodeStateAsUpdate(author), 2, false);
    Y.applyUpdate(author, Buffer.from(migration.data, "base64"));
    assert.equal(
      author.getText(`piece:${migration.piece_ids[0]}`).toString(),
      "新しい本文",
    );
    assert.equal(author.getText("body").toString(), "");
  } finally {
    author.destroy();
  }
});

test("入力エラーは code を返し、途中の成功も適用しない", () => {
  const { base, author } = fixture("aaa");
  try {
    const cases: [unknown, string][] = [
      [null, "invalid_request"],
      [{ changes: [{}] }, "invalid_request"],
      [{ changes: [{ piece_id: id, body: "\ud800" }] }, "invalid_request"],
      [{ changes: [], tags: ["[bad]"] }, "invalid_request"],
      [{ changes: [{ piece_id: other, body: "x" }] }, "piece_not_found"],
      [{ changes: [{ after: other, body: "x" }] }, "piece_not_found"],
      [
        { changes: [{ piece_id: id, old_text: "missing", new_text: "x" }] },
        "text_not_found",
      ],
      [
        { changes: [{ piece_id: id, old_text: "aa", new_text: "x" }] },
        "text_not_unique",
      ],
      [
        { changes: [{ piece_id: id, old_text: "", new_text: "x" }] },
        "text_not_unique",
      ],
      [
        {
          changes: [
            { piece_id: id, body: "x" },
            { piece_id: id, old_text: "missing", new_text: "x" },
          ],
        },
        "text_not_found",
      ],
      [
        { changes: [{ piece_id: id, body: "x".repeat(512 * 1024 + 1) }] },
        "too_large",
      ],
      [
        { changes: [{ piece_id: id, body: "x".repeat(2 * 1024 * 1024 + 1) }] },
        "too_large",
      ],
    ];
    for (const [request, code] of cases) {
      const result = buildAgentEdit(base, request);
      assert.equal(result.error?.code, code);
      assert.equal("data" in result, false);
      assert.equal(author.getText(`piece:${id}`).toString(), "aaa");
      assert.deepEqual(base.data, Y.encodeStateAsUpdate(author));
    }
    const failure = buildAgentEdit(base, cases[9][0]);
    assert.equal(failure.error?.change_index, 1);
    assert.equal(failure.error?.piece_id, id);
  } finally {
    author.destroy();
  }
  const legacy = fixture("aaa", true);
  try {
    for (const request of [
      { changes: [{ body: "x" }] },
      { changes: [], tags: [] },
    ])
      assert.equal(
        buildAgentEdit(legacy.base, request).error?.code,
        "legacy_draft",
      );
  } finally {
    legacy.author.destroy();
  }
});

test("改行を正規化し、サロゲートペアを分割せず、同じ本文では保存しない", () => {
  const { base, author, name } = fixture("先頭\n顔😀です\n不変\n末尾😀\n");
  try {
    assert.equal(
      buildAgentEdit(base, {
        changes: [
          { piece_id: id, body: base.markdown.replaceAll("\n", "\r\n") },
        ],
      }).unchanged,
      true,
    );
    const seed = success(base, {
      changes: [
        { piece_id: id, old_text: "顔😀です\r\n", new_text: "顔😁です\r" },
        { piece_id: id, old_text: "末尾😀", new_text: "末尾😃" },
      ],
    });
    const body = merge(author, seed, name);
    assert.equal(body, "先頭\n顔😁です\n不変\n末尾😃\n");
    assert.equal(body.isWellFormed(), true);
    assert.deepEqual(seed.changed_piece_ids, [id]);
    assert.deepEqual(seed.created_piece_ids, []);
  } finally {
    author.destroy();
  }
});

test("20,000行の全文変更は大まかな差分に切り替える", () => {
  const { base, author, name } = fixture("a\n".repeat(20_000));
  try {
    const body = "b\n".repeat(20_000);
    const started = performance.now();
    const seed = success(base, { changes: [{ piece_id: id, body }] });
    console.log(
      `20,000 lines agent edit: ${(performance.now() - started).toFixed(3)} ms`,
    );
    assert.equal(merge(author, seed, name), body);
  } finally {
    author.destroy();
  }
});
