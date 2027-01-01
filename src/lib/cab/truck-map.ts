/** Routes drawn on the truck map: shapes, saving on this phone, and small geometry. */

export type Pt = [lat: number, lon: number];
export type Place = { name: string; lat: number; lon: number };
export type Height = { feet: number; inches: number };

/** What the driver chose: two ends, and the points the route was pulled through. */
/** `free`: the legs the driver drew by hand. Weight and width limits do not stop the route there; the height always does. */
export type Plan = { from: Place; to: Place; vias: Pt[]; free?: number[]; /** The vias that only hold the way that was chosen. Not shown. */ holds?: Pt[] };

/** `night`: only the London night limit, which a permit can allow. Nothing else may ever set it. */
/** `own`: on a part the driver drew, so it is told but does not stop anything. `low`: a height limit, in inches. */
export type Why = { text: string; night: boolean; own?: boolean; low?: number; roads?: string[] };

/** What came back, for one trailer height. */
/** From `from` metres on the route runs on `road`; "" for a street with no number. `exit`: the junction where it leaves. */
export type RoadPart = { road: string; from: number; exit?: string };

export type RouteAnswer = Height & {
  line: Pt[];
  /** Where in the line each point the route was pulled through is. */
  cuts: number[];
  /** Parts of the line where no truck route was found. */
  bad: [number, number][];
  /** The parts the driver drew. Only until their limits are looked up. */
  free?: [number, number][];
  /** The reason for each of those parts. Missing on routes saved before the reasons were known. */
  why?: Why[];
  /** Missing on routes saved before the roads were named. */
  roads?: RoadPart[];
  metres: number;
  seconds: number;
  /** The height in inches, margin included, whose signs were looked up along the whole line. Missing: never looked up. */
  checked?: number;
  /** The lowest sign found on the line that is too low for that height. */
  low?: { low: number; road: string };
};

export type Choice = { id: string; plan: Plan; drawn: RouteAnswer };
/** A regular run: the first choice is the usual way, the others are spares. */
export type SavedRoute = { id: string; name: string; choices: Choice[]; pick: string };

export const MAX_ROUTES = 20;
export const MAX_CHOICES = 4;
/** A bridge this much higher than the trailer is still marked. */
export const NEAR_IN = 6;

export const inchesOf = (h: Height) => h.feet * 12 + h.inches;

/** Spare inches wanted under a sign. 0: a sign that says just the trailer's height is already too low. */
export const MARGIN_IN = 0;
/** The one rule for every height limit in the app: a sign must say more than the trailer's height. Both in inches. */
export const isTooLow = (sign: number, trailer: number) => sign <= trailer + MARGIN_IN;
export const feetText = (inches: number) => `${Math.floor(inches / 12)}'${inches % 12}"`;

/** A route drawn for a lower trailer must not be used with a higher one. */
export const tooLowFor = (drawn: Height, now: Height) => inchesOf(drawn) < inchesOf(now);

/**
 * Why a route must not be used with this trailer, or "" when its heights are in order. "lower": drawn for a lower one,
 * "low": a sign on it is too low, "unchecked": nobody has looked at its signs for this height.
 */
export function heightFault(r: Height & Pick<RouteAnswer, "checked" | "low">, now: Height): "" | "lower" | "low" | "unchecked" {
  if (r.low && isTooLow(r.low.low, inchesOf(now))) return "low";
  if (tooLowFor(r, now)) return "lower";
  return r.checked !== undefined && r.checked >= inchesOf(now) + MARGIN_IN ? "" : "unchecked";
}

export function samePlan(a: Plan, b: Plan) {
  return JSON.stringify([a.from, a.to, a.vias, a.free ?? []]) === JSON.stringify([b.from, b.to, b.vias, b.free ?? []]);
}

/** The plan without one point. The legs after it move up. */
export function withoutVia(plan: Plan, i: number): Plan {
  return { ...plan, vias: plan.vias.filter((_, j) => j !== i), free: plan.free?.filter((n) => n !== i && n !== i + 1).map((n) => (n > i ? n - 1 : n)) };
}

/** Is this point only there to hold the chosen way? Then it is not shown. */
export const held = (plan: Plan, v: Pt) => !!plan.holds?.some((h) => h[0] === v[0] && h[1] === v[1]);

export function backwards(plan: Plan): Plan {
  // Points on the carriageway of one direction are no good for the other.
  return { from: plan.to, to: plan.from, vias: plan.free?.length || plan.holds?.length ? [] : [...plan.vias].reverse() };
}

export const flat = (origin: Pt) => {
  const k = Math.cos((origin[0] * Math.PI) / 180) * 111_320;
  return (p: Pt): [number, number] => [(p[1] - origin[1]) * k, (p[0] - origin[0]) * 111_320];
};

