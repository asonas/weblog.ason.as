import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  type Connection,
  dateText,
  diaryDate,
  distanceLabel,
  imageSource,
  type Lane,
} from "./universeConnections";
import {
  linkPath,
  type MapLayout,
  type MapSize,
  type Position,
} from "./universeMapLayout";

function useMapSize() {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<MapSize>({
    width: 752,
    height: 464,
    rem: 16,
  });
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const measure = () => {
      const { width, height } = svg.getBoundingClientRect();
      if (width && height)
        setSize({
          width,
          height,
          rem: Number.parseFloat(getComputedStyle(svg).fontSize),
        });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    measure();
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

type Edge = {
  from: Position;
  to: Position;
  kind: Connection["kind"];
  active: boolean;
  indirect: boolean;
};

function edges({ root, points }: MapLayout, selected?: Connection) {
  const lines: Edge[] = [];
  for (const point of points) {
    const parent = points.find((other) => other.item === point.parent);
    const target = parent ?? root;
    const pointsBack = !!parent || point.item.kind === "incoming";
    lines.push({
      from: pointsBack ? point : root,
      to: pointsBack ? target : point,
      kind: point.item.kind,
      active:
        point.item.id === selected?.id ||
        !!point.members?.some((entry) => entry.id === selected?.id),
      // Mobile date paths omit the tag. The 日記 group describes the
      // article type. Neither implies a direct link between diaries.
      indirect: (!parent && !!point.item.via) || point.item.via === "日記",
    });
    for (const hub of points) {
      if (hub.item === point.parent) continue;
      const member = hub.members?.find(
        (entry) => entry.href === point.item.href,
      );
      if (!member) continue;
      lines.push({
        from: point,
        to: hub,
        kind: hub.item.kind,
        active: member.id === selected?.id,
        indirect: hub.item.label === "日記",
      });
    }
  }
  // Draw tags beneath text links and keep the entire selected route on top.
  const layer = (line: Edge) =>
    line.active ? 2 : line.kind === "date" ? 0 : 1;
  return lines.sort((a, b) => layer(a) - layer(b));
}

function MapPaths({
  layout,
  mobile,
  selected,
}: {
  layout: MapLayout;
  mobile: boolean;
  selected?: Connection;
}) {
  const id = useId();
  const { ref, size } = useMapSize();
  const narrow = size.width <= 352;
  const regular = mobile ? (narrow ? 7 : 8) : 10;
  const lengths = {
    link: regular,
    date: regular,
    active: mobile ? (narrow ? 9 : 11) : 15,
  };
  return (
    <svg ref={ref} className="ug-paths" aria-hidden="true">
      <defs>
        {Object.entries(lengths).map(([tone, length]) => (
          <marker
            key={tone}
            id={`${id}-${tone}`}
            markerWidth={length + 2}
            markerHeight={length + 2}
            markerUnits="userSpaceOnUse"
            refX={length * 0.52}
            refY="0"
            overflow="visible"
            orient="auto"
          >
            <path
              className="ug-tip"
              data-tone={tone}
              strokeLinejoin="round"
              d={`M${length} 0 L0 ${length * 0.48} ${length * 0.23} 0 0 ${-length * 0.48}Z`}
            />
          </marker>
        ))}
      </defs>
      {edges(layout, selected).map(({ from, to, kind, active, indirect }) => {
        const tone = active ? "active" : kind === "date" ? "date" : "link";
        const primary = to === layout.points[0] && layout.points[0]?.above;
        const radius =
          to === layout.root
            ? mobile
              ? 2
              : 2.875
            : primary
              ? mobile
                ? 1.125
                : 1.375
              : 0.65;
        const gap = !mobile && (primary || to === layout.root) ? 15 : 9;
        const d = linkPath(
          from,
          to,
          layout.root,
          size,
          size.rem * radius + gap,
          indirect ? 0 : lengths[tone],
        );
        return (
          <g key={`${from.x},${from.y}:${to.x},${to.y}`} data-tone={tone}>
            {tone !== "date" && <path className="ug-bridge" d={d} />}
            <path
              className="ug-edge"
              data-kind={kind}
              data-active={active}
              markerEnd={indirect ? undefined : `url(#${id}-${tone})`}
              d={d}
            />
          </g>
        );
      })}
    </svg>
  );
}

function DestinationIcon({ item }: { item: Connection }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {item.kind === "date" ? (
        <path d="M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M7 3v4m10-4v4M7 15h3" />
      ) : item.kind === "external" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </>
      ) : (
        <path d="M10 13.5a4.8 4.8 0 0 0 7 .2l3-3a4.85 4.85 0 0 0-6.85-6.85l-1.7 1.7M14 10.5a4.8 4.8 0 0 0-7-.2l-3 3a4.85 4.85 0 0 0 6.85 6.85l1.7-1.7" />
      )}
    </svg>
  );
}

