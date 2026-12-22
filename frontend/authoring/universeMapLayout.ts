import type { Cluster, Connection, Lane } from "./universeConnections";

export type Position = { x: number; y: number };
type Point = Position & {
  item: Connection;
  parent?: Connection;
  members?: Connection[];
  above?: boolean;
};

// The positions depend on the available relationships, never on the selection.
// The list exposes every member, including links outside the map.
export function mapLayout(clusters: Cluster[], mobile: boolean, lane: Lane) {
  const points: Point[] = [];
  const primary = clusters[0];
  const topics = clusters
    .filter((cluster) => cluster.hub && cluster.hub.kind !== "date")
    .slice(0, 3);
  const dates = clusters
    .filter((cluster) => cluster.hub?.kind === "date")
    .slice(0, 2);
  const incoming = clusters.find((cluster) => !cluster.hub)?.entries ?? [];
  // A destination can itself link to another destination. Reuse its dot
  // for both links instead of drawing a second copy as a photo.
  const destinations = new Set(
    [...topics, ...dates].map((group) => group.hub?.href),
  );
  const separatePage = (item: Connection) => !destinations.has(item.href);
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
  // Two sources approach the same destination from opposite sides.
  // Reserve the bottom row for secondary links, away from the main arrows.
  const root = { x: 16, y: mobile ? 40 : 41 };
  if (mobile) {
    if (lane === "topics") {
      addHub(primary, 50, 29, true);
      addPage(primary.entries.find(separatePage), 84, 40, primary.hub);
      addHub(topics[1], 65, 79);
      addHub(topics[2], 32, 79);
    } else {
      addPage(primary.entries[0] ?? primary.hub, 51, 29);
      addPage(primary.entries[1], 84, 54);
    }
    return { root, points };
  }

  const main = topics[0] ?? dates[0];
  const mixed = topics.length > 0 && dates.length > 0;
  addHub(main, 50, 25, true);
  if (mixed) {
    addHub(topics[1], 45, 61);
    addHub(topics[2], 14, 72);
    addHub(dates[0], 66, 83);
    addHub(dates[1], 35, 83);
  } else {
    addHub(topics[1] ?? dates[1], 60, 79);
    addHub(topics[2], 28, 79);
  }

  // Only place sources whose destination is visible. An omitted destination
  // must never turn a backlink into a direct link to the current article.
  const slots = !main
    ? [
        [84, 36],
        [62, 72],
        [48, 18],
      ]
    : topics.length + dates.length > 1
      ? [
          [84, 41],
          [87, 72],
        ]
      : [
          [84, 41],
          [36, 73],
          [64, 73],
        ];
  const shown = new Set<string>();
  function place(entries: Connection[], parent?: Connection) {
    for (const item of entries) {
      if (shown.size === slots.length) break;
      if (!separatePage(item) || shown.has(item.href)) continue;
      const [x, y] = slots[shown.size];
      addPage(item, x, y, parent);
      shown.add(item.href);
    }
  }
  if (main) place(main.entries.slice(0, 1), main.hub);
  for (const group of dates) place(group.entries, group.hub);
  place(incoming);
  for (const group of topics) place(group.entries, group.hub);
  return { root, points };
}

export type MapLayout = ReturnType<typeof mapLayout>;

export type MapSize = { width: number; height: number; rem: number };

// Work in CSS pixels so a wide map never stretches the arrowhead. The end
// tangent of the curve points at the destination's center. Stop its shaft
// inside the filled tip, leaving space for the circle and its focus ring.
export function linkPath(
  from: Position,
  to: Position,
  root: Position,
  size: MapSize,
  clearance: number,
  arrow: number,
) {
  const x = (from.x * size.width) / 100;
  const y = (from.y * size.height) / 100;
  const endX = (to.x * size.width) / 100;
  const endY = (to.y * size.height) / 100;
  const dx = endX - x;
  const dy = endY - y;
  const start = `M${x} ${y}`;
  const end = `${endX} ${endY}`;
  const side = Math.sign(dx);
  // Curves without a tag in the middle have no arrow: two articles
  // from the same weekday do not necessarily link to each other.
  if (!arrow) {
    const bend = dy < 0 ? -size.height * 0.24 : size.height * 0.35;
    return `${start} Q${x + dx / 2} ${y + dy / 2 + bend} ${end}`;
  }

  let cx = x + dx / 2;
  let cy = y + dy / 2;
  let prefix = "Q";
  if (to === root) {
    // Keep incoming paths on their own side of the current article.
    cy += (dy >= 0 ? -1 : 1) * size.height * 0.28;
  } else if (dy < 0 && Math.abs(dx) > Math.abs(dy)) {
    cy = endY;
  } else if (from === root && dy > 0 && Math.abs(dx) < size.width * 0.15) {
    // Loop around the outside of the root's caption.
    cx = x - size.width * 0.15;
    prefix = `C${cx} ${y + dy * 0.45}`;
    cy = endY - dy * 0.17;
  } else if (from.y < root.y && to.y > 80) {
    // Go around the middle link instead of crossing its dot.
    cx = endX + dx * 0.32;
  } else if (from === root && to.y > 80) {
    // Approach the calendar row from the left, below the other labels.
    prefix = `C${x + Math.min(dx * 0.7, size.width * 0.13)} ${y + dy * 0.52}`;
    cx = endX - dx * 0.42;
    cy = endY - dy * 0.1;
  } else if (dy > 0 && from.y === root.y) {
    // Leave a photo sideways, clear of the date directly underneath.
    const steep = Math.abs(dy) > Math.abs(dx) * 0.8;
    prefix = `C${x + dx * (steep ? 0.8 : 0.48)} ${y + dy * 0.28}`;
    cx = endX - dx * (steep && from === root ? 0.12 : 0.4);
    cy = endY - dy * (steep ? 0.45 : 0.12);
  } else if (dy > 0) {
    // A link between destinations leaves the upper one vertically.
    cx = x;
  } else {
    cx -= side * Math.min(size.width * 0.085, Math.abs(dy) * 0.37);
  }
  const vx = endX - cx;
  const vy = endY - cy;
  const trim = Math.min((clearance + 0.48 * arrow) / Math.hypot(vx, vy), 0.94);
  return `${start} ${prefix} ${cx} ${cy} ${endX - vx * trim} ${endY - vy * trim}`;
}
