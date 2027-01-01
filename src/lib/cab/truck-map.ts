/** Routes drawn on the truck map: shapes, saving on this phone, and small geometry. */

export type Pt = [lat: number, lon: number];
export type Place = { name: string; lat: number; lon: number };
type Height = { feet: number; inches: number };

/** What the driver chose: two ends, and the points the route was pulled through. */
export type Plan = { from: Place; to: Place; vias: Pt[] };

/** What came back, for one trailer height. */
export type RouteAnswer = Height & {
  line: Pt[];
  /** Where in the line each point the route was pulled through is. */
  cuts: number[];
  /** Parts of the line where no truck route was found. */
  bad: [number, number][];
  metres: number;
  seconds: number;
};

export type Choice = { id: string; plan: Plan; drawn: RouteAnswer };
/** A regular run: the first choice is the usual way, the others are spares. */
export type SavedRoute = { id: string; name: string; choices: Choice[]; pick: string };

export const MAX_ROUTES = 20;
export const MAX_CHOICES = 4;
/** A bridge this much higher than the trailer is still marked. */
export const NEAR_IN = 6;

export const inchesOf = (h: Height) => h.feet * 12 + h.inches;
export const feetText = (inches: number) => `${Math.floor(inches / 12)}'${inches % 12}"`;

/** A route drawn for a lower trailer must not be used with a higher one. */
export const tooLowFor = (drawn: Height, now: Height) => inchesOf(drawn) < inchesOf(now);

export function samePlan(a: Plan, b: Plan) {
  return JSON.stringify([a.from, a.to, a.vias]) === JSON.stringify([b.from, b.to, b.vias]);
}

export function backwards(plan: Plan): Plan {
  return { from: plan.to, to: plan.from, vias: [...plan.vias].reverse() };
}

const flat = (origin: Pt) => {
  const k = Math.cos((origin[0] * Math.PI) / 180) * 111_320;
  return (p: Pt): [number, number] => [(p[1] - origin[1]) * k, (p[0] - origin[0]) * 111_320];
};

function metresToSegment(p: Pt, a: Pt, b: Pt): number {
  const at = flat(p);
  const [ax, ay] = at(a);
  const [bx, by] = at(b);
  const len = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = len ? Math.min(1, Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / len)) : 0;
  return Math.hypot(ax + t * (bx - ax), ay + t * (by - ay));
}

export function metresToLine(p: Pt, line: Pt[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) best = Math.min(best, metresToSegment(p, line[i], line[i + 1]));
  return best;
}

/** The limit that most of a red part lies on. Streets beside it have limits of their own, so the nearest one counts. */
export function limitOn(part: Pt[], roads: { limit: string; line: Pt[] }[]): string {
  const votes = new Map<string, number>();
  for (let i = 0; i + 1 < part.length; i++) {
    const [a, b] = [part[i], part[i + 1]];
    const steps = Math.ceil(Math.hypot(...flat(a)(b)) / 20);
    for (let n = 0; n < steps; n++) {
      const t = (n + 0.5) / steps;
      const at: Pt = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      let near = { limit: "", d: 10 };
      for (const r of roads) {
        const d = metresToLine(at, r.line);
        if (d < near.d) near = { limit: r.limit, d };
      }
      if (near.limit) votes.set(near.limit, (votes.get(near.limit) ?? 0) + 1);
    }
  }
  return [...votes].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "";
}

/** Which place in `vias` a new point gets when the line is grabbed at `p`: it must stay in driving order. */
export function insertAt(p: Pt, drawn: Pick<RouteAnswer, "line" | "cuts">): number {
  let best = Infinity;
  let where = 0;
  for (let i = 0; i + 1 < drawn.line.length; i++) {
    const d = metresToSegment(p, drawn.line[i], drawn.line[i + 1]);
    if (d < best) [best, where] = [d, i];
  }
  return drawn.cuts.filter((c) => c <= where).length;
}

/** Fewer points, never more than `tolerance` metres off. A long route would otherwise fill the phone's storage. */
export function thin(r: RouteAnswer, tolerance = 5): RouteAnswer {
  const n = r.line.length;
  if (n < 3) return r;
  const fixed = [...new Set([0, n - 1, ...r.cuts, ...r.bad.flat()])].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
  const keep = new Set(fixed);
  const todo = fixed.slice(1).map((end, i): [number, number] => [fixed[i], end]);
  while (todo.length) {
    const [a, b] = todo.pop()!;
    let far = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = metresToSegment(r.line[i], r.line[a], r.line[b]);
      if (d > far) [far, at] = [d, i];
    }
    if (at > 0) {
      keep.add(at);
      todo.push([a, at], [at, b]);
    }
  }
  const order = [...keep].sort((a, b) => a - b);
  const moved = new Map(order.map((from, to) => [from, to]));
  const to = (i: number) => moved.get(Math.min(Math.max(i, 0), n - 1))!;
  return { ...r, line: order.map((i) => r.line[i]), cuts: r.cuts.map(to), bad: r.bad.map(([a, b]) => [to(a), to(b)]) };
}

/** The point `metres` along the line from index `i`, forwards (step 1) or backwards (step -1). */
function along(line: Pt[], i: number, step: 1 | -1, metres: number): Pt | null {
  let left = metres;
  for (; line[i + step]; i += step) {
    const [x, y] = flat(line[i])(line[i + step]);
    const len = Math.hypot(x, y);
    if (len >= left) {
      const t = left / len;
      return [line[i][0] + t * (line[i + step][0] - line[i][0]), line[i][1] + t * (line[i + step][1] - line[i][1])];
    }
    left -= len;
  }
  return null;
}

/** The route runs to a pulled point and comes back the same way: a truck would have to turn round there. */
export function turnsBack({ line, cuts }: Pick<RouteAnswer, "line" | "cuts">): boolean {
  return cuts.some((c) => {
    const before = along(line, c, -1, 80);
    const after = along(line, c, 1, 80);
    return !!before && !!after && Math.hypot(...flat(before)(after)) < 25;
  });
}

const STORE = "cab-map-v1";

const isPt = (p: unknown): p is Pt => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n));
const isPlace = (p: Place | undefined) => !!p && typeof p.name === "string" && isPt([p.lat, p.lon]);

function goodChoice(c: Choice | undefined): boolean {
  const { plan, drawn } = c ?? {};
  return (
    typeof c?.id === "string" && !!plan && isPlace(plan.from) && isPlace(plan.to) && Array.isArray(plan.vias) && plan.vias.every(isPt) &&
    !!drawn && Array.isArray(drawn.line) && drawn.line.length > 1 && drawn.line.every(isPt) && Array.isArray(drawn.cuts) && Array.isArray(drawn.bad) &&
    [drawn.feet, drawn.inches, drawn.metres, drawn.seconds].every((n) => Number.isFinite(n))
  );
}

export function loadRoutes(): SavedRoute[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? "[]") as SavedRoute[];
    return (Array.isArray(raw) ? raw : []).flatMap((r) => {
      const choices = Array.isArray(r?.choices) ? r.choices.filter(goodChoice) : [];
      return typeof r?.id === "string" && choices.length ? [{ id: r.id, name: String(r.name ?? ""), choices, pick: String(r.pick ?? "") }] : [];
    });
  } catch {
    return [];
  }
}

/** False when the phone could not keep it. */
export function storeRoutes(routes: SavedRoute[]): boolean {
  try {
    localStorage.setItem(STORE, JSON.stringify(routes));
    return true;
  } catch {
    return false;
  }
}
