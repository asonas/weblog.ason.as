import type { HomePage } from "../CardHome";

export function homePage(
  {
    title = "",
    excerpt = "散歩の途中で見つけたものを、写真と言葉で残しました。",
    kind = "mixed",
  }: {
    title?: string;
    excerpt?: string;
    kind?: "mixed" | "article" | "diary";
  } = {},
  index = 0,
): HomePage {
  const isDiary = kind === "diary" || (kind === "mixed" && index % 2 === 1);
  const date = new Date(Date.UTC(2026, 0, 1 - index)).toISOString();
  const day = date.slice(0, 10);
  return {
    id: `sample-${index + 1}`,
    title: title || (isDiary ? day : "散歩の記録"),
    route: isDiary ? day : `sample-article-${index + 1}`,
    created_at: date,
    updated_at: date,
    excerpt,
    image_url: null,
    is_diary: isDiary,
  };
}
