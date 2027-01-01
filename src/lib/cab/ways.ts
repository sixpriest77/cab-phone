import { checkRoute } from "./draw-way.ts";
import { type Low, limitedMetres } from "./trace.ts";
import { type Pt, type RouteAnswer, feetText, metresToLine, points, roundLondon, thin, throughLondon, MAX_SHUT, areas, turnOffs } from "./truck-map.ts";

/** Two or more ways to choose from. Each one has had its heights looked up; one with a low bridge is
 * never in the list, nor one with a road on the way that trucks may not use, unless there is no other. */

const MOST = 3;
/** Two ways are the same when neither leaves the other by more than this. */
const SAME_M = 400;
/** A choice has to be another road for at least this part of the trip, not one exit off and on again. */
const OTHER = 0.15;
const differs = (a: Pt[], b: Pt[]) => off(a, b, 500) / points(a, 500).length >= OTHER;
/** More of a limit than the saved way has, in metres, that makes no difference. */
const SAME_LIMIT_M = 100;
/** A way that takes this much longer than the quickest is no choice. */
const SLOW = 1.5;
/** Round a closure a longer way is better than none. */
const SLOW_ROUND = 2.5;
const AGAIN_MS = 1200;
const off = (a: Pt[], b: Pt[], step = 200) => points(a, step).filter((p) => metresToLine(p, b) > SAME_M).length;
export const alike = (a: RouteAnswer, b: RouteAnswer) => !off(a.line, b.line) && !off(b.line, a.line);

const inPairs = <T,>(all: T[]) => all.flatMap((_, i) => (i % 2 ? [] : [all.slice(i, i + 2)]));
/** What the longest limit away from the ends says. */
function longestLimit(a: RouteAnswer): string {
  let most = 0;
  let text = "a truck limit";
  a.bad.forEach(([from, to], i) => {
    const m = limitedMetres({ ...a, bad: [[from, to]], why: a.why?.[i] ? [a.why[i]] : undefined });
    if (m <= most) return;
    most = m;
    const w = a.why?.[i];
    text = `${w?.text || "a truck limit"}${w?.roads?.length ? ` on ${w.roads[0]}` : ""}`;
  });
  return text;
}

export type Ways = {
  /** No way without a truck limit was found: the list is the one with the least of it. */
  limited: boolean;
  list: RouteAnswer[];
  /** The one the planner gives by itself. The others need points to hold them. */
  own: RouteAnswer | null;
  /** The lowest sign on the ways that were left out. */
  blocked: Low | null;
  /** Why other ways were left out: "18 t, 12-7am on Hollybush Hill". */
  left: string[];
  /** Searches made, and how many of them got no answer. */
  asked: number;
  silent: number;
};

/** For a saved way: what it is, the places where it is closed, and whether a way is closed somewhere. */
export type Instead = { have: RouteAnswer | null; avoid: Pt[]; shut: (line: Pt[]) => boolean; permit?: boolean };

/** Without the parts only London's night limit forbids, for a driver whose company has the permit. */
function notNight(a: RouteAnswer): RouteAnswer {
  const is = a.bad.map((_, i) => !a.why?.[i]?.night);
  return { ...a, bad: a.bad.filter((_, i) => is[i]), why: a.why?.filter((_, i) => is[i]) };
}
/** Metres of the way, away from its ends, that need the night permit. */
export const nightMetres = (a: RouteAnswer) => limitedMetres(a) - limitedMetres(notNight(a));
/** One spot in each limit on the way, in metres along it. */
function limitSpots(a: RouteAnswer): Pt[] {
  return a.bad.flatMap((part, i) => {
    if (!limitedMetres({ ...a, bad: [part], why: a.why?.[i] ? [a.why[i]] : undefined })) return [];
    return [a.line[(part[0] + part[1]) >> 1]];
  });
}

