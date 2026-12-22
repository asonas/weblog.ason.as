export type DraftMetadata = {
  title: string;
  diary_heading: string;
  page_type: string;
  page_date: string;
  cover_mode: string;
  cover_image_url: string | null;
};

export const DEFAULT_METADATA: DraftMetadata = {
  title: "",
  diary_heading: "",
  page_type: "named",
  page_date: "",
  cover_mode: "auto",
  cover_image_url: null,
};

export const METADATA_FIELDS = Object.keys(
  DEFAULT_METADATA,
) as (keyof DraftMetadata)[];
