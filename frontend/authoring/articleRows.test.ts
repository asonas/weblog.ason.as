import assert from "node:assert/strict";
import test from "node:test";
import { type Article, buildRows, serverStatus } from "./articleRows";
import type { LocalDraftSummary } from "./draftSession";

const metadata = {
  title: "題",
  diary_heading: "",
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

test("a draft the server already acknowledged is never listed, or offered for deletion, before its page loads", () => {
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

  assert.deepEqual(
    rows.map((row) => row.id),
    ["never-sent", "server-new", "server-old"],
  );
  const neverSent = rows[0];
  assert.equal(neverSent && serverStatus(neverSent, true).label, "端末のみ");
});

test("unsent edits to a server draft show as 未送信あり on the draft's own page", () => {
  const rows = buildRows({
    articles: [...page, article("edited-offline", "2026-09-01T00:00:00Z")],
    local: [saved("edited-offline", { pending: true, cursor: 4 })],
    cursor: null,
    available: true,
    query: "",
  });
  const row = rows.find((candidate) => candidate.id === "edited-offline");

  assert.equal(row?.localOnly, undefined);
  assert.equal(row && serverStatus(row, true).label, "未送信あり");
});

test("a search can find an offline diary heading without assuming it is safe to delete", () => {
  const diary = saved("diary", { pending: true, cursor: 4 });
  diary.metadata = {
    ...metadata,
    page_type: "date",
    title: "2026-09-22",
    page_date: "2026-09-22",
    diary_heading: "午後の散歩 #A",
  };
  const options = {
    articles: [],
    local: [diary],
    cursor: null,
    available: true,
  };
  const [row] = buildRows({ ...options, query: "散歩 #a" });
  assert.equal(row.id, "diary");
  assert.equal(row.state, "unknown");
  assert.equal(serverStatus(row, true).label, "未送信あり");
  assert.equal(row.public_route, null);
  assert.deepEqual(buildRows({ ...options, query: "/2026-09-22" }), [row]);
  assert.deepEqual(buildRows({ ...options, query: "ほかの記事" }), []);
});
