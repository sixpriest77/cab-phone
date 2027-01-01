import { type RouteAsk, checkRoute, lowText, roadsFor } from "./draw-way.ts";
import { type Road, tileOf } from "./road-tiles.ts";
import { type Plan, type Pt, type RouteAnswer, feetText, flat, isTooLow, thin, turnsBack } from "./truck-map.ts";

/** A way made of taps on the roads: each tap is a point the truck route has to pass, in the order of the taps. */

/** How far from a road a tap may land, in metres, at the widest zoom. */
const MOST_REACH = 1200;
/** The other carriageway and the slip beside it. */
const BESIDE_M = 60;
export const MAX_TAPS = 12;

/** `px`: metres in a pixel of the map. A fingertip covers about 24 of them. */
export const reachFor = (px: number) => Math.min(MOST_REACH, Math.max(25, 24 * px));

function nearestOn(road: Road, at: Pt): { p: Pt; d: number; dir: [number, number] } {
  const to = flat(at);
  let best = { p: road.line[0], d: Infinity, dir: [0, 0] as [number, number] };
  for (let i = 0; i + 1 < road.line.length; i++) {
    const [a, b] = [road.line[i], road.line[i + 1]];
    const [[ax, ay], [bx, by]] = [to(a), to(b)];
    const len = Math.hypot(bx - ax, by - ay);
    if (!len) continue;
    const t = Math.min(1, Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / len ** 2));
    const d = Math.hypot(ax + t * (bx - ax), ay + t * (by - ay));
    if (d < best.d) best = { p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], d, dir: [(bx - ax) / len, (by - ay) / len] };
  }
  return best;
}

/**
 * The places on the roads a tap can mean: the nearest road and, where the two directions have a carriageway each, the other
 * one. Far out the map shows only the main roads, so only those are meant. `low`: the only road there has a low bridge.
 */
export function tapSpots(at: Pt, roads: Road[], height: number, px: number): { spots: Pt[]; low: Road | null; road?: Road } {
  const reach = reachFor(px);
  const near = roads.filter((r) => r.line.length > 1).map((road) => ({ road, ...nearestOn(road, at) })).filter((r) => r.d <= reach).sort((a, b) => a.d - b.d);
  const main = near.filter((r) => r.road.main);
  // Close in a main road still wins when the finger nearly touched it.
  const meant = main.length && (px > 8 || main[0].d < near[0].d + 12 * px) ? main : near;
  const fits = meant.filter((r) => r.road.limit?.low === undefined || !isTooLow(r.road.limit.low, height));
  const first = fits[0];
  if (!first || (meant[0] !== first && px < 8 && first.d > meant[0].d + BESIDE_M / 2)) return { spots: [], low: meant[0]?.road ?? null };
  const spots = [first.p];
  if (first.road.oneWay) {
    const other = fits.find((r) => r.road.oneWay && r.d < first.d + BESIDE_M && r.dir[0] * first.dir[0] + r.dir[1] * first.dir[1] < -0.7);
    if (other) spots.push(other.p);
  }
  return { spots, low: null, road: first.road };
}

/** The tiles a tap can mean a road in. */
export function tapTiles([lat, lon]: Pt, px: number): string[] {
  const r = reachFor(px) / 111_320;
  const k = r / Math.cos((lat * Math.PI) / 180);
  return [...new Set([-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => tileOf([lat + i * r, lon + j * k]))))];
}

export type Step = { plan: Plan; answer: RouteAnswer };

/** The route with one more point, or why that point is no good. `ask`: the truck planner, null when it has no way. */
export async function tapWay(plan: Plan, before: Pt[], at: Pt, px: number, height: number, team: string, ask: RouteAsk): Promise<Step | { problem: string; at: Pt }> {
  const n = before.length + 1;
  if (n > MAX_TAPS) return { problem: `${MAX_TAPS} points are the most.`, at };
  const bad = (why: string, where = at) => ({ problem: `Point ${n} does not work: ${why}${n > 1 ? " The points before it are kept." : ""}`, at: where });
  const roads = await roadsFor(tapTiles(at, px), team).catch(() => null);
  if (!roads) return bad("the roads did not load. Check the signal and tap again.");
  const { spots, low } = tapSpots(at, roads, height, px);
  if (low?.limit?.low !== undefined) return bad(lowText(low.limit.low, low.name, height));
  if (!spots.length) return bad("there is no road here. Zoom in and tap on the road.");
  const next = (p: Pt): Plan => ({ from: plan.from, to: plan.to, vias: [...before, p], holds: [...before, p] });
  const one = async (p: Pt) => {
    const vias = [...before, p];
    const got = await ask(vias, 0);
    if (!got) return { p, none: true as const };
    const r = await checkRoute(got, height, team, null);
    if (!r.blocked) return { p, ...r };
    // A second try keeps further from low bridges. Without one, the bridge is the reason to tell.
    const again = await ask(vias, 2);
    return { p, ...(again ? await checkRoute(again, height, team, null) : r) };
  };
  const all = await Promise.all(spots.map(one));
  const good = all.flatMap((r) => ("none" in r || r.blocked ? [] : [r])).sort((a, b) => Number(turnsBack(a.answer)) - Number(turnsBack(b.answer)) || a.answer.seconds - b.answer.seconds)[0];
  if (good && turnsBack(good.answer)) return bad("the truck would have to turn round there. Tap the road a bit further along.", good.p);
  if (good) return { plan: next(good.p), answer: thin(good.answer) };
  const stop = all.flatMap((r) => ("none" in r || !r.blocked ? [] : [r.blocked]))[0];
  return stop ? bad(lowText(stop.low, stop.road, height), spots[0]) : bad(`no way for a ${feetText(height)} truck was found through it. Tap another road.`, spots[0]);
}

/** The road under a tap, for a warning on it. A low bridge is no reason against one. */
export async function roadAt(at: Pt, px: number, team: string): Promise<{ at: Pt; road: string } | null> {
  const { spots, road } = tapSpots(at, await roadsFor(tapTiles(at, px), team), 0, px);
  return road ? { at: spots[0], road: road.ref || road.name } : null;
}
