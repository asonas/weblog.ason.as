import { Fragment, type ReactNode } from "react";
import { PastDiaryAction } from "./PastDiaryAction";

// Regen Icons, MIT: ./regen-icons-LICENSE.txt
const licenseUrl = new URL("./regen-icons-LICENSE.txt", import.meta.url).href;

const LINKS = [
  {
    key: "new",
    href: "/draft-editor",
    label: "記事を書く",
    name: "新しい記事を書く",
    path: "M4 18.4L4 16.83A2 2 0 0 1 4.59 15.41L14.59 5.41A2 2 0 0 1 17.41 5.41L18.59 6.59A2 2 0 0 1 18.59 9.41L8.59 19.41A2 2 0 0 1 7.17 20L5.6 20A1.6 1.6 0 0 1 4 18.4ZM13 7L17 11",
  },
  {
    key: "diary",
    href: "/authoring/articles?daily=1",
    label: "日記を書く",
    name: "今日の日記を書く",
    path: "M5 5H19A2 2 0 0 1 21 7V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V7A2 2 0 0 1 5 5ZM3 10L21 10M8 3L8 7M16 3L16 7M8 15.5L16 15.5M12 13L12 18",
  },
  {
    key: "articles",
    href: "/authoring/articles",
    label: "記事",
    name: "記事の管理（記事一覧）",
    path: "M12.38 3L6.5 3A1.5 1.5 0 0 0 5 4.5L5 19.5A1.5 1.5 0 0 0 6.5 21L17.5 21A1.5 1.5 0 0 0 19 19.5L19 9.62A1.5 1.5 0 0 0 18.56 8.56L13.44 3.44A1.5 1.5 0 0 0 12.38 3ZM13 4L13 8A1 1 0 0 0 14 9L18 9M9 13L15 13M9 17L15 17",
  },
  {
    key: "webmentions",
    href: "/authoring/webmentions",
    label: "Webmention",
    name: "Webmentionを管理",
    path: "M8.5 15.5L6 18A3.54 3.54 0 0 1 1 13L5 9A3.54 3.54 0 0 1 10 9M15.5 8.5L18 6A3.54 3.54 0 0 1 23 11L19 15A3.54 3.54 0 0 1 14 15M8 12H16",
  },
  {
    key: "devices",
    href: "/authoring/devices",
    label: "端末",
    name: "端末を管理",
    path: "M8 3H16A2 2 0 0 1 18 5V19A2 2 0 0 1 16 21H8A2 2 0 0 1 6 19V5A2 2 0 0 1 8 3ZM10 17H14",
  },
  {
    key: "home",
    href: "/",
    label: "ホーム",
    name: "ホーム（公開サイトへ戻る）",
    path: "M4 11L10.68 5.15A2 2 0 0 1 13.32 5.15L20 11M6 10L6 18A2 2 0 0 0 8 20L16 20A2 2 0 0 0 18 18L18 10",
  },
];

export function DraftNavigation({ children }: { children?: ReactNode }) {
  const links = [
    LINKS[1],
    LINKS[0],
    LINKS[2],
    LINKS[3],
    LINKS[4],
    {
      key: "agents",
      href: "/authoring/agents",
      label: "エージェント",
      name: "エージェントを管理",
      path: "M8 6H16A3 3 0 0 1 19 9V17A3 3 0 0 1 16 20H8A3 3 0 0 1 5 17V9A3 3 0 0 1 8 6ZM12 3V6M9 11V13M15 11V13M9 16H15M2 11V15M22 11V15",
    },
    LINKS[5],
  ];
  return (
    <nav
      className="draft-navigation draft-navigation--expanded"
      aria-label="執筆メニュー"
    >
      <span className="draft-navigation__brand">weblog.ason.as</span>
      {links.map((link) => {
        const content = (
          <>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d={link.path} />
            </svg>
            <span>{link.key === "articles" ? "記事の管理" : link.label}</span>
          </>
        );
        return (
          <Fragment key={link.href}>
            {link.key === "home" && children}
            <a
              href={link.href}
              data-action={link.key}
              aria-current={
                window.location.pathname === link.href ? "page" : undefined
              }
              className={
                link.key === "webmentions"
                  ? "draft-navigation__webmentions"
                  : undefined
              }
              aria-label={link.name}
              title={link.name}
            >
              {content}
            </a>
            {link.key === "diary" && <PastDiaryAction />}
          </Fragment>
        );
      })}
      <link rel="license" href={licenseUrl} />
    </nav>
  );
}