export function UniversePhoto({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState<string>();
  const url = imageSource(src);
  if (!url || failed === url) return null;
  return <img src={url} alt="" loading="lazy" onError={() => setFailed(url)} />;
}

function PhotoLabel({
  name,
  route,
  image,
  mobile,
}: {
  name: string;
  route: string;
  image?: string | null;
  mobile: boolean;
}) {
  return (
    <>
      <span className="ug-photo">
        <UniversePhoto src={image} />
        <svg className="ug-page" viewBox="0 0 32 32" aria-hidden="true">
          <path d="M18 3H8a2 2 0 0 0-2 2v22a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V11zM18 3v7a1 1 0 0 0 1 1h7m-15 5h10m-10 5h7" />
        </svg>
        <svg className="ug-check" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 12 4 4 8-8" />
        </svg>
      </span>
      <span className="ug-caption">
        {diaryDate(route) ? (mobile ? dateText(route, true) : route) : name}
      </span>
    </>
  );
}

function SelectedPath({
  route,
  selected,
  mobile,
}: {
  route: string;
  selected: Connection;
  mobile: boolean;
}) {
  const date = (value: string) =>
    mobile && diaryDate(value) ? value.slice(5).replace("-", "/") : value;
  const source = selected.page?.route;
  const destination =
    selected.kind === "external"
      ? new URL(selected.href).hostname
      : source && diaryDate(source)
        ? date(source)
        : selected.label;
  const incoming = selected.kind === "incoming";
  const current = diaryDate(route) ? date(route) : "いまの記事";
  const via = selected.via;
  return (
    <div className="ug-path-summary" aria-hidden="true">
      <small>選択中の経路</small>
      <span>{current}</span>
      <b>{incoming ? "←" : "→"}</b>
      {via && (
        <>
          <span className="ug-via" data-calendar={selected.kind === "date"}>
            {via}
          </span>
          <b>←</b>
        </>
      )}
      <span title={destination}>{destination}</span>
    </div>
  );
}

export function UniverseMap({
  layout,
  lane,
  mobile,
  route,
  cover,
  selected,
  select,
}: {
  layout: MapLayout;
  lane: Lane;
  mobile: boolean;
  route: string;
  cover?: string | null;
  selected?: Connection;
  select: (item: Connection) => void;
}) {
  const { root, points } = layout;
  const selectedPoint =
    points.find((point) => point.item.id === selected?.id) ??
    points.find((point) => point.item.href === selected?.href);
  return (
    <div className="ug-diagram">
      <fieldset className="ug-map" data-lane={lane} aria-label="記事の関係図">
        <MapPaths layout={layout} mobile={mobile} selected={selected} />
        <div
          className="ug-node ug-current"
          style={{ left: `${root.x}%`, top: `${root.y}%` }}
        >
          {!(mobile && lane === "dates") && (
            <span className="ug-role">いまの記事</span>
          )}
          <PhotoLabel
            name={route}
            route={route}
            image={cover}
            mobile={mobile}
          />
        </div>
        {points.map(({ x, y, item, above, members }, index) => {
          const photo = !members && item.page;
          const offset =
            lane === "dates" && mobile && item.page
              ? distanceLabel(route, item.page.route)
              : "";
          const role = above
            ? item.kind === "date"
              ? "日付タグ"
              : item.kind === "external"
                ? "外部リンク"
                : mobile
                  ? "リンク先"
                  : "本文のリンク先"
            : photo && y === root.y && item.via && item.via !== "日記"
              ? mobile || item.via.length > 6
                ? "リンク元"
                : `「${item.via}」へのリンク元`
              : undefined;
          const label =
            photo && diaryDate(photo.route)
              ? dateText(photo.route) +
                (item.label !== photo.route ? ` ${item.label}` : "")
              : item.label;
          return (
            <button
              key={item.id}
              type="button"
              className="ug-node"
              data-kind={item.kind}
              data-above={above}
              data-hub={!photo}
              style={{ left: `${x}%`, top: `${y}%` }}
              aria-pressed={item === selectedPoint?.item}
              aria-label={label}
              aria-description={role}
              title={label}
              onClick={() => select(item)}
            >
              {role && !above && <span className="ug-role">{role}</span>}
              {offset && (
                <span className="ug-offset" data-first={index === 0}>
                  {offset}
                </span>
              )}
              {photo ? (
                <PhotoLabel
                  name={item.label}
                  route={photo.route}
                  image={photo.image_url}
                  mobile={mobile}
                />
              ) : (
                <>
                  <span className="ug-dot">
                    {above && <DestinationIcon item={item} />}
                  </span>
                  <span className="ug-caption">
                    {role && (!mobile || item.label.length <= 7) && (
                      <span className="ug-role">{role}</span>
                    )}
                    {item.kind === "external"
                      ? new URL(item.href).hostname
                      : item.label}
                    {item.kind === "external" && (
                      <span aria-hidden="true"> ↗</span>
                    )}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </fieldset>
      {selected && !(mobile && lane === "dates") && selected.via !== "日記" && (
        <SelectedPath route={route} selected={selected} mobile={mobile} />
      )}
    </div>
  );
}
