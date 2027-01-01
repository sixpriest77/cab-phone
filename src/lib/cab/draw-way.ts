import { type Road, roadsIn, tileOf } from "./road-tiles.ts";
import { type Low, farthest, inOrder, limitsOn, lowOn, withAll, onRoads, pointsFor, tilesAlong, withLimits, withTrace } from "./trace.ts";
import { type Height, MARGIN_IN, type Plan, type Pt, type RouteAnswer, type Why, feetText, inchesOf, isTooLow, metresToLine, points } from "./truck-map.ts";

/** Drawing by finger, with the map tiles fetched by the phone. */

const kept = new Map<string, Road[]>();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tileData(name: string, team: string): Promise<ArrayBuffer | null> {
  for (let n = 0; ; n++) {
    const res = await fetch(`/api/map/tile/${name}`, { headers: { "X-Team-Code": team }, signal: AbortSignal.timeout(15_000) });
    if (res.ok) return res.status === 204 ? null : await res.arrayBuffer();
    if (res.status !== 429 || n === 2) throw new Error("tile");
    await wait(1500 * (n + 1));
  }
}

/**
 * The height signs on the whole line that are too low. Throws when a tile does not load: then nothing is known, and the
 * route must not be shown as good. `reach`: more for a saved line, which has been thinned.
 * `other`: gets the limits that are not a height.
 */
export async function lowSigns(line: Pt[], height: number, team: string, reach = 8, other?: { bad: [number, number][]; why: Why[] }): Promise<Low[]> {
  const names = tilesAlong(line);
  const found: Low[] = [];
  // The steps of the route in each tile, for the other limits.
  const steps = new Map<string, [number, number][]>();
  if (other)
    for (let i = 0; i + 1 < line.length; i++) {
      const name = tileOf([(line[i][0] + line[i + 1][0]) / 2, (line[i][1] + line[i + 1][1]) / 2]);
      const runs = steps.get(name) ?? [];
      const last = runs[runs.length - 1];
      if (last && last[1] === i) last[1] = i + 1;
      else runs.push([i, i + 1]);
      steps.set(name, runs);
    }
  const next = async () => {
    for (let name = names.pop(); name; name = names.pop()) {
      const data = await tileData(name, team);
      if (!data) continue;
      // All roads only where a low one is: reading them is the slow part.
      const limited = roadsIn(data, name, false);
      const low = limited.some((r) => r.limit?.low !== undefined && isTooLow(r.limit.low, height));
      const mine = limited.some((r) => r.limit && r.limit.low === undefined) ? steps.get(name) : undefined;
      if (!low && !mine) continue;
      const roads = roadsIn(data, name, true);
      if (low) found.push(...lowOn(line, roads, height, reach));
      if (mine && other) {
        const r = limitsOn({ line, free: mine } as RouteAnswer, roads, height);
        other.bad.push(...r.bad);
        other.why.push(...r.why);
      }
    }
  };
  await Promise.all([next(), next(), next(), next(), next(), next()]);
  return found.sort((a, b) => a.low - b.low);
}

/** The saved answer with its heights looked up for this trailer. Throws when the tiles do not load. */
export async function recheck(answer: RouteAnswer, now: Height, team: string): Promise<RouteAnswer> {
  const [low] = await lowSigns(answer.line, inchesOf(now), team, 13);
  const { low: _, ...rest } = answer;
  return { ...rest, checked: inchesOf(now) + MARGIN_IN, ...(low ? { low: { low: low.low, road: low.road } } : {}) };
}

export async function roadsFor(names: string[], team: string): Promise<Road[]> {
  const all = await Promise.all(
    names.map(async (name) => {
      const had = kept.get(name);
      if (had) return had;
      const data = await tileData(name, team);
      const roads = data ? roadsIn(data, name, true) : [];
      if (kept.size > 60) kept.clear();
      kept.set(name, roads);
      return roads;
    }),
  );
  return all.flat();
}

/** The truck planner through these points, A and B added. `raise`: a second try, for a higher trailer. */
export type RouteAsk = (vias: Pt[], raise: number) => Promise<RouteAnswer | null>;

/** The plan with the drawn way in it, or a message why not. `ask` is the route planner: see pointsFor. */
export async function useWay(plan: Plan, drawn: RouteAnswer, trace: Pt[], blur: number, height: number, team: string, ask: (vias: Pt[]) => Promise<Pt[] | null>): Promise<{ plan: Plan; path: Pt[]; left?: string[] } | { problem: string; at?: Pt }> {
  const line = inOrder(trace, drawn.line);
  let roads: Road[];
  try {
    roads = await roadsFor(tilesAlong(line), team);
  } catch {
    return { problem: "The roads did not load. Check the signal and try again." };
  }
  const way = onRoads(line, roads, height, blur);
  if (!way) {
    // The first place with no road under it, often a slip of the finger at the end.
    const reach = Math.max(50, 3.5 * blur);
    const spots = [line[0], ...points(line, 200), line[line.length - 1]];
    const lost = spots.find((p) => !roads.some((road) => road.line.length > 1 && metresToLine(p, road.line) <= reach));
    return { problem: lost ? "There is no road under your line at the place shown. Undo that line, or draw it again closer in." : "Your line does not follow one road after the other. Undo the last line, or draw it again closer in.", at: lost };
  }
  if ("low" in way) return { problem: `${lowText(way.low, way.name, height)} The route was not changed.`, at: way.at };
  const vias = await pointsFor(way, ask);
  if (!vias) return { problem: `The planner has no way for a ${feetText(height)} truck along your line. The route was not changed.` };
  return { plan: withTrace(plan, drawn, { path: way.path, vias }), path: way.path, left: way.left };
}

export const lowText = (low: number, road: string, height: number) => `HEIGHT LIMIT ${feetText(low)}${road ? ` on ${road}` : ""}. Your trailer is ${feetText(height)}. You cannot go this way.`;

export const NOT_CHECKED = "The height limits on this route could not be checked, so it is not shown as good. Check the signal and try again.";

/**
 * Every route, TomTom's own too, before it is shown: the height signs and the other limits on all of it, more
 * strictly on the parts the driver drew. `blocked`: what to say when a sign is too low. Throws when the heights could not be looked up.
 */
export async function checkRoute(answer: RouteAnswer, height: number, team: string, path: Pt[] | null): Promise<{ answer: RouteAnswer; blocked: Low | null; signs: Low[]; off: boolean }> {
  const other: { bad: [number, number][]; why: Why[] } = { bad: [], why: [] };
  const signs = await lowSigns(answer.line, height, team, 8, other).catch(() => {
    throw new Error(NOT_CHECKED);
  });
  const off = !!path && farthest(path, answer.line) > 60;
  const told = withAll(answer, other);
  let known = told;
  let drawn: Why | null = null;
  if (answer.free?.length) {
    const names = [...new Set(answer.free.flatMap(([a, b]) => (b > a ? tilesAlong(answer.line.slice(a, b + 1)) : [])))];
    const r = withLimits(told, await roadsFor(names, team).catch(() => null), height);
    [known, drawn] = [r.answer, r.blocked];
  }
  // A reason already told as too low (a part TomTom had no truck way for) stops the route as well.
  const low = known.why?.find((w) => w.low !== undefined && isTooLow(w.low, height));
  const why = drawn ?? low;
  const blocked = signs[0] ?? (why ? { low: why.low!, road: why.roads?.[0] ?? "", at: answer.line[0] } : null);
  return { answer: { ...known, checked: height + MARGIN_IN }, blocked, signs, off };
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

