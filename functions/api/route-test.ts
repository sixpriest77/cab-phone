/**
 * GET /api/route-test: TomTom's real truck answers for one fixed trip, to check what the app offers. Nothing can be
 * chosen from outside, and the answer is kept for a day, so nobody can use up the free allowance with it.
 */
import { type Box, type Pt, type RouteAnswer, roundLondon, shut, turnOffs } from "../../src/lib/cab/truck-map.ts";
import { answerOf, metresFor, oneRoute } from "./map.ts";

type Kept = { get: (k: string) => Promise<string | null>; put: (k: string, v: string, o: { expirationTtl: number }) => Promise<void> };
/** DPD Docklands to NW10 7XF. */
const TRIP: Pt[] = [[51.518563, -0.005178], [51.535463, -0.275035]];
const HEIGHTS = [{ feet: 16, inches: 0 }];
const KEEP = "route-test-ways-2";

export async function onRequestGet({ env, waitUntil }: { env: { TOMTOM_KEY?: string; TRAILERS?: unknown }; waitUntil?: (p: Promise<unknown>) => void }): Promise<Response> {
  const key = (env.TOMTOM_KEY || "").trim();
  const store = env.TRAILERS as Kept | undefined;
  if (!key || !store) return Response.json({ error: "not-set-up" }, { status: 503 });
  const kept = await store.get(KEEP);
  if (kept) return new Response(kept, { headers: { "Content-Type": "application/json" } });
  const out: { ways: string; list: RouteAnswer[] }[] = [];
  for (const height of HEIGHTS) {
    const ask = async (ways: string, avoid: Box[], block?: Pt) => {
      const found = await oneRoute(TRIP, metresFor(height, 0), false, null, key, avoid.length ? { avoid } : { others: 2 }).catch(() => null);
      const list: RouteAnswer[] = [];
      if (Array.isArray(found)) for (const part of found) list.push(await answerOf([{ part, own: false }], height, key, waitUntil, false));
      out.push(Object.assign({ ways, list }, height, { block, error: found instanceof Response ? await found.text() : found ? "" : "no-answer" }));
      return list;
    };
    await ask("more", []);
    const [round] = await ask("round", roundLondon(TRIP));
    for (const spot of round ? turnOffs(round.line) : []) await ask("else", [...roundLondon(TRIP), shut(spot)], spot);
  }
  const text = JSON.stringify(out);
  if (out[0].list.length) await store.put(KEEP, text, { expirationTtl: 86_400 });
  return new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
