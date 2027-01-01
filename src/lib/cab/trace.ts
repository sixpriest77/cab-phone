import { type Road, tileOf } from "./road-tiles.ts";
import { NEAR_IN, isTooLow, type Plan, type Pt, type RouteAnswer, type Why, flat, metresToLine, metresToSegment, points } from "./truck-map.ts";

/** The way drawn with a finger: put on the roads, on the right carriageway, and into the plan. */

type XY = [number, number];

/** Two road ends this close may be one: the tiles cut and round the lines. */
const GAP_M = 12;
const SPOT_M = 10;
/** This far from the drawn way the route is on another road. */
const OFF_M = 25;
/** Changing to a road where the map shows no junction. */
const HOP = 100;
export const MAX_POINTS = 60;
/** Ending this close to A or B means: up to there. */
const AT_END_M = 120;

/** `spots`: points along the path, each with the metres to the nearest other road, up to 30. */
export type Way = { path: Pt[]; spots: Pt[]; clear: number[]; /** Side streets that were only touched, and left out. */ left?: string[] };
export type Traced = Way | { low: number; name: string; at: Pt } | null;

/** The tiles around a line. */
export function tilesAlong(line: Pt[]): string[] {
  const out = new Set<string>();
  for (const [lat, lon] of [line[0], ...points(line, 200), line[line.length - 1]])
    for (const a of [-0.0006, 0.0006]) for (const b of [-0.001, 0.001]) out.add(tileOf([lat + a, lon + b]));
  return [...out];
}

const gap = (q: XY, a: XY, b: XY) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = dx * dx + dy * dy;
  const t = len ? Math.min(1, Math.max(0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len)) : 0;
  return { d: Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy), t };
};

/** Something at a place, found again by place. */
function grid<T>(size: number) {
  const cells = new Map<string, T[]>();
  return {
    put(q: XY, v: T) {
      const k = `${Math.floor(q[0] / size)},${Math.floor(q[1] / size)}`;
      const had = cells.get(k);
      if (had) had.push(v);
      else cells.set(k, [v]);
    },
    near(q: XY): T[] {
      const [x, y] = [Math.floor(q[0] / size), Math.floor(q[1] / size)];
      return [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => cells.get(`${x + i},${y + j}`) ?? []));
    },
  };
}

type Edge = { to: number; cost: number; road: Road | null };

