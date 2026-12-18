import { type JSONContent, Node } from "@tiptap/core";
import { SelectableImage } from "./SelectableImage";

export const ArticleImageTextGroup = Node.create({
  name: "articleImageTextGroup",
  group: "block",
  content: "block+",
  parseHTML: () => [{ tag: "div.article-image-text-group" }],
  renderHTML: () => ["div", { class: "article-image-text-group" }, 0],
  renderMarkdown: (node, helpers) =>
    helpers.renderChildren(node.content || [], "\n\n"),
});

// The block image node is invalid inside a paragraph or heading, and
// ProseMirror rejects every later change to a node with invalid content.
export const InlineArticleImage = SelectableImage.extend({
  name: "inlineArticleImage",
}).configure({ inline: true, allowBase64: false });

export const READING_PREVIEW_NODES = [
  ArticleImageTextGroup,
  InlineArticleImage,
];

const TEXT_BLOCKS = new Set(["paragraph", "heading"]);

function inlineTextBlockImages(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const inline = TEXT_BLOCKS.has(node.type || "");
  return {
    ...node,
    content: node.content.map((child) =>
      inline && child.type === "image"
        ? { ...child, type: InlineArticleImage.name }
        : inlineTextBlockImages(child),
    ),
  };
}

export function groupPreviewImageText(document: JSONContent): JSONContent {
  const content: JSONContent[] = [];
  let group: JSONContent | undefined;
  for (const block of document.content || []) {
    if (
      block.type === "image" &&
      !block.marks?.some((mark) => mark.type === "link")
    ) {
      group = { type: "articleImageTextGroup", content: [block] };
      content.push(group);
    } else if (
      group &&
      block.type === "paragraph" &&
      !block.content?.some((node) => node.type === "image")
    ) {
      group.content?.push(block);
    } else {
      group = undefined;
      content.push(inlineTextBlockImages(block));
    }
  }
  return { ...document, content };
}
