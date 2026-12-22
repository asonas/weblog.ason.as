import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { DEFAULT_METADATA } from "./draftMetadata";
import { draftContentHash, draftRoute } from "./draftSession";
import {
  draftDisplayTitle,
  draftMetadataForTitle,
  hasCustomDiaryTitle,
  titleUrlProblem,
} from "./draftTitle";

test("names the title problems that would stop publication", () => {
  assert.equal(titleUrlProblem("  "), "タイトルを入力してください。");
  assert.equal(
    titleUrlProblem("なぜ?"),
    "タイトルに ? # < > \\ と改行は使えません。",
  );
  assert.equal(
    titleUrlProblem("[[リンク]]の話"),
    "タイトルに「[[」「]]」を含めたり、「---」で始めたりはできません。",
  );
  assert.equal(titleUrlProblem("普通の記事"), "");
  assert.equal(titleUrlProblem("2026-09-22"), "");
});

test("display headings never take part in diary routing or named titles", () => {
  const day = "2026-09-22";
  const metadata = {
    ...DEFAULT_METADATA,
    ...draftMetadataForTitle(day),
    diary_heading: "雨 #1?",
  };
  assert.equal(draftDisplayTitle(metadata), "雨 #1?");
  assert.equal(draftRoute(metadata), day);
  assert.equal(titleUrlProblem(draftRoute(metadata)), "");
  assert.equal(hasCustomDiaryTitle(metadata), false);
  assert.equal(draftDisplayTitle({ ...metadata, diary_heading: "　 " }), day);
  assert.equal(
    draftDisplayTitle({ ...metadata, ...draftMetadataForTitle("別の記事") }),
    "別の記事",
  );
});

test("diaries with no heading and named articles retain their published hashes", async () => {
  const day = "2026-09-22";
  const metadata = { ...DEFAULT_METADATA, ...draftMetadataForTitle(day) };
  const old = ["本文", day, "date", "auto", null, day];
  const pieces = {
    format: "pieces" as const,
    pieces: [{ id: "one", body: "本文" }],
    tags: ["日記"],
  };
  const hash = (list: unknown[]) =>
    createHash("sha256").update(JSON.stringify(list)).digest("hex");
  assert.equal(await draftContentHash("本文", metadata), hash(old));
  assert.equal(
    await draftContentHash(
      "本文",
      { ...metadata, diary_heading: "　 " },
      pieces,
    ),
    hash([...old, pieces]),
  );
  assert.equal(
    await draftContentHash(
      "本文",
      { ...metadata, diary_heading: " 表題 " },
      pieces,
    ),
    hash([...old, "表題", pieces]),
  );
  assert.equal(
    await draftContentHash("本文", {
      ...DEFAULT_METADATA,
      title: "記事",
      diary_heading: "表題",
    }),
    hash(["本文", "記事", "named", "auto", null]),
  );
});

test("treats a renamed diary as a named article", () => {
  assert.deepEqual(draftMetadataForTitle("テストの記事です。"), {
    title: "テストの記事です。",
    page_type: "named",
    page_date: "",
  });
  assert.equal(
    hasCustomDiaryTitle({
      title: "テストの記事です。",
      diary_heading: "",
      page_type: "date",
      page_date: "2026-09-22",
      cover_mode: "auto",
      cover_image_url: null,
    }),
    true,
  );
});

test("keeps an ISO date title as a diary", () => {
  assert.deepEqual(draftMetadataForTitle("2026-09-22"), {
    title: "2026-09-22",
    page_type: "date",
    page_date: "2026-09-22",
  });
});