/** The cheapest way over `roads` that stays with the finger. */
function follow(trace: XY[], lines: { road: Road; line: XY[] }[], blur: number, reach: number, walls: XY[][]) {
  const at = grid<number>(reach);
  trace.forEach((q, i) => at.put(q, i));
  const beside = (q: XY) => {
    let best = { d: Infinity, i: 0 };
    for (const i of at.near(q))
      for (const k of [i - 1, i])
        if (trace[k] && trace[k + 1]) {
          const { d } = gap(q, trace[k], trace[k + 1]);
          if (d < best.d) best = { d, i: k };
        }
    return best;
  };
  const nodes: XY[] = [];
  const edges: Edge[][] = [];
  const known = grid<number>(2);
  const ends = grid<XY>(50);
  // A junction is where a road ends. Two lines that only cross may be a bridge: joined below, at a price.
  const node = (q: XY) => {
    const junction = ends.near(q).some((e) => Math.hypot(e[0] - q[0], e[1] - q[1]) < 1.6);
    const same = junction ? known.near(q).find((n) => Math.hypot(nodes[n][0] - q[0], nodes[n][1] - q[1]) < 1.6) : undefined;
    if (same !== undefined) return same;
    if (junction) known.put(q, nodes.length);
    edges.push([]);
    return nodes.push(q) - 1;
  };
  for (const { line } of lines) for (const e of [line[0], line[line.length - 1]]) ends.put(e, e);
  for (const { road, line } of lines) {
    const full: XY[] = [line[0]];
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 40));
      for (let j = 0; j < n; j++) {
        const p = (t: number): XY => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        const [s, e] = [p(j / n), p((j + 1) / n)];
        // Where another road ends on this one is a junction.
        const cuts = ends.near(s).map((q) => ({ q, ...gap(q, s, e) })).filter((c) => c.d < 4 && c.t > 0 && c.t < 1);
        full.push(...cuts.sort((x, y) => x.t - y.t).map((c) => c.q), e);
      }
    }
    const ids = full.map(node);
    for (let i = 0; i + 1 < full.length; i++) {
      const [a, b] = [full[i], full[i + 1]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const { d, i: k } = beside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      if (!len || d > reach) continue;
      const [hx, hy] = [trace[k + 1][0] - trace[k][0], trace[k + 1][1] - trace[k][1]];
      const along = ((b[0] - a[0]) * hx + (b[1] - a[1]) * hy) / (len * Math.hypot(hx, hy) || 1);
      const cost = (c: number) => len * ((road.main ? 1 : 1.15) + (d / blur) ** 2 + (c < -0.3 ? 4 : 0));
      const [u, v] = [ids[i], ids[i + 1]];
      if (u === v) continue;
      edges[u].push({ to: v, cost: cost(along), road });
      if (!road.oneWay) edges[v].push({ to: u, cost: cost(-along), road });
    }
  }
  const close = grid<number>(GAP_M);
  nodes.forEach((q, i) => close.put(q, i));
  nodes.forEach((q, i) => {
    for (const n of close.near(q)) {
      const d = Math.hypot(nodes[n][0] - q[0], nodes[n][1] - q[1]);
      if (n === i || d > GAP_M) continue;
      // Never over a piece that was left out because it is too low.
      const over = walls.some((w) => w.some((a, j) => w[j + 1] && gap(q, a, w[j + 1]).d < 3) && w.some((a, j) => w[j + 1] && gap(nodes[n], a, w[j + 1]).d < 3));
      if (!over) edges[i].push({ to: n, cost: HOP + 8 * d, road: null });
    }
  });

  const [first, last] = [trace[0], trace[trace.length - 1]];
  const cost = nodes.map((q) => {
    const d = Math.hypot(q[0] - first[0], q[1] - first[1]);
    return d < reach ? 3 * d : Infinity;
  });
  const before: ({ from: number; road: Road | null } | undefined)[] = [];
  const heap: [number, number][] = [];
  const push = (v: [number, number]) => {
    let i = heap.push(v) - 1;
    for (let up = (i - 1) >> 1; i && heap[up][0] > heap[i][0]; i = up, up = (i - 1) >> 1) [heap[i], heap[up]] = [heap[up], heap[i]];
  };
  const pop = () => {
    const top = heap[0];
    const end = heap.pop()!;
    if (heap.length) {
      heap[0] = end;
      for (let i = 0; ; ) {
        let s = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (heap[c] && heap[c][0] < heap[s][0]) s = c;
        if (s === i) break;
        [heap[i], heap[s]] = [heap[s], heap[i]];
        i = s;
      }
    }
    return top;
  };
  cost.forEach((c, i) => c < Infinity && push([c, i]));
  let best = { cost: Infinity, node: -1 };
  while (heap.length) {
    const [c, u] = pop();
    if (c > cost[u]) continue;
    const d = Math.hypot(nodes[u][0] - last[0], nodes[u][1] - last[1]);
    if (d < reach && c + 3 * d < best.cost) best = { cost: c + 3 * d, node: u };
    for (const e of edges[u])
      if (c + e.cost < cost[e.to]) {
        cost[e.to] = c + e.cost;
        before[e.to] = { from: u, road: e.road };
        push([cost[e.to], e.to]);
      }
  }
  if (best.node < 0) return null;
  const path: XY[] = [nodes[best.node]];
  const roads: (Road | null)[] = [];
  for (let b = before[best.node]; b; b = before[b.from]) {
    path.push(nodes[b.from]);
    roads.push(b.road);
  }
  return { cost: best.cost, path: path.reverse(), roads: roads.reverse() };
}

