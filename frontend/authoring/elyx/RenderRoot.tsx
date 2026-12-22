import { isValidElement, type ReactNode } from "react";
import { DraftArticleMenu } from "../DraftArticleMenu";
import { DraftNavigation } from "../DraftNavigation";
import { PastDiaryAction } from "../PastDiaryAction";
import "../homeLoading.css";
import "../styles.css";
import "../universeGraph.css";
import "../cardHome.css";
import "../homeCards.css";
import "../draftEditor.css";
import "../draftAdministration.css";
import "../authoringTheme.css";

// Keep first paint aligned with browser behavior where the renderer differs.
const previewStyles = `
  .elyx-preview .cf { background: var(--canvas); }
  .elyx-preview .cf-media:has(.generated-cover) .cf-cover-caption {
    position: absolute;
    inset-inline: 0;
    inset-block-end: 0;
    z-index: 2;
  }
  .elyx-preview .draft-article-menu__popup { display: none; }
  .elyx-preview .draft-navigation__brand {
    font-family: var(--authoring-font-mono);
    font-size: 0.8125rem;
    line-height: 1.5;
  }
  @media (max-width: 56rem) {
    .elyx-preview .draft-navigation__brand { min-width: 100%; }
  }
`;

export function RenderRoot({ children }: { children: ReactNode }) {
  const isAuthoring =
    isValidElement(children) &&
    [DraftArticleMenu, DraftNavigation, PastDiaryAction].some(
      (component) => children.type === component,
    );

  // Reuse the app's palette scopes without the page shells' layout.
  return (
    <div
      className={`elyx-preview ${isAuthoring ? "draft-admin" : "draft-preview__document"}`}
      style={{ display: "contents" }}
    >
      <style>{previewStyles}</style>
      {children}
    </div>
  );
}
