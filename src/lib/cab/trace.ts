import { type Road, tileOf } from "./road-tiles.ts";
import { NEAR_IN, type Plan, type Pt, type RouteAnswer, type Why, flat, metresToLine, metresToSegment, points } from "./truck-map.ts";

/** The way drawn with a finger: put on the roads, on the right carriageway, and into the plan. */

type XY = [number, number];

/** Two road ends this close may be one: the tiles cut and round the lines. */
const GAP_M = 12;
const STEP_M = 250;
export const MAX_POINTS = 60;
/** Ending this close to A or B means: up to there. */
const AT_END_M = 120;

export type Traced = { path: Pt[]; vias: Pt[] } | { low: number; name: string; at: Pt } | null;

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
  const node = (q: XY) => {
    const same = known.near(q).find((n) => Math.hypot(nodes[n][0] - q[0], nodes[n][1] - q[1]) < 1.6);
    if (same !== undefined) return same;
    known.put(q, nodes.length);
    edges.push([]);
    return nodes.push(q) - 1;
  };
  const ends = grid<XY>(50);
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
    for (let i = 0; i + 1 < full.length; i++) {
      const [a, b] = [full[i], full[i + 1]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const { d, i: k } = beside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      if (!len || d > reach) continue;
      const [hx, hy] = [trace[k + 1][0] - trace[k][0], trace[k + 1][1] - trace[k][1]];
      const along = ((b[0] - a[0]) * hx + (b[1] - a[1]) * hy) / (len * Math.hypot(hx, hy) || 1);
      const cost = (c: number) => len * ((road.main ? 1 : 1.15) + (d / blur) ** 2 + (c < -0.3 ? 4 : 0));
      const [u, v] = [node(a), node(b)];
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
      if (!over) edges[i].push({ to: n, cost: 25 + 8 * d, road: null });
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
  const tooLow = (r: Road | null) => r?.limit?.low !== undefined && r.limit.low < height;
  const walls = lines.filter((l) => tooLow(l.road)).map((l) => l.line);
  const any = follow(trace, lines, blur, reach, []);
  const safe = follow(trace, lines.filter((l) => !tooLow(l.road)), blur, reach, walls);
  if (!any) return null;
  const low = any.roads.findIndex(tooLow);
  if (low >= 0 && (!safe || safe.cost > any.cost * 1.3 + 60)) return { low: any.roads[low]!.limit!.low!, name: any.roads[low]!.name, at: back(any.path[low]) };
  const way = safe ?? any;
  if (way.path.length < 2) return null;

  const path = way.path.map(back);
  const spots = points(path, 10);
  const step = Math.max(STEP_M, (spots.length * 10) / 40);
  const mine = new Set(way.roads);
  const others = lines.filter((l) => !mine.has(l.road));
  // Where no other road runs close, so that the point cannot be taken for a point on that one.
  const clear = (p: Pt) => {
    const q = to(p);
    let d = 30;
    for (const { line } of others) for (let i = 0; i + 1 < line.length; i++) d = Math.min(d, gap(q, line[i], line[i + 1]).d);
    return d;
  };
  const vias: Pt[] = [];
  const edge = Math.min(3, Math.floor(spots.length / 3));
  for (let m = edge * 10; m <= (spots.length - 1 - edge) * 10; m += step) {
    const round = spots.slice(Math.max(edge, Math.round(m / 10) - 6), Math.min(spots.length - edge, Math.round(m / 10) + 7));
    vias.push(round.map((p) => ({ p, d: clear(p) })).reduce((a, b) => (b.d > a.d ? b : a)).p);
  }
  const end = spots[spots.length - 1 - edge];
  if (Math.hypot(...flat(end)(vias[vias.length - 1])) > 80) vias.push(end);
  return { path, vias };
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
        why.push({ text, roads: road.name ? [road.name] : [], night: !!road.limit.night, own: !(road.limit.low! <= height), low: road.limit.low });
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
  return { answer: { ...rest, bad, why }, blocked: own.why.find((w) => w.low !== undefined && w.low < height) ?? null };
}

/** The furthest the route is from the way that was drawn, in metres. */
export const farthest = (path: Pt[], line: Pt[]) => Math.max(0, ...points(path, 40).map((p) => metresToLine(p, line)));