/** A side trip longer than this was meant. */
const SLIP_M = 2500;
/** A bit of side street at the end of the drawing, shorter than this, was not. */
const TAIL_M = 300;

/**
 * Takes out the side streets a slipping finger touched: the way leaves the road, comes back to the same place, and goes on
 * in the same direction. A slip road that loops to another road goes on in another one, and stays. Also a short end in a
 * side street off a main road. `left`: their names.
 */
export function withoutSlips(path: XY[], roads: (Road | null)[]): { path: XY[]; roads: (Road | null)[]; left: string[] } {
  const left = new Set<string>();
  const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const side = (r: Road | null) => !!r && !r.main;
  const drop = (i: number, j: number) => {
    for (const r of roads.slice(i, j)) if (side(r) && r!.name) left.add(r!.name);
    path = [...path.slice(0, i + 1), ...path.slice(j)];
    roads = [...roads.slice(0, i), null, ...roads.slice(j)];
  };
  const heading = (from: number, step: 1 | -1): XY | null => {
    let n = from;
    for (let run = 0; path[n + step] && run < 80; n += step) run += dist(path[n], path[n + step]);
    return n === from ? null : [(path[n][0] - path[from][0]) * step, (path[n][1] - path[from][1]) * step];
  };
  for (let i = 1; i < path.length - 2; i++) {
    let run = 0;
    let off = 0;
    let end = -1;
    for (let j = i + 1; j < path.length - 1 && run < SLIP_M; j++) {
      const m = dist(path[j - 1], path[j]);
      run += m;
      if (side(roads[j - 1])) off += m;
      if (run > 60 && off > run / 2 && dist(path[i], path[j]) < 40) {
        const [a, b] = [heading(i, -1), heading(j, 1)];
        if (a && b && (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b) || 1) > 0.7) end = j;
      }
    }
    if (end > 0) drop(i, end);
  }
  const tail = (list: (Road | null)[], at: (n: number) => number) => {
    let run = 0;
    let n = 0;
    while (n < list.length && !list[n]?.main) run += at(n++);
    return n && n < list.length && run < TAIL_M ? n : 0;
  };
  const last = tail([...roads].reverse(), (n) => dist(path[path.length - 1 - n], path[path.length - 2 - n]));
  if (last) {
    for (const r of roads.slice(-last)) if (r?.name) left.add(r.name);
    path = path.slice(0, -last);
    roads = roads.slice(0, -last);
  }
  const first = tail(roads, (n) => dist(path[n], path[n + 1]));
  if (first) {
    for (const r of roads.slice(0, first)) if (r?.name) left.add(r.name);
    path = path.slice(first);
    roads = roads.slice(first);
  }
  const kept = new Set(roads.map((r) => r?.name));
  return { path, roads, left: [...left].filter((n) => !kept.has(n)) };
}

/**
 * Puts a drawn line on the roads. `blur`: how many metres off a finger easily is at this zoom. A weight limit does not
 * stop it. A bridge lower than the trailer does, unless the line fits a road beside it as well.
 */
