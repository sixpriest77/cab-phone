import { checkRoute } from "./draw-way.ts";
import { type Low, limitedMetres } from "./trace.ts";
import { type Pt, type RouteAnswer, metresToLine, points, roundLondon, thin, throughLondon, turnOffs } from "./truck-map.ts";

/** Two or more ways to choose from. Each one has had its heights looked up; one with a low bridge is
 * never in the list, nor one with a road on the way that trucks may not use, unless there is no other. */

const MOST = 3;
/** Two ways are the same when neither leaves the other by more than this. */
const SAME_M = 400;
/** A way that takes this much longer than the quickest is no choice. */
const SLOW = 1.5;
/** Round a closure a longer way is better than none. */
const SLOW_ROUND = 2.5;
const off = (a: Pt[], b: Pt[], step = 200) => points(a, step).filter((p) => metresToLine(p, b) > SAME_M).length;
export const alike = (a: RouteAnswer, b: RouteAnswer) => !off(a.line, b.line) && !off(b.line, a.line);

export type Ways = {
  /** No way without a truck limit was found: the list is the one with the least of it. */
  limited: boolean;
  list: RouteAnswer[];
  /** The one the planner gives by itself. The others need points to hold them. */
  own: RouteAnswer | null;
  /** The lowest sign on the ways that were left out. */
  blocked: Low | null;
};

/** For a saved way: what it is, the places where it is closed, and whether a way is closed somewhere. */
export type Instead = { have: RouteAnswer | null; avoid: Pt[]; shut: (line: Pt[]) => boolean };

export async function findWays(ask: (ways: "more" | "round" | "else", block?: Pt) => Promise<RouteAnswer[]>, height: number, team: string, instead?: Instead): Promise<Ways> {
  const have = instead?.have ?? null;
  const round = !!instead?.avoid.length;
  const limits = new Map<RouteAnswer, number>();
  const list: RouteAnswer[] = [];
  let own: RouteAnswer | null = null;
  let blocked: Low | null = null;
  let failed: Error | null = null;
  let across = false;
  const add = async (found: RouteAnswer[], first: boolean) => {
    for (const [i, one] of found.entries()) {
      const r = await checkRoute(one, height, team, null).catch((e: Error) => void (failed = e));
      if (!r) continue;
      if (r.blocked) {
        if (!blocked || r.blocked.low < blocked.low) blocked = r.blocked;
        continue;
      }
      const answer = thin(r.answer);
      // Only where the trip has business in the middle of London may it go through there.
      if (passing && throughLondon(answer.line)) {
        across = true;
        continue;
      }
      if ((have && alike(have, answer)) || list.some((x) => alike(x, answer))) continue;
      limits.set(answer, limitedMetres(r.answer));
      list.push(answer);
      if (first && !i) own = answer;
    }
  };
  const more = await ask("more");
  const ends = more[0] ? [more[0].line[0], more[0].line[more[0].line.length - 1]] : [];
  const passing = roundLondon(ends).length > 0;
  await add(more, true);
  const inner = more.some((r) => throughLondon(r.line));
  // The way round is a bonus: without an answer the others still count.
  const good = () => {
    const clean = list.filter((a) => !limits.get(a) && !instead?.shut(a.line));
    const best = Math.min(...clean.map((a) => a.seconds), have?.seconds ?? Infinity);
    return clean.filter((a) => a.seconds <= best * (round ? SLOW_ROUND : SLOW));
  };
  if (round || inner || good().length < 2) await add(await ask("round").catch(() => []), false);
  // Still one: leave it at another place, and see where that leads.
  const only = good();
  const first = only[0] ?? have;
  if (first && only.length < 2)
    for (const spot of turnOffs(first.line)) {
      await add(await ask("else", spot).catch(() => []), false);
      if (good().length > 1) break;
    }
  if (!list.length && failed) throw failed;
  if (instead) return { list: good().slice(0, MOST), own, blocked, limited: false };
  if (!list.length && across) throw new Error("No way found that trucks may use. The only one goes through the middle of London.");
  const clean = good();
  if (clean.length) return { list: clean.slice(0, MOST), own, blocked, limited: false };
  const least = [...list].sort((a, b) => limits.get(a)! - limits.get(b)!).slice(0, 1);
  return { list: least, own, blocked, limited: least.length > 0 };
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
