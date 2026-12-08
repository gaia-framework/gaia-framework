import type { WorkflowDefinition, WorkflowPosition } from '@gaia-framework/browser-sdk';

/** Place successors in the next rank and keep each branch in a separate lane. */
export function arrangeWorkflow(graph: WorkflowDefinition): Record<string, WorkflowPosition> {
  const incoming = new Map(graph.nodes.map((node) => [node.id, 0]));
  const successors = new Map(graph.nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of graph.edges) {
    if (!incoming.has(edge.to) || !successors.has(edge.from)) continue;
    successors.get(edge.from)!.push(edge.to);
    incoming.set(edge.to, incoming.get(edge.to)! + 1);
  }
  const ready = graph.nodes.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
  const entry = ready.indexOf(graph.entry);
  if (entry > 0) ready.unshift(...ready.splice(entry, 1));
  const rank = new Map<string, number>();
  for (const id of ready) {
    const column = rank.get(id) ?? 0;
    for (const next of successors.get(id)!) {
      rank.set(next, Math.max(rank.get(next) ?? 0, column + 1));
      const remaining = incoming.get(next)! - 1;
      incoming.set(next, remaining);
      if (!remaining) ready.push(next);
    }
  }
  const levels = new Map<number, string[]>();
  const unsorted = new Set(ready);
  const residual = graph.nodes.filter((node) => !unsorted.has(node.id));
  const end = Math.max(0, ...rank.values()) + 1;
  for (const [i, node] of residual.entries()) rank.set(node.id, end + Math.floor(i / 4));
  for (const id of ready.concat(residual.map((node) => node.id))) {
    const depth = rank.get(id) ?? 0;
    const group = levels.get(depth) ?? [];
    group.push(id);
    levels.set(depth, group);
  }
  const height = Math.max(1, ...Array.from(levels.values(), (ids) => ids.length));
  const layout: Record<string, WorkflowPosition> = {};
  for (const [depth, ids] of levels) {
    ids.forEach((id, index) => {
      layout[id] = { x: 36 + 256 * depth, y: 38 + 130 * (index + (height - ids.length) / 2) };
    });
  }
  return layout;
}

export const workflowCardSize = { width: 164, height: 70 };

export function workflowBounds(points: WorkflowPosition[]) {
  if (!points.length) return { minX: 0, minY: 0, width: 440, height: 260 };
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const left = Math.min(...xs), right = Math.max(...xs) + workflowCardSize.width;
  const top = Math.min(...ys), bottom = Math.max(...ys) + workflowCardSize.height;
  const width = Math.max(440, right - left + 72);
  const height = Math.max(260, bottom - top + 76);
  return { minX: (left + right - width) / 2, minY: (top + bottom - height) / 2, width, height };
}

export function portPoint(point: WorkflowPosition, origin: WorkflowPosition, side: 'in' | 'out', offset = 0) {
  return {
    x: point.x - origin.x + (side === 'out' ? workflowCardSize.width : 0),
    y: point.y - origin.y + workflowCardSize.height / 2 + offset,
  };
}

interface RouteObstacle extends WorkflowPosition {
  id: string;
}

export function edgePath(
  from: WorkflowPosition,
  to: WorkflowPosition,
  origin: WorkflowPosition,
  offset: number,
  obstacles: RouteObstacle[] = [],
  sourceId = '',
  targetId = '',
) {
  const { x, y } = portPoint(from, origin, 'out', offset);
  const { x: tx, y: ty } = portPoint(to, origin, 'in');
  const between = obstacles.filter(
    (card) =>
      card.id !== sourceId &&
      card.id !== targetId &&
      card.x < Math.max(from.x + workflowCardSize.width, to.x) &&
      card.x + workflowCardSize.width > Math.min(from.x + workflowCardSize.width, to.x),
  );
  const blocked = between.some(
    (card) =>
      card.y - origin.y - 8 < Math.max(y, ty) && card.y - origin.y + workflowCardSize.height + 8 > Math.min(y, ty),
  );
  if (tx - x >= 42 && !blocked) {
    const bend = Math.min(160, (tx - x) * 0.5);
    return { d: `M ${x} ${y} C ${x + bend} ${y} ${tx - bend} ${ty} ${tx} ${ty}`, x: x + 18, y: y - 6 };
  }
  const rows = [from.y, to.y, ...between.map((card) => card.y)];
  const above = Math.min(...rows) - origin.y - 14;
  const below = Math.max(...rows) + workflowCardSize.height - origin.y + 14;
  const lane = above >= 6 && y + ty - 2 * above < 2 * below - y - ty ? above : below;
  return { d: `M ${x} ${y} h 16 V ${lane} H ${tx - 16} V ${ty} H ${tx}`, x: x + 30, y: lane - 5 };
}