export function onRoads(drawn: Pt[], roads: Road[], height: number, blur: number): Traced {
  const to = flat(drawn[0]);
  /** Roads further than this from the finger are not looked at. */
  const reach = Math.max(50, 3.5 * blur);
  const k = Math.cos((drawn[0][0] * Math.PI) / 180) * 111_320;
  const back = ([x, y]: XY): Pt => [drawn[0][0] + y / 111_320, drawn[0][1] + x / k];
  const rough = [drawn[0], ...points(drawn, 20), drawn[drawn.length - 1]].map(to);
  // A finger shakes. The mean of the neighbours keeps the bends and gives a steadier direction.
  const trace = rough.map((q, i): XY => {
    const n = Math.min(2, i, rough.length - 1 - i);
    const near = rough.slice(i - n, i + n + 1);
    return [near.reduce((m, p) => m + p[0], 0) / near.length, near.reduce((m, p) => m + p[1], 0) / near.length];
  });
  const [xs, ys] = [trace.map((q) => q[0]), trace.map((q) => q[1])];
  const box = [Math.min(...xs) - reach, Math.max(...xs) + reach, Math.min(...ys) - reach, Math.max(...ys) + reach];
  const lines = roads
    .map((road) => ({ road, line: road.line.map(to) }))
    .filter(({ line }) => line.length > 1 && line.some((q) => q[0] > box[0]) && line.some((q) => q[0] < box[1]) && line.some((q) => q[1] > box[2]) && line.some((q) => q[1] < box[3]));
  const tooLow = (r: Road | null) => r?.limit?.low !== undefined && isTooLow(r.limit.low, height);
  const walls = lines.filter((l) => tooLow(l.road)).map((l) => l.line);
  const clean = (w: ReturnType<typeof follow>) => w && { ...w, ...withoutSlips(w.path, w.roads) };
  const any = clean(follow(trace, lines, blur, reach, []));
  const safe = clean(follow(trace, lines.filter((l) => !tooLow(l.road)), blur, reach, walls));
  if (!any) return null;
  const low = any.roads.findIndex(tooLow);
  if (low >= 0 && (!safe || safe.cost > any.cost * 1.3 + 60)) return { low: any.roads[low]!.limit!.low!, name: any.roads[low]!.name, at: back(any.path[low]) };
  const way = safe ?? any;
  if (way.path.length < 2) return null;

  const path = way.path.map(back);
  // Where no other road runs close, so that the point cannot be taken for a point on that one. Also the road the way
  // has just left: beside a slip the main road goes on.
  const onWay = grid<XY>(50);
  for (const p of points(path, 5)) onWay.put(to(p), to(p));
  const fromWay = (q: XY) => Math.min(Infinity, ...onWay.near(q).map((w) => Math.hypot(w[0] - q[0], w[1] - q[1])));
  const others = grid<XY>(50);
  for (const { line } of lines)
    for (let i = 0; i + 1 < line.length; i++) {
      const n = Math.max(1, Math.ceil(Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]) / 8));
      for (let j = 0; j < n; j++) {
        const q: XY = [line[i][0] + ((j + 0.5) / n) * (line[i + 1][0] - line[i][0]), line[i][1] + ((j + 0.5) / n) * (line[i + 1][1] - line[i][1])];
        const d = fromWay(q);
        if (d > 1.5 && d < 50) others.put(q, q);
      }
    }
  const clear = (p: Pt) => {
    const q = to(p);
    return Math.min(30, ...others.near(q).map((o) => Math.hypot(o[0] - q[0], o[1] - q[1])));
  };
  const spots = points(path, SPOT_M);
  return { path, spots, clear: spots.map(clear), ...(way.left.length ? { left: way.left } : {}) };
}

/**
 * The fewest points that keep the planner on the way: every point can be taken for one on the road beside it, so there is
 * one only where the planner would go another way. `ask` gives the planner's line through the points, null when it has none.
 */
