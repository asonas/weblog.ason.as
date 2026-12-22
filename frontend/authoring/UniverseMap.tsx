import { useState } from "react";
import {
  type Cluster,
  type Connection,
  dateText,
  diaryDate,
  distanceLabel,
  imageSource,
  type Lane,
} from "./universeConnections";

type Position = { x: number; y: number };
type Point = Position & {
  item: Connection;
  parent?: Connection;
  members?: Connection[];
  above?: boolean;
};

// The positions depend on the available relationships, never on the selection.
// The list exposes every member, including the additional links in each fan.
function layout(clusters: Cluster[], mobile: boolean, lane: Lane) {
  const points: Point[] = [];
  const primary = clusters[0];
  const topics = clusters.filter(
    (cluster) => cluster.hub && cluster.hub.kind !== "date",
  );
  const dates = clusters.filter((cluster) => cluster.hub?.kind === "date");
  const incoming = clusters.find((cluster) => !cluster.hub)?.entries ?? [];
  const addHub = (
    cluster: Cluster | undefined,
    x: number,
    y: number,
    above = false,
  ) => {
    if (cluster?.hub)
      points.push({ x, y, item: cluster.hub, members: cluster.entries, above });
  };
  const addPage = (
    item: Connection | undefined,
    x: number,
    y: number,
    parent?: Connection,
  ) => {
    if (item) points.push({ x, y, item, parent });
  };
  if (mobile) {
    if (lane === "topics") {
      addHub(primary, 50, 32, true);
      addPage(primary.entries[0], 84, 43, primary.hub);
      addHub(topics[1], 39, 76);
      addHub(topics[2], 73, 76);
      return { root: { x: 16, y: 43 }, points };
    }
    addPage(primary.entries[0] ?? primary.hub, 50, 30);
    addPage(primary.entries[1], 84, 51);
    return { root: { x: 16, y: 46 }, points };
  }

  const primaryTopic = topics[0];
  const primaryDate = dates[0];
  addHub(primaryTopic, 27, 29, true);
  addHub(topics[1], 28, 74);
  addHub(topics[2], 48, 14, true);
  addHub(primaryDate, 68, 32);
  addHub(dates[1], 71, 74);
  // Fill the three available photo positions once per route. A photo can
  // still have several paths when it also shares a weekday or a topic.
  const slots = [
    [14, 52],
    [84, 15],
    [88, 52],
  ];
  const shown = new Set<string>();
  function place(entries: Connection[], parent?: Connection) {
    for (const item of entries) {
      if (shown.size === slots.length) break;
      if (shown.has(item.href)) continue;
      const [x, y] = slots[shown.size];
      addPage(item, x, y, parent);
      shown.add(item.href);
    }
  }
  if (primaryTopic) place(primaryTopic.entries.slice(0, 1), primaryTopic.hub);
  for (const group of dates) place(group.entries, group.hub);
  place(incoming);
  for (const group of topics) place(group.entries, group.hub);
  return { root: { x: 49, y: 47 }, points };
}

function curve(start: Position, end: Position, bend: number) {
  const x = (start.x + end.x) / 2;
  const y = (start.y + end.y) / 2 + bend;
  return `M${start.x} ${start.y} Q${x} ${y} ${end.x} ${end.y}`;
}

// Small spokes stand for actual related pages omitted from the photo slots.
function Fan({ center, members }: { center: Position; members: Connection[] }) {
  const sample = members.slice(0, 14);
  const dates = sample
    .map((member) => Date.parse(member.page?.created_at || ""))
    .filter(Number.isFinite);
  const newest = Math.max(...dates);
  const oldest = Math.min(...dates);
  return (
    <g className="ug-fan">
      {sample.map((member, index) => {
        const angle = index * 2.4;
        const x = center.x + Math.cos(angle) * (8 + (index % 4));
        const y = center.y + Math.sin(angle) * (12 + (index % 5));
        const date = Date.parse(member.page?.created_at || "");
        const recency =
          newest > oldest && Number.isFinite(date)
            ? (date - oldest) / (newest - oldest)
            : 1;
        return (
          <g key={member.id} opacity={0.4 + recency * 0.6}>
            <path d={`M${center.x} ${center.y} L${x} ${y}`} />
            <circle
              cx={x}
              cy={y}
              r={Math.min(
                0.9,
                0.36 + (member.page?.related_by?.length ?? 1) * 0.13,
              )}
            />
          </g>
        );
      })}
    </g>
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
        <span aria-hidden="true">{Array.from(name)[0]}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 12 4 4 8-8" />
        </svg>
      </span>
      <span className="ug-caption">
        {diaryDate(route) ? (mobile ? dateText(route, true) : route) : name}
      </span>
    </>
  );
}

export function UniverseMap({
  clusters,
  lane,
  mobile,
  route,
  cover,
  selected,
  select,
}: {
  clusters: Cluster[];
  lane: Lane;
  mobile: boolean;
  route: string;
  cover?: string | null;
  selected?: Connection;
  select: (item: Connection) => void;
}) {
  const { root, points } = layout(clusters, mobile, lane);
  const selectedPoint = points.find((point) => point.item.id === selected?.id);
  const shown = new Set(points.map((point) => point.item.href));
  return (
    <fieldset className="ug-map" data-lane={lane} aria-label="記事の関係図">
      <svg
        className="ug-paths"
        aria-hidden="true"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        {points.map(
          (point) =>
            point.members && (
              <Fan
                key={point.item.id}
                center={point}
                members={point.members.filter(
                  (member) => !shown.has(member.href),
                )}
              />
            ),
        )}
        {points.map((point, index) => {
          const start =
            points.find((other) => other.item === point.parent) ?? root;
          const bend = mobile
            ? lane === "topics"
              ? 0
              : index === 0
                ? -31
                : 57
            : point.y < root.y
              ? -16
              : 18;
          return (
            <path
              key={point.item.id}
              className="ug-edge"
              data-kind={point.item.kind}
              data-active={
                point === selectedPoint || selectedPoint?.parent === point.item
              }
              d={curve(start, point, bend)}
            />
          );
        })}
        {points.flatMap((hub) =>
          points
            .filter(
              (point) =>
                point.parent !== hub.item &&
                hub.members?.some((member) => member.href === point.item.href),
            )
            .map((point) => (
              <path
                key={hub.item.id + point.item.id}
                className="ug-edge"
                data-kind={hub.item.kind}
                d={curve(hub, point, 22)}
              />
            )),
        )}
      </svg>
      <div
        className="ug-node ug-current"
        style={{ left: `${root.x}%`, top: `${root.y}%` }}
      >
        <PhotoLabel name={route} route={route} image={cover} mobile={mobile} />
      </div>
      {points.map(({ x, y, item, above, members }, index) => {
        const photo = !members && item.page;
        const offset =
          lane === "dates" && mobile && item.page
            ? distanceLabel(route, item.page.route)
            : "";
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
            aria-pressed={item.id === selected?.id}
            aria-label={label}
            title={label}
            onClick={() => select(item)}
          >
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
                <span className="ug-dot" />
                <span className="ug-caption">
                  {item.label}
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
  );
}
