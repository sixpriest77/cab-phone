import { checkRoute } from "./draw-way.ts";
import type { Low } from "./trace.ts";
import { type Pt, type RouteAnswer, metresToLine, points, thin, throughLondon } from "./truck-map.ts";

/** Two or more ways to choose from. Each one has had its heights looked up; one with a low bridge is never in the list. */

const MOST = 3;
/** Two ways are the same when neither leaves the other by more than this. */
const SAME_M = 400;
const off = (a: Pt[], b: Pt[], step = 200) => points(a, step).filter((p) => metresToLine(p, b) > SAME_M).length;
const alike = (a: RouteAnswer, b: RouteAnswer) => !off(a.line, b.line) && !off(b.line, a.line);

export type Ways = {
  list: RouteAnswer[];
  /** The one the planner gives by itself. The others need points to hold them. */
  own: RouteAnswer | null;
  /** The lowest sign on the ways that were left out. */
  blocked: Low | null;
};

export async function findWays(ask: (ways: "more" | "round") => Promise<RouteAnswer[]>, height: number, team: string): Promise<Ways> {
  const list: RouteAnswer[] = [];
  let own: RouteAnswer | null = null;
  let blocked: Low | null = null;
  let failed: Error | null = null;
  const add = async (found: RouteAnswer[], first: boolean) => {
    for (const [i, one] of found.entries()) {
      const r = await checkRoute(one, height, team, null).catch((e: Error) => void (failed = e));
      if (!r) continue;
      if (r.blocked) {
        if (!blocked || r.blocked.low < blocked.low) blocked = r.blocked;
        continue;
      }
      const answer = thin(r.answer);
      if (list.some((x) => alike(x, answer))) continue;
      list.push(answer);
      if (first && !i) own = answer;
    }
  };
  const more = await ask("more");
  await add(more, true);
  const inner = more.some((r) => throughLondon(r.line));
  // The way round is a bonus: without an answer the others still count.
  if (inner || list.length < 2) await add(await ask("round").catch(() => []), false);
  if (!list.length && failed) throw failed;
  // Ways through the middle of London last.
  list.sort((a, b) => Number(throughLondon(a.line)) - Number(throughLondon(b.line)));
  return { list: list.slice(0, MOST), own, blocked };
}

/**
 * Points that make the planner give this very way again, as few as it takes: places in the line, in order. `ask`: the
 * planner's line through such points.
 */
export async function holdWay(line: Pt[], ask: (vias: Pt[]) => Promise<Pt[]>, rounds = 6): Promise<number[]> {
  const at: number[] = [];
  const spots = points(line, 150);
  for (let round = 0; round < rounds; round++) {
    const got = thin({ line: await ask(at.map((i) => line[i])), cuts: [], bad: [] } as unknown as RouteAnswer).line;
    let best: [number, number] = [0, -1];
    let from = -1;
    spots.forEach((p, i) => {
      if (metresToLine(p, got) <= 60) return void (from = -1);
      if (from < 0) from = i;
      if (i - from > best[1] - best[0]) best = [from, i];
    });
    if (best[1] < 0) break;
    const mid = spots[(best[0] + best[1]) >> 1];
    let near = -1;
    let d = Infinity;
    line.forEach((p, i) => {
      const m = metresToLine(mid, [p, p]);
      if (i && i < line.length - 1 && !at.includes(i) && m < d) [near, d] = [i, m];
    });
    if (near < 0) break;
    at.push(near);
    at.sort((a, b) => a - b);
  }
  return at;
}