export async function pointsFor({ path, spots, clear }: Way, ask: (vias: Pt[]) => Promise<Pt[] | null>, rounds = 7): Promise<Pt[] | null> {
  const n = spots.length;
  const pick = (a: number, b: number, not: Set<number>) => {
    const mid = (a + b) / 2;
    let best = -1;
    let most = -Infinity;
    for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) {
      // The clearest place, and of those alike the one nearest the middle.
      const v = clear[i] - Math.abs(i - mid) / (b - a + 1);
      if (!not.has(i) && v > most) [best, most] = [i, v];
    }
    return best;
  };
  const tried = new Set<number>();
  const edge = Math.max(1, Math.min(12, n >> 2));
  let at = [pick(0, edge, tried), pick(n - 1 - edge, n - 1, tried)];
  let best: { at: number[]; score: number } | null = null;
  for (let round = 0; round < rounds; round++) {
    at = [...new Set(at)].filter((i) => i >= 0).sort((a, b) => a - b);
    if (at.length < 2) break;
    const line = await ask(at.map((i) => spots[i]));
    at.forEach((i) => tried.add(i));
    const off = line ? spots.map((p, i) => i >= at[0] && i <= at[at.length - 1] && metresToLine(p, line) > OFF_M) : [];
    // Where the line leaves the way, and between which two points.
    const astray = line ? points(line, SPOT_M).filter((p) => metresToLine(p, path) > OFF_M) : [];
    const score = line ? off.filter(Boolean).length + astray.length : Infinity;
    if (!best || score < best.score) best = { at: [...at], score };
    if (score < 4) break;
    const runs: [number, number][] = [];
    off.forEach((o, i) => o && (off[i - 1] ? (runs[runs.length - 1][1] = i) : runs.push([i, i])));
    if (runs.length) {
      // A point in the middle of each part that was left out.
      at = [...best.at, ...runs.map(([a, b]) => pick(a + ((b - a) >> 2), b - ((b - a) >> 2), tried))];
      continue;
    }
    // All of the way is driven, and something besides: the point where it goes astray lies on the wrong road.
    const near = (i: number) => Math.min(Infinity, ...astray.map((p) => Math.hypot(...flat(p)(spots[i]))));
    const wrong = [...at].sort((a, b) => near(a) - near(b))[0];
    const k = at.indexOf(wrong);
    at = at.filter((i) => i !== wrong);
    if (k === 0) at.push(pick(wrong + 1, wrong + 15, tried));
    else if (k === at.length) at.push(pick(wrong - 15, wrong - 1, tried));
  }
  return best && best.score < Infinity ? best.at.map((i) => spots[i]) : null;
}

/** Where along the line, in metres, `p` is. The line can pass twice: the first or the last time. */
function place(line: Pt[], p: Pt, which: "first" | "last") {
  let run = 0;
  const all = line.slice(1).map((b, i) => {
    const len = Math.hypot(...flat(line[i])(b));
    run += len;
    return { m: run - len / 2, d: metresToSegment(p, line[i], b) };
  });
  const least = Math.min(...all.map((x) => x.d));
  const near = all.filter((x) => x.d < least + 30);
  return (which === "first" ? near[0] : near[near.length - 1]).m;
}

/** A line drawn towards the start is meant the other way round. */
export function inOrder(trace: Pt[], line: Pt[]): Pt[] {
  return place(line, trace[trace.length - 1], "last") < place(line, trace[0], "first") ? [...trace].reverse() : trace;
}

/** The drawn part takes the place of what was there, with every old point in between. */
export function withTrace(plan: Plan, drawn: Pick<RouteAnswer, "line" | "cuts">, traced: { path: Pt[]; vias: Pt[] }): Plan {
  const [first, last] = [traced.path[0], traced.path[traced.path.length - 1]];
  const [s, e] = [place(drawn.line, first, "first"), place(drawn.line, last, "last")];
  const run = [0];
  for (let i = 1; i < drawn.line.length; i++) run.push(run[i - 1] + Math.hypot(...flat(drawn.line[i - 1])(drawn.line[i])));
  const pos = plan.vias.map((_, i) => run[drawn.cuts[i]] ?? 0);
  const before = pos.filter((m) => m < s).length;
  const after = Math.max(before, plan.vias.length - pos.filter((m) => m > e).length);
  const shift = before + traced.vias.length - after;
  const old = plan.free ?? [];
  const free = new Set<number>();
  // Leg n runs from point n to the next; point 0 is A and via i is point i + 1.
  for (const n of old) {
    if (n <= before) free.add(n);
    if (n >= after) free.add(n + shift);
  }
  for (let n = 1; n < traced.vias.length; n++) free.add(before + n);
  const near = (p: Pt, q: { lat: number; lon: number }) => Math.hypot(...flat(p)([q.lat, q.lon])) < AT_END_M;
  if (!before && near(first, plan.from)) free.add(0);
  const vias = [...plan.vias.slice(0, before), ...traced.vias, ...plan.vias.slice(after)];
  if (after === plan.vias.length && near(last, plan.to)) free.add(vias.length);
  return { ...plan, vias, free: [...free].sort((a, b) => a - b) };
}

