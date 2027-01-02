import { MarkdownManager } from "@tiptap/markdown";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  groupPreviewImageText,
  READING_PREVIEW_NODES,
} from "./ArticleImageTextGroup";
import {
  ARTICLE_PREVIEW_EXTENSIONS,
  autoCoverImageUrl,
  LineUpdateRail,
} from "./articlePreviewEditor";
import { markExternalArticleLinks } from "./articleReading";
import type { DraftMetadata } from "./draftSession";
import { draftDisplayTitle } from "./draftTitle";
import { installSpoilers } from "./installSpoilers";
import { markdownForEditor } from "./markdown";

const READING_PREVIEW_EXTENSIONS = [
  ...ARTICLE_PREVIEW_EXTENSIONS,
  ...READING_PREVIEW_NODES,
];

const MEDIA_PATTERN =
  /!\[[^\]]*\]\(|:::video |https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|speakerdeck\.com|bsky\.app|x\.com|twitter\.com)\//;

function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return isOnline;
}

type DraftPreviewProps = {
  body: string;
  pieces?: Array<{ id: string; body: string }>;
  tags?: string[];
  metadata: DraftMetadata;
  pageNames: Array<string>;
  sourceBlockIndex: number;
};

export function DraftPreview({
  body,
  pieces,
  tags,
  metadata,
  pageNames,
  sourceBlockIndex,
}: DraftPreviewProps) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (root.current) return installSpoilers(root.current);
  }, []);
  const navigation = useRef<HTMLDivElement>(null);
  const isOnline = useOnlineStatus();
  useEffect(() => {
    const header = document.querySelector<HTMLElement>("body > .site-header");
    const host = navigation.current;
    if (!header || !host) return;
    const next = header.nextSibling;
    host.append(header);
    return () => {
      document.body.insertBefore(header, next);
    };
  }, []);
  const titledDiary =
    metadata.page_type === "date" && !!metadata.diary_heading?.trim();
  const { cover_mode: coverMode, cover_image_url: explicitCover } = metadata;
  const resolvedCoverImageUrl = useMemo(
    () =>
      coverMode === "none"
        ? null
        : coverMode === "explicit"
          ? explicitCover || null
          : autoCoverImageUrl(body),
    [body, coverMode, explicitCover],
  );
  const markdown = useMemo(
    () => new MarkdownManager({ extensions: READING_PREVIEW_EXTENSIONS }),
    [],
  );
  const tagsMarkdown =
    pieces && tags?.length ? tags.map((tag) => `[[${tag}]]`).join(" ") : "";
  const pieceDocument = useMemo(() => {
    if (!pieces) return undefined;
    const content = pieces.flatMap((piece, index) => [
      ...(index ? [{ type: "horizontalRule" }] : []),
      ...(markdown.parse(markdownForEditor(piece.body)).content || []),
    ]);
    const grouped = groupPreviewImageText({ type: "doc", content });
    if (tagsMarkdown)
      grouped.content?.push(
        ...(markdown.parse(markdownForEditor(tagsMarkdown)).content || []),
      );
    return grouped;
  }, [pieces, tagsMarkdown, markdown]);
  const previewDocument = useMemo(
    () =>
      pieceDocument ||
      groupPreviewImageText(markdown.parse(markdownForEditor(body))),
    [body, markdown, pieceDocument],
  );
  const editor = useEditor({
    extensions: READING_PREVIEW_EXTENSIONS,
    content: previewDocument,
    editable: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        "aria-label": "作業版の本文",
        class: "e-content ProseMirror public-article-body",
      },
    },
  });

  useEffect(() => {
    editor?.commands.setContent(previewDocument, { emitUpdate: false });
  }, [editor, previewDocument]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: body replacement updates the editor DOM before link state is applied.
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    markExternalArticleLinks(container);
    const names = new Set(pageNames);
    const wikiLinkNames = new Set(
      Array.from(body.matchAll(/\[\[([^[\]\n]+)\]\]/g), (match) =>
        match[1].trim(),
      ),
    );
    for (const link of container.querySelectorAll<HTMLAnchorElement>(
      '.public-article-body a[href^="/"]',
    )) {
      const name = decodeURIComponent(link.pathname.slice(1));
      if (!wikiLinkNames.has(name)) continue;
      link.classList.add("wiki-link");
      link.classList.toggle("wiki-link--existing", names.has(name));
      link.classList.toggle("wiki-link--missing", !names.has(name));
    }
  }, [body, editor, pageNames]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: body replacement updates block geometry before scroll synchronization.
  useEffect(() => {
    const container = root.current;
    const scroller = container?.closest<HTMLElement>(".draft-preview");
    const blocks = container?.querySelectorAll<HTMLElement>(
      ".public-article-body > :not(.article-image-text-group), .public-article-body > .article-image-text-group > *",
    );
    if (!container || !scroller || !blocks || blocks.length === 0) return;
    const target = blocks[Math.min(sourceBlockIndex, blocks.length - 1)];
    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    scroller.scrollTop +=
      targetRect.top - scrollerRect.top - scroller.clientHeight / 2;
  }, [body, editor, sourceBlockIndex]);

  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const mediaState = (event: Event) => {
      const media = event.target;
      if (!(media instanceof HTMLElement)) return;
      media
        .closest<HTMLElement>(
          ".article-image, .article-video, .youtube-player, .speakerdeck-player, .bluesky-player, .x-post",
        )
        ?.setAttribute(
          "data-media-state",
          event.type === "load" ? "ready" : "failed",
        );
    };
    const openPublishedLink = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const link = target.closest<HTMLAnchorElement>("a[href]");
      if (!link) return;
      event.preventDefault();
      window.open(link.href, "_blank", "noopener,noreferrer");
    };
    container.addEventListener("load", mediaState, true);
    container.addEventListener("error", mediaState, true);
    container.addEventListener("click", openPublishedLink);
    return () => {
      container.removeEventListener("load", mediaState, true);
      container.removeEventListener("error", mediaState, true);
      container.removeEventListener("click", openPublishedLink);
    };
  }, []);

  return (
    <div ref={root} className="draft-preview__document">
      <div ref={navigation} />
      <article
        className="article-workspace article-workspace--reading draft-preview__article"
        data-tags={tagsMarkdown ? "" : undefined}
      >
        <header
          className={`article-reading-header${resolvedCoverImageUrl ? " article-reading-header--covered" : ""}`}
        >
          {resolvedCoverImageUrl && <img src={resolvedCoverImageUrl} alt="" />}
          {titledDiary ? (
            <div className="article-reading-title">
              <time className="article-reading-day" dateTime={metadata.title}>
                {metadata.title}
              </time>
              <h1>{draftDisplayTitle(metadata)}</h1>
            </div>
          ) : (
            <h1>{draftDisplayTitle(metadata).trim() || "無題"}</h1>
          )}
        </header>
        <div className="editor-canvas">
          <div className="editor-shell">
            <LineUpdateRail
              body={body}
              editor={editor}
              updates={[]}
              includesTitle={false}
            />
            <EditorContent editor={editor} />
          </div>
        </div>
      </article>
      {!isOnline && MEDIA_PATTERN.test(body) && (
        <p className="draft-preview__offline-media" role="status">
          オフラインのため画像や埋め込みを表示できません。本文の表示は更新されています。
        </p>
      )}
    </div>
  );
}