export function metresToSegment(p: Pt, a: Pt, b: Pt): number {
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

export type Box = [south: number, west: number, north: number, east: number];
const within = ([lat, lon]: Pt, [s, w, n, e]: Box) => lat > s && lat < n && lon > w && lon < e;

/** Inner London. A lorry that only passes goes round it. */
const INNER: Box = [51.49, -0.2, 51.545, -0.035];
/** Between it and the M25, north and south. East of them the A12 and the A10 stay open, the ways to the M25: the North Circular has bridges of 15'6" further west. */
const LONDON: Box[] = [INNER, [51.545, -0.215, 51.675, -0.1], [51.35, -0.25, 51.49, 0.05]];

export const throughLondon = (line: Pt[]) => points(line, 200).filter((p) => within(p, INNER)).length > 5;
/** The parts of London to stay out of, without the ones where the trip starts or ends. Empty: it has business in the middle. */
export function roundLondon(ends: Pt[]): Box[] {
  const near = ([s, w, n, e]: Box): Box => [s - 0.005, w - 0.008, n + 0.005, e + 0.008];
  return ends.some((p) => within(p, near(INNER))) ? [] : LONDON.filter((b) => !ends.some((p) => within(p, near(b))));
}

/** The east side as well, from the North Circular to the M25: what is left is the way round the M25 itself. */
const EAST: Box = [51.56, -0.1, 51.67, 0.09];
export const wideRound = (ends: Pt[]): Box[] => {
  const all = roundLondon(ends);
  return all.length && !ends.some((p) => within(p, EAST)) ? [...all, EAST] : [];
};

/** Only the middle and the south: for a way found on the North Circular, with its low bridges shut one by one. */
export const middleOnly = (ends: Pt[]): Box[] => roundLondon(ends).filter((b) => b !== LONDON[1]);

/**
 * Places to shut on a way, one set at a time, so that the planner leaves it somewhere else. Small boxes on the road itself:
 * a big one takes the junctions beside it too, and with them the good way out. None on a short trip.
 */
export function turnOffs(line: Pt[]): Pt[][] {
  let m = 0;
  for (let i = 1; i < line.length; i++) m += Math.hypot(...flat(line[i - 1])(line[i]));
  return m < 15_000 ? [] : [0.42, 0.5, 0.58, 0.33, 0.67, 0.25, 0.75].map((at) => shutAt(line, [{ from: (at - 0.03) * m, to: (at + 0.03) * m }]));
}
/** The middle of bigger areas to shut, when the small boxes brought nothing. */
export const areas = (line: Pt[]): Pt[] => {
  let m = 0;
  for (let i = 1; i < line.length; i++) m += Math.hypot(...flat(line[i - 1])(line[i]));
  return m < 15_000 ? [] : [0.485, 0.35, 0.65].flatMap((at) => shutAt(line, [{ from: at * m, to: at * m }]).slice(0, 1));
};
export const shut = ([lat, lon]: Pt): Box => [lat - 0.012, lon - 0.02, lat + 0.012, lon + 0.02];

/** Just the closed road, not the ones around it. */
export const shutSmall = ([lat, lon]: Pt): Box => [lat - 0.0015, lon - 0.0025, lat + 0.0015, lon + 0.0025];
/** TomTom takes ten boxes: three for London, one to leave a way elsewhere, and these. */
export const MAX_SHUT = 6;
/** Where to shut the road for closures that lie on the way, `from` and `to` in metres along it. Not at the ends: there is no way round those. */
export function shutAt(line: Pt[], hits: { from: number; to: number }[]): Pt[] {
  const sofar = [0];
  for (let i = 1; i < line.length; i++) sofar.push(sofar[i - 1] + Math.hypot(...flat(line[i - 1])(line[i])));
  const end = sofar[sofar.length - 1];
  const parts = hits.length > MAX_SHUT / 3 ? [0.5] : [0.5, 0.1, 0.9];
  const spots = parts.flatMap((part) => hits.map((h) => Math.round(h.from + (h.to - h.from) * part))).filter((m) => m > 1000 && m < end - 1000);
  return [...new Set(spots)].slice(0, MAX_SHUT).map((m): Pt => {
    const i = sofar.findIndex((d) => d >= m);
    const part = (m - sofar[i - 1]) / (sofar[i] - sofar[i - 1]);
    return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * part, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * part];
  });
}

/** A road with a truck limit: `low` in inches for a bridge, otherwise what the sign says. */
export type Limit = { text: string; low?: number; night?: boolean; line: Pt[] };

/** Points along a line, every `step` metres. */
export function points(line: Pt[], step: number): Pt[] {
  return line.slice(1).flatMap((b, i) => {
    const a = line[i];
    const n = Math.ceil(Math.hypot(...flat(a)(b)) / step);
    return Array.from({ length: n }, (_, j): Pt => [a[0] + ((j + 0.5) / n) * (b[0] - a[0]), a[1] + ((j + 0.5) / n) * (b[1] - a[1])]);
  });
}

/**
 * Why a part is red. Streets beside it have limits of their own, so at each place the nearest one counts. A bridge too
 * low for the trailer always counts, however short it is.
 */
export function whyBad(part: Pt[], limits: Limit[], height: number): Why {
  const found = new Map<string, boolean>();
  for (const l of limits)
    if (l.low !== undefined && isTooLow(l.low, height) && points(l.line, 5).filter((p) => metresToLine(p, part) < 5).length > 1) found.set(l.text, false);
  // A footbridge or street that only crosses does not count; a limit along the part does, also a short one.
  const along = limits.filter((l) => {
    const all = points(l.line, 5);
    return l.low === undefined && all.filter((p) => metresToLine(p, part) < 5).length >= Math.min(4, all.length);
  });
  for (const p of points(part, 20)) {
    let near: Limit | null = null;
    let d = 10;
    for (const l of along) {
      const m = metresToLine(p, l.line);
      if (m < d) [near, d] = [l, m];
    }
    if (near) found.set(near.text, !!near.night);
  }
  return { text: [...found.keys()].join("; "), night: found.size > 0 && [...found.values()].every(Boolean) };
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
    typeof c?.id === "string" && !!plan && isPlace(plan.from) && isPlace(plan.to) && Array.isArray(plan.vias) && plan.vias.every(isPt) && (plan.free === undefined || (Array.isArray(plan.free) && plan.free.every(Number.isInteger))) &&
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