export type Low = { low: number; road: string; at: Pt };

/**
 * The height signs on the way itself that are too low for the trailer, lowest first. Goes from the sign to the route: a
 * piece of road under a bridge can be much shorter than the route's own steps. `reach`: how far off the line may be.
 */
export function lowOn(line: Pt[], roads: Road[], height: number, reach = 8): Low[] {
  const out: Low[] = [];
  const pad = reach + 2;
  const flatBox = (pts: Pt[]) => [Math.min(...pts.map((p) => p[0])) - pad / 111_000, Math.max(...pts.map((p) => p[0])) + pad / 111_000, Math.min(...pts.map((p) => p[1])) - pad / 55_000, Math.max(...pts.map((p) => p[1])) + pad / 55_000];
  const inside = (p: Pt, b: number[]) => p[0] >= b[0] && p[0] <= b[1] && p[1] >= b[2] && p[1] <= b[3];
  const boxes = roads.map((r) => flatBox(r.line));
  for (const [n, road] of roads.entries()) {
    const low = road.limit?.low;
    if (low === undefined || !isTooLow(low, height)) continue;
    const b = boxes[n];
    // Steps of the route that pass the box of this piece.
    const steps: [Pt, Pt][] = [];
    for (let i = 0; i + 1 < line.length; i++) {
      const [p, q] = [line[i], line[i + 1]];
      if (Math.max(p[0], q[0]) >= b[0] && Math.min(p[0], q[0]) <= b[1] && Math.max(p[1], q[1]) >= b[2] && Math.min(p[1], q[1]) <= b[3]) steps.push([p, q]);
    }
    if (!steps.length) continue;
    let whole = 0;
    let run = 0;
    let most = 0;
    let at: Pt | null = null;
    for (let j = 0; j + 1 < road.line.length; j++) {
      const [s, e] = [road.line[j], road.line[j + 1]];
      const size = Math.hypot(...flat(s)(e));
      if (!size) continue;
      const parts = Math.max(1, Math.ceil(size / 5));
      for (let k = 0; k < parts; k++) {
        const t = (k + 0.5) / parts;
        const m: Pt = [s[0] + t * (e[0] - s[0]), s[1] + t * (e[1] - s[1])];
        const to = flat(m);
        const [u, v] = [to(e)[0] - to(s)[0], to(e)[1] - to(s)[1]];
        const same = (x: number, y: number, oneWay: boolean, a: number, c: number) => {
          const cos = (x * a + y * c) / (Math.hypot(x, y) * Math.hypot(a, c) || 1);
          return oneWay ? cos > 0.5 : Math.abs(cos) > 0.5;
        };
        // The nearest step of the route that runs along this piece, and the place on it.
        let near = reach;
        let foot: XY | null = null;
        let way: XY = [0, 0];
        for (const [p, q] of steps) {
          const [a, c] = [to(p), to(q)];
          const g = gap([0, 0], a, c);
          if (g.d > near || !same(c[0] - a[0], c[1] - a[1], road.oneWay, u, v)) continue;
          [near, foot, way] = [g.d, [a[0] + g.t * (c[0] - a[0]), a[1] + g.t * (c[1] - a[1])], [c[0] - a[0], c[1] - a[1]]];
        }
        // Another road closer to the route there: this one only runs beside it.
        const beside =
          foot &&
          roads.some((r, i) => {
            if (i === n || !inside(m, boxes[i]) || (r.limit?.low !== undefined && isTooLow(r.limit.low, height))) return false;
            return r.line.some((p, x) => {
              if (!x) return false;
              const [a, c] = [to(r.line[x - 1]), to(p)];
              return gap(foot!, a, c).d < near - 1 && same(way[0], way[1], r.oneWay, c[0] - a[0], c[1] - a[1]);
            });
          });
        const step = size / parts;
        whole += step;
        run = foot && !beside ? run + step : 0;
        if (run > most) [most, at] = [run, m];
      }
    }
    // Where a slip leaves, its first metres lie on the main road too.
    if (at && most >= Math.min(25, whole * 0.6)) out.push({ low, road: road.name, at });
  }
  return out.sort((a, b) => a.low - b.low);
}

