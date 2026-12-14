import assert from "node:assert/strict";
import test from "node:test";
import { type Article, buildRows, serverStatus } from "./articleRows";
import type { LocalDraftSummary } from "./draftSession";

const metadata = {
  title: "題",
  page_type: "named",
  page_date: "",
  cover_mode: "auto",
  cover_image_url: null,
};
const article = (id: string, updated_at: string): Article => ({
  id,
  head: 1,
  metadata: { ...metadata, title: id },
  updated_at,
  published_at: null,
  webmention_count: null,
  public_route: null,
  public_hash: null,
  state: "draft",
  publication: null,
});
const saved = (
  id: string,
  options: { pending: boolean; cursor: number },
): LocalDraftSummary => ({
  id,
  metadata: { ...metadata, title: id },
  contentHash: "",
  ...options,
});
const page = [
  article("server-new", "2026-09-20T00:00:00Z"),
  article("server-old", "2026-09-19T00:00:00Z"),
];

test("a draft that only this device holds stays at the top while more server pages remain", () => {
  const rows = buildRows({
    articles: page,
    local: [saved("device-only", { pending: true, cursor: 0 })],
    cursor: "next-page",
    available: true,
    query: "",
  });

  assert.deepEqual(
    rows.map((row) => row.id),
    ["device-only", "server-new", "server-old"],
  );
  assert.equal(rows[0]?.localOnly, true);
});

test("a draft the server already acknowledged is not reported as device-only before its page loads", () => {
  const rows = buildRows({
    articles: page,
    local: [saved("on-a-later-page", { pending: false, cursor: 7 })],
    cursor: "next-page",
    available: true,
    query: "",
  });

  assert.deepEqual(
    rows.map((row) => row.id),
    ["server-new", "server-old"],
  );
});

test("a device draft loses its device-only row once the server page that holds it arrives", () => {
  const rows = buildRows({
    articles: [...page, article("device-only", "2026-09-01T00:00:00Z")],
    local: [saved("device-only", { pending: true, cursor: 0 })],
    cursor: null,
    available: true,
    query: "",
  });

  assert.equal(rows.filter((row) => row.id === "device-only").length, 1);
  assert.equal(
    rows.find((row) => row.id === "device-only")?.localOnly,
    undefined,
  );
});

test("every saved draft missing from the server is listed once all pages are loaded", () => {
  const rows = buildRows({
    articles: page,
    local: [saved("old-copy", { pending: false, cursor: 3 })],
    cursor: null,
    available: true,
    query: "",
  });

  assert.equal(rows.find((row) => row.id === "old-copy")?.localOnly, true);
});

test("the list tells apart a draft never sent from one with unsent edits to a server draft", () => {
  const rows = buildRows({
    articles: page,
    local: [
      saved("never-sent", { pending: true, cursor: 0 }),
      saved("edited-offline", { pending: true, cursor: 4 }),
    ],
    cursor: "next-page",
    available: true,
    query: "",
  });
  const label = (id: string) => {
    const row = rows.find((candidate) => candidate.id === id);
    return row && serverStatus(row, true).label;
  };

  assert.equal(label("never-sent"), "端末のみ");
  assert.equal(label("edited-offline"), "未送信あり");
});
