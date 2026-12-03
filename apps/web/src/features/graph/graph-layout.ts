import type { GraphEdge, GraphNode } from "@cheeses/shared";
import {
  type GraphLayout,
  MIN_VIEW_HEIGHT,
  MIN_VIEW_WIDTH,
  type PositionedNode,
  buildRenderedEdges,
  measureNodeBox,
} from "./graph-geometry";

/**
 * Deterministic, dependency-free layout for one connected component:
 * - Size 2: clean horizontal pair with generous edge label gap
 * - Size >= 3: highest-degree hub in center, neighbors on ring(s), then 45-step collision-free relaxation
 */
function layoutComponent(
  componentNodes: readonly GraphNode[],
  componentEdges: readonly GraphEdge[],
  degreeMap: ReadonlyMap<string, number>,
): {
  items: PositionedNode[];
  width: number;
  height: number;
} {
  const sorted = [...componentNodes].sort((a, b) => {
    const degDiff = (degreeMap.get(b.id) ?? 0) - (degreeMap.get(a.id) ?? 0);
    if (degDiff !== 0) return degDiff;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  const boxes = new Map<string, { width: number; height: number }>();
  for (const n of sorted) {
    boxes.set(n.id, measureNodeBox(n.name, false));
  }

  const coords = new Map<string, { x: number; y: number }>();

  if (sorted.length === 2) {
    const [first, second] = sorted as [GraphNode, GraphNode];
    const b1 = boxes.get(first.id)!;
    const b2 = boxes.get(second.id)!;
    const gap = 150;
    coords.set(first.id, { x: 0, y: 0 });
    coords.set(second.id, { x: Math.round((b1.width + b2.width) / 2 + gap), y: 0 });
  } else {
    const hub = sorted[0]!;
    coords.set(hub.id, { x: 0, y: 0 });
    const rest = sorted.slice(1);
    const baseRadiusX = Math.max(210, Math.min(340, rest.length * 46));
    const baseRadiusY = Math.max(145, Math.min(240, rest.length * 34));

    rest.forEach((node, idx) => {
      const ring = idx < 8 ? 0 : 1;
      const ringCount = ring === 0 ? Math.min(8, rest.length) : rest.length - 8;
      const ringIdx = ring === 0 ? idx : idx - 8;
      const angle = -Math.PI / 2 + (ringIdx * 2 * Math.PI) / Math.max(1, ringCount);
      const scale = ring === 0 ? 1 : 1.55;
      coords.set(node.id, {
        x: Math.cos(angle) * baseRadiusX * scale,
        y: Math.sin(angle) * baseRadiusY * scale,
      });
    });

    // Deterministic spring + box-aware repulsion relaxation to prevent overlap
    const edgeSet = componentEdges.map((e) => [e.source_id, e.target_id] as const);
    for (let iter = 0; iter < 45; iter++) {
      const forces = new Map<string, { fx: number; fy: number }>();
      for (const n of sorted) {
        forces.set(n.id, { fx: 0, fy: 0 });
      }

      // Pairwise box-aware repulsion
      for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i]!;
        const ca = coords.get(a.id)!;
        const ba = boxes.get(a.id)!;
        for (let j = i + 1; j < sorted.length; j++) {
          const b = sorted[j]!;
          const cb = coords.get(b.id)!;
          const bb = boxes.get(b.id)!;

          const dx = cb.x - ca.x;
          const dy = cb.y - ca.y;
          const minX = (ba.width + bb.width) / 2 + 64;
          const minY = (ba.height + bb.height) / 2 + 52;

          if (Math.abs(dx) < minX && Math.abs(dy) < minY) {
            const pushX =
              dx === 0 ? (i % 2 === 0 ? 1 : -1) * 18 : Math.sign(dx) * (minX - Math.abs(dx)) * 0.35;
            const pushY =
              dy === 0 ? (j % 2 === 0 ? 1 : -1) * 14 : Math.sign(dy) * (minY - Math.abs(dy)) * 0.35;
            forces.get(a.id)!.fx -= pushX;
            forces.get(a.id)!.fy -= pushY;
            forces.get(b.id)!.fx += pushX;
            forces.get(b.id)!.fy += pushY;
          }
        }
      }

      // Gentle spring attraction along explicit edges to keep edge length readable
      const targetLen = 225;
      for (const [srcId, tgtId] of edgeSet) {
        const cs = coords.get(srcId);
        const ct = coords.get(tgtId);
        if (!cs || !ct) continue;
        const dx = ct.x - cs.x;
        const dy = ct.y - cs.y;
        const dist = Math.hypot(dx, dy) || 1;
        const delta = (dist - targetLen) * 0.04;
        const fx = (dx / dist) * delta;
        const fy = (dy / dist) * delta;
        forces.get(srcId)!.fx += fx;
        forces.get(srcId)!.fy += fy;
        forces.get(tgtId)!.fx -= fx;
        forces.get(tgtId)!.fy -= fy;
      }

      for (const n of sorted) {
        const c = coords.get(n.id)!;
        const f = forces.get(n.id)!;
        c.x += Math.max(-24, Math.min(24, f.fx));
        c.y += Math.max(-24, Math.min(24, f.fy));
      }
    }
  }

  // Normalize bounding box to start at (0, 0)
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const n of sorted) {
    const c = coords.get(n.id)!;
    const b = boxes.get(n.id)!;
    minX = Math.min(minX, c.x - b.width / 2);
    minY = Math.min(minY, c.y - b.height / 2);
    maxX = Math.max(maxX, c.x + b.width / 2);
    maxY = Math.max(maxY, c.y + b.height / 2);
  }

  const items: PositionedNode[] = sorted.map((node) => {
    const c = coords.get(node.id)!;
    const b = boxes.get(node.id)!;
    return {
      node,
      x: Math.round(c.x - minX),
      y: Math.round(c.y - minY),
      width: b.width,
      height: b.height,
      isCenter: false,
    };
  });

  return {
    items,
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

export function computeFullGraphLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphLayout {
  const nodeById = new Map<string, GraphNode>();
  const adjacency = new Map<string, Set<string>>();
  const degreeMap = new Map<string, number>();

  for (const n of nodes) {
    nodeById.set(n.id, n);
    adjacency.set(n.id, new Set());
    degreeMap.set(n.id, 0);
  }

  for (const e of edges) {
    if (!nodeById.has(e.source_id) || !nodeById.has(e.target_id)) continue;
    adjacency.get(e.source_id)!.add(e.target_id);
    adjacency.get(e.target_id)!.add(e.source_id);
    degreeMap.set(e.source_id, (degreeMap.get(e.source_id) ?? 0) + 1);
    degreeMap.set(e.target_id, (degreeMap.get(e.target_id) ?? 0) + 1);
  }

  // Partition into connected components (size >= 2) vs isolated nodes (degree === 0)
  const visited = new Set<string>();
  const components: GraphNode[][] = [];
  const isolated: GraphNode[] = [];

  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    if ((degreeMap.get(node.id) ?? 0) === 0) {
      visited.add(node.id);
      isolated.push(node);
      continue;
    }

    const queue = [node.id];
    visited.add(node.id);
    const comp: GraphNode[] = [];
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const currentNode = nodeById.get(currentId);
      if (currentNode) comp.push(currentNode);
      for (const nextId of adjacency.get(currentId) ?? []) {
        if (!visited.has(nextId)) {
          visited.add(nextId);
          queue.push(nextId);
        }
      }
    }
    components.push(comp);
  }

  components.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return (a[0]?.name ?? "").localeCompare(b[0]?.name ?? "", "zh-CN");
  });
  isolated.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));

  const positioned = new Map<string, PositionedNode>();
  const topOffset = 92;
  const sidePadding = 72;
  const compGapX = 84;
  const compGapY = 72;
  const maxRowWidth = 860;

  let contentMaxX = 0;
  let cursorY = topOffset;

  // Pack connected components in balanced rows
  if (components.length > 0) {
    const laidOutComps = components.map((compNodes) => {
      const idSet = new Set(compNodes.map((n) => n.id));
      const compEdges = edges.filter((e) => idSet.has(e.source_id) && idSet.has(e.target_id));
      return layoutComponent(compNodes, compEdges, degreeMap);
    });

    interface CompRow {
      comps: typeof laidOutComps;
      width: number;
      height: number;
    }
    const rows: CompRow[] = [];
    let currentRow: CompRow = { comps: [], width: 0, height: 0 };

    for (const comp of laidOutComps) {
      const neededWidth =
        currentRow.comps.length === 0 ? comp.width : currentRow.width + compGapX + comp.width;
      if (currentRow.comps.length > 0 && neededWidth > maxRowWidth) {
        rows.push(currentRow);
        currentRow = { comps: [comp], width: comp.width, height: comp.height };
      } else {
        currentRow.comps.push(comp);
        currentRow.width = neededWidth;
        currentRow.height = Math.max(currentRow.height, comp.height);
      }
    }
    if (currentRow.comps.length > 0) {
      rows.push(currentRow);
    }

    const totalCompWidth = Math.max(MIN_VIEW_WIDTH - sidePadding * 2, ...rows.map((r) => r.width));
    contentMaxX = Math.max(contentMaxX, totalCompWidth + sidePadding * 2);

    for (const row of rows) {
      let cursorX = Math.round((totalCompWidth - row.width) / 2) + sidePadding;
      for (const comp of row.comps) {
        const yPad = Math.round((row.height - comp.height) / 2);
        for (const item of comp.items) {
          positioned.set(item.node.id, {
            ...item,
            x: item.x + cursorX,
            y: item.y + cursorY + yPad,
          });
        }
        cursorX += comp.width + compGapX;
      }
      cursorY += row.height + compGapY;
    }
  }

  let isolatedDividerY: number | null = null;

  // Arrange isolated nodes cleanly in rows (centered when alone, or below connected clusters)
  if (isolated.length > 0) {
    const isoGapX = 24;
    const isoGapY = 22;
    const isoMaxWidth = Math.max(760, contentMaxX - sidePadding * 2);
    const isoBoxes = isolated.map((node) => ({
      node,
      ...measureNodeBox(node.name, false),
    }));

    interface IsoRow {
      items: typeof isoBoxes;
      width: number;
      height: number;
    }
    const isoRows: IsoRow[] = [];
    let curIsoRow: IsoRow = { items: [], width: 0, height: 0 };

    for (const item of isoBoxes) {
      const needed =
        curIsoRow.items.length === 0 ? item.width : curIsoRow.width + isoGapX + item.width;
      if (curIsoRow.items.length > 0 && needed > isoMaxWidth) {
        isoRows.push(curIsoRow);
        curIsoRow = { items: [item], width: item.width, height: item.height };
      } else {
        curIsoRow.items.push(item);
        curIsoRow.width = needed;
        curIsoRow.height = Math.max(curIsoRow.height, item.height);
      }
    }
    if (curIsoRow.items.length > 0) {
      isoRows.push(curIsoRow);
    }

    const totalIsoHeight =
      isoRows.reduce((acc, r) => acc + r.height, 0) + Math.max(0, isoRows.length - 1) * isoGapY;
    const layoutWidth = Math.max(MIN_VIEW_WIDTH, contentMaxX);

    if (components.length > 0) {
      isolatedDividerY = cursorY - 22;
      cursorY += 26;
    } else {
      cursorY = Math.max(topOffset + 40, Math.round((MIN_VIEW_HEIGHT - totalIsoHeight) / 2));
    }

    for (const row of isoRows) {
      let xCursor = Math.round((layoutWidth - row.width) / 2);
      for (const item of row.items) {
        positioned.set(item.node.id, {
          node: item.node,
          x: Math.round(xCursor + item.width / 2),
          y: Math.round(cursorY + item.height / 2),
          width: item.width,
          height: item.height,
          isCenter: false,
        });
        xCursor += item.width + isoGapX;
      }
      cursorY += row.height + isoGapY;
    }
    contentMaxX = Math.max(contentMaxX, layoutWidth);
  }

  const viewWidth = Math.max(MIN_VIEW_WIDTH, Math.round(contentMaxX));
  const viewHeight = Math.max(MIN_VIEW_HEIGHT, Math.round(cursorY + 64));

  // Vertically center the whole composition when it's smaller than MIN_VIEW_HEIGHT and has connected components
  if (components.length > 0 && isolated.length === 0 && cursorY + 40 < MIN_VIEW_HEIGHT) {
    const contentSpanY = cursorY - compGapY - topOffset;
    const desiredTop = Math.max(topOffset, Math.round((MIN_VIEW_HEIGHT - contentSpanY) / 2));
    const shiftY = desiredTop - topOffset;
    if (shiftY > 0) {
      for (const item of positioned.values()) {
        item.y += shiftY;
      }
    }
  }

  return {
    viewWidth,
    viewHeight,
    nodes: Array.from(positioned.values()),
    edges: buildRenderedEdges(edges, positioned),
    isolatedDividerY,
  };
}