/** What the signs say along the parts the driver drew. TomTom was not asked to keep to them there. */
export function limitsOn(answer: RouteAnswer, roads: Road[], height: number): { bad: [number, number][]; why: Why[] } {
  const bad: [number, number][] = [];
  const why: Why[] = [];
  const box = roads.map(({ line }) => [Math.min(...line.map((p) => p[0])), Math.max(...line.map((p) => p[0])), Math.min(...line.map((p) => p[1])), Math.max(...line.map((p) => p[1]))]);
  for (const [a, b] of answer.free ?? [])
    for (let i = a; i < b; i++) {
      const [p, q] = [answer.line[i], answer.line[i + 1]];
      const [x, y] = flat(p)(q);
      const len = Math.hypot(x, y);
      if (!len) continue;
      const mid: Pt = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      let best = 8;
      let on: Road | null = null;
      roads.forEach((r, n) => {
        const [s, e, w, o] = box[n];
        if (mid[0] < s - 1e-4 || mid[0] > e + 1e-4 || mid[1] < w - 2e-4 || mid[1] > o + 2e-4) return;
        for (let j = 0; j + 1 < r.line.length; j++) {
          const d = metresToSegment(mid, r.line[j], r.line[j + 1]);
          if (d >= best) continue;
          const [u, v] = flat(r.line[j])(r.line[j + 1]);
          const along = (x * u + y * v) / (len * Math.hypot(u, v) || 1);
          if (r.oneWay ? along > 0.7 : Math.abs(along) > 0.7) [best, on] = [d, r];
        }
      });
      const road = on as Road | null;
      if (!road?.limit || (road.limit.low ?? 0) > height + NEAR_IN) continue;
      const text = road.limit.text;
      const last = bad[bad.length - 1];
      const same = why[why.length - 1];
      if (last && last[1] >= i - 1 && same.text === text) {
        last[1] = i + 1;
        if (road.name && !same.roads!.includes(road.name)) same.roads!.push(road.name);
      }
      else {
        bad.push([i, i + 1]);
        why.push({ text, roads: road.name ? [road.name] : [], night: !!road.limit.night, own: road.limit.low === undefined || !isTooLow(road.limit.low, height), low: road.limit.low });
      }
    }
  // A few metres where another road runs close beside are not the road that is driven. A bridge can be that short.
  const length = ([a, b]: [number, number]) => answer.line.slice(a + 1, b + 1).reduce((m, p, i) => m + Math.hypot(...flat(answer.line[a + i])(p)), 0);
  const keep = bad.map((part, i) => why[i].low !== undefined || length(part) >= 25);
  return { bad: bad.filter((_, i) => keep[i]), why: why.filter((_, i) => keep[i]) };
}

/**
 * The answer with the limits of the drawn parts told. `blocked`: a bridge too low for the trailer is on the way, so this
 * route must not be used. `roads` null: the tiles did not load, so those parts are red.
 */
