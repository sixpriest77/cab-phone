import { type Road, roadsIn, tileOf } from "./road-tiles.ts";
import { farthest, inOrder, limitsOn, onRoads, pointsFor, tilesAlong, withLimits, withTrace } from "./trace.ts";
import { type Plan, type Pt, type RouteAnswer, type Why, feetText, metresToLine } from "./truck-map.ts";

/** Drawing by finger, with the map tiles fetched by the phone. */

const kept = new Map<string, Road[]>();

async function roadsFor(names: string[], team: string): Promise<Road[]> {
  const all = await Promise.all(
    names.map(async (name) => {
      const had = kept.get(name);
      if (had) return had;
      const res = await fetch(`/api/map/tile/${name}`, { headers: { "X-Team-Code": team }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error("tile");
      const roads = res.status === 204 ? [] : roadsIn(await res.arrayBuffer(), name, true);
      if (kept.size > 60) kept.clear();
      kept.set(name, roads);
      return roads;
    }),
  );
  return all.flat();
}

/** The plan with the drawn way in it, or a message why not. `ask` is the route planner: see pointsFor. */
export async function useWay(plan: Plan, drawn: RouteAnswer, trace: Pt[], blur: number, height: number, team: string, ask: (vias: Pt[]) => Promise<Pt[] | null>): Promise<{ plan: Plan; path: Pt[] } | { problem: string; at?: Pt }> {
  const line = inOrder(trace, drawn.line);
  let roads: Road[];
  try {
    roads = await roadsFor(tilesAlong(line), team);
  } catch {
    return { problem: "The roads did not load. Check the signal and try again." };
  }
  const way = onRoads(line, roads, height, blur);
  if (!way) return { problem: "No road found along your line. Zoom in and draw it again." };
  if ("low" in way) return { problem: `${lowText(way.low, way.name, height)} The route was not changed.`, at: way.at };
  const vias = await pointsFor(way, ask);
  if (!vias) return { problem: "No truck route along your line. The route was not changed." };
  return { plan: withTrace(plan, drawn, { path: way.path, vias }), path: way.path };
}

export const lowText = (low: number, road: string, height: number) => `HEIGHT LIMIT ${feetText(low)}${road ? ` on ${road}` : ""}. Your trailer is ${feetText(height)}. You cannot go this way.`;

/** Looks up the limits on the parts the driver drew. `blocked`: what to say when a bridge there is too low. */
export async function checkDrawn(answer: RouteAnswer, height: number, team: string, path: Pt[] | null): Promise<{ answer: RouteAnswer; blocked: string; off: boolean }> {
  if (!answer.free?.length) return { answer, blocked: "", off: false };
  const names = [...new Set(answer.free.flatMap(([a, b]) => (b > a ? tilesAlong(answer.line.slice(a, b + 1)) : [])))];
  const roads = await roadsFor(names, team).catch(() => null);
  const r = withLimits(answer, roads, height);
  return { answer: r.answer, blocked: r.blocked ? lowText(r.blocked.low!, r.blocked.roads?.[0] ?? "", height) : "", off: !!path && farthest(path, answer.line) > 60 };
}

/** Is the limit at `at` on the route, or on a road beside it? Null: not known. */
export async function isOnRoute(at: Pt, limit: string, line: Pt[] | null, height: number, team: string): Promise<boolean | null> {
  if (!line) return null;
  const close = line.map((p, i) => (i + 1 < line.length && metresToLine(at, [p, line[i + 1]]) < 60 ? i : -1)).filter((i) => i >= 0);
  if (!close.length) return false;
  const roads = await roadsFor([tileOf(at)], team).catch(() => null);
  if (!roads) return null;
  const whole = { line, free: close.map((i): [number, number] => [i, i + 1]) } as RouteAnswer;
  return limitsOn(whole, roads, height).why.some((w: Why) => w.text === limit);
}

