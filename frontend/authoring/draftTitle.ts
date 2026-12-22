import type { DraftMetadata } from "./draftMetadata";

export function draftDisplayTitle(metadata: DraftMetadata): string {
  return metadata.page_type === "date"
    ? metadata.diary_heading?.trim() || metadata.title || metadata.page_date
    : metadata.title;
}

export function draftMetadataForTitle(
  title: string,
): Pick<DraftMetadata, "title" | "page_type" | "page_date"> {
  const date = title.trim();
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  return {
    title,
    page_type: isDate ? "date" : "named",
    page_date: isDate ? date : "",
  };
}

export function hasCustomDiaryTitle(metadata: DraftMetadata): boolean {
  return (
    metadata.page_type === "date" &&
    metadata.title.trim() !== metadata.page_date
  );
}

// The title becomes the public URL. These are the server's rules
// (names.rb) that an author can break while typing, worded as in
// draft_publication.rb, so they show before anything is sent.
export function titleUrlProblem(title: string): string {
  const name = title.trim();
  if (!name) return "タイトルを入力してください。";
  if (/[?#<>\\\r\n]/.test(name))
    return "タイトルに ? # < > \\ と改行は使えません。";
  if (name.includes("[[") || name.includes("]]") || name.startsWith("---"))
    return "タイトルに「[[」「]]」を含めたり、「---」で始めたりはできません。";
  return "";
}