export function withLimits(answer: RouteAnswer, roads: Road[] | null, height: number): { answer: RouteAnswer; blocked: Why | null } {
  const { free, ...rest } = answer;
  if (!free?.length) return { answer: rest, blocked: null };
  const inside = ([a, b]: [number, number]) => free.some(([s, e]) => a >= s && b <= e);
  const own = roads ? limitsOn(answer, roads, height) : { bad: free, why: free.map((): Why => ({ text: "limits not checked, no signal", night: false })) };
  const bad = [...own.bad];
  const why = [...own.why];
  answer.bad.forEach((part, i) => {
    const w = answer.why?.[i] ?? { text: "", night: false };
    if (!inside(part)) return void (bad.push(part), why.push(w));
    // TomTom knows no truck way there. With a reason found above it is told already.
    if (roads && !own.bad.some(([a, b]) => a < part[1] && b > part[0])) (bad.push(part), why.push(w));
  });
  return { answer: { ...rest, bad, why }, blocked: own.why.find((w) => w.low !== undefined && isTooLow(w.low, height)) ?? null };
}

const lengthOf = (line: Pt[], a: number, b: number) => line.slice(a + 1, b + 1).reduce((m, p, i) => m + Math.hypot(...flat(line[a + i])(p)), 0);

/**
 * The answer with every weight, width and no-trucks limit on its line told, also where the route planner saw no fault:
 * it looks at one moment, a saved route is driven on any night. `found` comes from limitsOn, tile by tile.
 */
export function withAll(answer: RouteAnswer, found: { bad: [number, number][]; why: Why[] }): RouteAnswer {
  const drawn = answer.free ?? [];
  const parts = found.bad
    .map((part, i) => ({ part: [...part] as [number, number], why: found.why[i] }))
    .filter(({ part: [a, b], why }) => why.low === undefined && !drawn.some(([s, e]) => a < e && b > s))
    .sort((x, y) => x.part[0] - y.part[0]);
  const all: typeof parts = [];
  for (const p of parts) {
    const last = all[all.length - 1];
    // The same limit again after a crossing is the same part.
    if (last && last.why.text === p.why.text && lengthOf(answer.line, last.part[1], p.part[0]) < 60) {
      last.part[1] = Math.max(last.part[1], p.part[1]);
      last.why = { ...last.why, roads: [...new Set([...(last.why.roads ?? []), ...(p.why.roads ?? [])])] };
    } else all.push({ part: p.part, why: { text: p.why.text, night: p.why.night, roads: p.why.roads } });
  }
  // A few metres are a crossing, not a road that is driven.
  const told = all.filter(({ part: [a, b] }) => lengthOf(answer.line, a, b) >= 60);
  const bad = told.map((t) => t.part);
  const why = told.map((t) => t.why);
  answer.bad.forEach((part, i) => {
    const w = answer.why?.[i] ?? { text: "", night: false };
    if (!w.text && told.some(({ part: [a, b] }) => a < part[1] && b > part[0])) return;
    if (told.some(({ part: [a, b], why: t }) => t.text === w.text && a <= part[0] + 1 && b >= part[1] - 1)) return;
    bad.push(part);
    why.push(w);
  });
  return { ...answer, bad, why };
}

/** How near the start or the end a limit may be: the last streets to a depot often have one, for all but access. */
const ACCESS_M = 3000;
/** Metres under a truck limit that are not just the way in or out. 0: trucks may go all of it. */
export function limitedMetres(answer: RouteAnswer): number {
  const n = answer.line.length - 1;
  const whole = lengthOf(answer.line, 0, n);
  return answer.bad.reduce((m, [a, b]) => {
    const [s, e] = [lengthOf(answer.line, 0, a), lengthOf(answer.line, 0, b)];
    const inside = Math.min(e, whole - ACCESS_M) - Math.max(s, ACCESS_M);
    return m + Math.max(0, inside);
  }, 0);
}

/** The furthest the route is from the way that was drawn, in metres. */
export const farthest = (path: Pt[], line: Pt[]) => Math.max(0, ...points(path, 40).map((p) => metresToLine(p, line)));
