import type { Box, FlowchartEdge, FlowchartSide } from "./types.js";

export type RoutePoint = { x: number; y: number };
type Axis = 0 | 1;
type Port = { side: FlowchartSide; point: RoutePoint; exit: RoutePoint; axis: Axis; vertex: number };
type Link = { vertex: number; length: number; axis: Axis };
type Bounds = { left: number; right: number; top: number; bottom: number };

const CLEARANCE = 8;
const BEND_COST = 20;

function segmentClear(a: RoutePoint, b: RoutePoint, obstacles: Bounds[]): boolean {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  return obstacles.every((box) =>
    right <= box.left || left >= box.right || bottom <= box.top || top >= box.bottom);
}

function portsFor(box: Box): Omit<Port, "vertex">[] {
  const { x, y, w, h } = box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  return [
    { side: "top", point: { x: cx, y }, exit: { x: cx, y: y - CLEARANCE }, axis: 1 },
    { side: "right", point: { x: x + w, y: cy }, exit: { x: x + w + CLEARANCE, y: cy }, axis: 0 },
    { side: "bottom", point: { x: cx, y: y + h }, exit: { x: cx, y: y + h + CLEARANCE }, axis: 1 },
    { side: "left", point: { x, y: cy }, exit: { x: x - CLEARANCE, y: cy }, axis: 0 },
  ];
}

class MinQueue {
  private entries: { state: number; cost: number }[] = [];

  push(entry: { state: number; cost: number }): void {
    let i = this.entries.length;
    this.entries.push(entry);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.entries[parent]!.cost <= entry.cost) break;
      this.entries[i] = this.entries[parent]!;
      i = parent;
    }
    this.entries[i] = entry;
  }

  pop(): { state: number; cost: number } | undefined {
    const first = this.entries[0];
    const last = this.entries.pop();
    if (!last || this.entries.length === 0) return first;
    let i = 0;
    while (2 * i + 1 < this.entries.length) {
      let child = 2 * i + 1;
      if (this.entries[child + 1] && this.entries[child + 1]!.cost < this.entries[child]!.cost) child++;
      if (this.entries[child]!.cost >= last.cost) break;
      this.entries[i] = this.entries[child]!;
      i = child;
    }
    this.entries[i] = last;
    return first;
  }
}

function simplify(points: RoutePoint[]): RoutePoint[] {
  const path: RoutePoint[] = [];
  for (const p of points) {
    const b = path.at(-1);
    const a = path.at(-2);
    if (b?.x === p.x && b.y === p.y) continue;
    if (a && b && ((a.x === b.x && b.x === p.x && (b.y - a.y) * (p.y - b.y) >= 0) ||
        (a.y === b.y && b.y === p.y && (b.x - a.x) * (p.x - b.x) >= 0))) path.pop();
    path.push(p);
  }
  return path;
}

/** Build one rectilinear routing grid along obstacle boundaries and output ports. */
export function makeFlowchartRouter(width: number, height: number, nodes: Map<string, Box>): (edge: FlowchartEdge) => RoutePoint[] | undefined {
  const expanded = [...nodes.values()].map(({ x, y, w, h }) => ({
    left: x - CLEARANCE, top: y - CLEARANCE, right: x + w + CLEARANCE, bottom: y + h + CLEARANCE,
  }));
  const ports = [...nodes.entries()].map(([id, box], index) => [id, portsFor(box).filter(({ point, exit }) =>
    exit.x >= 0 && exit.x <= width && exit.y >= 0 && exit.y <= height &&
    segmentClear(point, exit, expanded.filter((_, obstacle) => obstacle !== index)),
  )] as const);
  const exits = ports.flatMap(([, list]) => list.map((port) => port.exit));
  const xs = [...new Set([0, width, ...exits.map((p) => p.x), ...expanded.flatMap((b) => [b.left, b.right])])]
    .filter((x) => x >= 0 && x <= width).sort((a, b) => a - b);
  const ys = [...new Set([0, height, ...exits.map((p) => p.y), ...expanded.flatMap((b) => [b.top, b.bottom])])]
    .filter((y) => y >= 0 && y <= height).sort((a, b) => a - b);
  const points = ys.flatMap((y) => xs.map((x) => ({ x, y })));
  const graph: Link[][] = points.map(() => []);
  function connect(from: number, to: number, axis: Axis): void {
    const a = points[from]!;
    const b = points[to]!;
    if (!segmentClear(a, b, expanded)) return;
    const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    graph[from]!.push({ vertex: to, axis, length });
    graph[to]!.push({ vertex: from, axis, length });
  }
  for (let y = 0; y < ys.length; y++) {
    for (let x = 0; x < xs.length; x++) {
      const vertex = y * xs.length + x;
      if (x + 1 < xs.length) connect(vertex, vertex + 1, 0);
      if (y + 1 < ys.length) connect(vertex, vertex + xs.length, 1);
    }
  }
  const byNode = new Map(ports.map(([id, list]) => [id, list.map((p) => ({
    ...p, vertex: ys.indexOf(p.exit.y) * xs.length + xs.indexOf(p.exit.x),
  }))]));

  return (edge) => {
    const sources = byNode.get(edge.from)?.filter((port) => !edge.fromSide || edge.fromSide === port.side) ?? [];
    const targets = byNode.get(edge.to)?.filter((port) => !edge.toSide || edge.toSide === port.side) ?? [];
    let bestCost = Infinity;
    let bestPath: RoutePoint[] | undefined;
    for (const source of sources) {
      const destinations = new Map<number, Port>();
      for (const target of targets) {
        if (edge.from !== edge.to || source.side !== target.side) destinations.set(target.vertex, target);
      }
      if (destinations.size === 0) continue;
      const start = source.vertex * 2 + source.axis;
      const costs = new Float64Array(points.length * 2).fill(Infinity);
      const previous = new Int32Array(costs.length).fill(-1);
      const queue = new MinQueue();
      costs[start] = 0;
      queue.push({ state: start, cost: 0 });
      for (let next = queue.pop(); next && next.cost < bestCost; next = queue.pop()) {
        const { state, cost } = next;
        if (cost !== costs[state]) continue;
        const axis = state % 2;
        const vertex = state >> 1;
        const target = destinations.get(vertex);
        const endCost = cost + (target?.axis === axis ? 0 : BEND_COST);
        if (target && endCost < bestCost) {
          bestCost = endCost;
          const path: RoutePoint[] = [];
          for (let i = state; i !== -1; i = previous[i]!) path.push(points[i >> 1]!);
          bestPath = simplify([source.point, ...path.reverse(), target.point]);
        }
        for (const link of graph[vertex]!) {
          const neighbor = link.vertex * 2 + link.axis;
          const distance = cost + link.length + (axis === link.axis ? 0 : BEND_COST);
          if (distance >= costs[neighbor]! || distance >= bestCost) continue;
          costs[neighbor] = distance;
          previous[neighbor] = state;
          queue.push({ state: neighbor, cost: distance });
        }
      }
    }
    return bestPath;
  };
}