export async function findWays(ask: (ways: "more" | "round" | "else" | "mend" | "wide", avoid?: Pt[], block?: Pt) => Promise<RouteAnswer[]>, height: number, team: string, instead?: Instead): Promise<Ways> {
  const have = instead?.have ?? null;
  const round = !!instead?.avoid.length;
  const limits = new Map<RouteAnswer, number>();
  const list: RouteAnswer[] = [];
  let own: RouteAnswer | null = null;
  let blocked: Low | null = null;
  let failed: Error | null = null;
  let across = false;
  const left = new Set<string>();
  const minded = (a: RouteAnswer) => (instead?.permit ? notNight(a) : a);
  const allowed = have ? limitedMetres(minded(have)) + SAME_LIMIT_M : 0;
  /** Ways with only a few places that spoil them, and those places. */
  const nearly: { spots: Pt[]; seconds: number }[] = [];
  const spoilt = (a: RouteAnswer, signs: Pt[]) => {
    const spots = [...signs, ...limitSpots(minded(a))];
    if (spots.length && !(passing && throughLondon(a.line))) nearly.push({ spots, seconds: a.seconds });
  };
  const add = async (found: RouteAnswer[], first: boolean) => {
    for (const [i, one] of found.entries()) {
      const r = await checkRoute(one, height, team, null).catch((e: Error) => void (failed = e));
      if (!r) continue;
      if (r.blocked) {
        if (!blocked || r.blocked.low < blocked.low) blocked = r.blocked;
        left.add(`low bridge ${feetText(r.blocked.low)}${r.blocked.road ? ` on ${r.blocked.road}` : ""}`);
        spoilt(r.answer, r.signs.map((l) => l.at));
        continue;
      }
      const answer = thin(r.answer);
      // Only where the trip has business in the middle of London may it go through there.
      if (passing && throughLondon(answer.line)) {
        across = true;
        left.add("through the middle of London");
        continue;
      }
      if ((have && alike(have, answer)) || list.some((x) => alike(x, answer))) continue;
      const limited = limitedMetres(minded(r.answer));
      limits.set(answer, limited);
      if (limited > allowed) {
        left.add(longestLimit(minded(r.answer)));
        spoilt(r.answer, []);
      }
      list.push(answer);
      if (first && !i) own = answer;
    }
  };
  let asked = 1;
  let silent = 0;
  // A search that fails is tried once more, and counted: "nothing found" must not hide "nobody answered".
  const also = async (kind: "round" | "else" | "mend" | "wide", avoid?: Pt[], block?: Pt): Promise<RouteAnswer[]> => {
    asked++;
    try {
      return await ask(kind, avoid, block);
    } catch {
      await new Promise((ok) => setTimeout(ok, AGAIN_MS));
      return ask(kind, avoid, block).catch(() => (silent++, []));
    }
  };
  const more = await ask("more");
  const ends = more[0] ? [more[0].line[0], more[0].line[more[0].line.length - 1]] : [];
  const passing = roundLondon(ends).length > 0;
  await add(more, true);
  const inner = more.some((r) => throughLondon(r.line));
  // The way round is a bonus: without an answer the others still count.
  const good = (closed = false) => {
    const clean = list.filter((a) => limits.get(a)! <= allowed && !!instead?.shut(a.line) === closed);
    const best = Math.min(...clean.map((a) => a.seconds), have?.seconds ?? Infinity);
    const quick = clean.filter((a) => a.seconds <= best * (round ? SLOW_ROUND : SLOW));
    // Round a closure one exit off and on again is just right.
    return round ? quick : quick.filter((a, i) => [...(have ? [have] : []), ...quick.slice(0, i)].every((b) => differs(a.line, b.line)));
  };
  if (round || inner || good().length < 2) await add(await also("round"), false);
  // Still one: leave it at another place, and see where that leads.
  const only = good();
  const first = only[0] ?? have;
  // The quickest way with a low bridge or a limit on it: shut just those places, and the planner goes round them.
  if (have && !round) {
    let spots: Pt[] = [];
    let next = nearly.sort((a, b) => a.seconds - b.seconds)[0];
    for (let n = 0; n < 4 && next; n++) {
      const more = next.spots.filter((p) => !spots.some((q) => metresToLine(p, [q, q]) < 100));
      if (!more.length || spots.length + more.length > MAX_SHUT) break;
      spots = [...spots, ...more];
      const had = nearly.length;
      await add(await also("mend", spots), false);
      next = nearly[had];
    }
  }
  if (have && !round && passing) await add(await also("wide"), false);
  if (first && good().length < (have && !round ? MOST : 2)) {
    const sets = turnOffs((have ?? first).line);
    const before = good().length;
    for (const two of inPairs(sets)) {
      if (good().length > (have && !round ? before : 1)) break;
      const found = await Promise.all(two.map((avoid) => also("round", avoid)));
      for (const ways of found) await add(ways, false);
    }
    // One more that leaves both the saved way and the one just found. Round a closure there is no room for more boxes.
    const other = good()[before];
    if (have && !round && other) {
      const near = turnOffs(other.line);
      for (const two of [[5, 3], [0, 1]]) {
        if (good().length >= MOST) break;
        const found = await Promise.all(two.map((i) => also("round", [...(sets[i] ?? []), ...(near[i] ?? [])])));
        for (const ways of found) await add(ways, false);
      }
    }
    // The planner may slip past a small box on a side road: shut the whole area, junctions too.
    if (!good().length) for (const block of areas(first.line)) {
      await add(await also("else", [], block), false);
      if (good().length) break;
    }
  }
  if (!list.length && failed) throw failed;
  // No open way: the ones with a closure are shown as well, and the list says so on each.
  if (instead) return { asked, silent, list: [...good(), ...(good().length || round ? [] : good(true))].sort((a, b) => nightMetres(a) - nightMetres(b)).slice(0, MOST), own, blocked, left: [...left], limited: false };
  if (!list.length && across) throw new Error("No way found that trucks may use. The only one goes through the middle of London.");
  const clean = good();
  if (clean.length) return { asked, silent, list: clean.slice(0, MOST), own, blocked, left: [...left], limited: false };
  const least = [...list].sort((a, b) => limits.get(a)! - limits.get(b)!).slice(0, 1);
  return { asked, silent, list: least, own, blocked, left: [...left], limited: least.length > 0 };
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
