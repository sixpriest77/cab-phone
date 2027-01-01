/**
 * GET /api/route-test: TomTom's real truck answers for one fixed trip, to check what the app offers. Nothing can be
 * chosen from outside, and the answer is kept for a day, so nobody can use up the free allowance with it.
 */
import { type Box, type Pt, roundLondon } from "../../src/lib/cab/truck-map.ts";
import { answerOf, metresFor, oneRoute } from "./map.ts";

type Kept = { get: (k: string) => Promise<string | null>; put: (k: string, v: string, o: { expirationTtl: number }) => Promise<void> };
/** DPD Docklands to NW10 7XF. */
const TRIP: Pt[] = [[51.518563, -0.005178], [51.535463, -0.275035]];
const HEIGHTS = [{ feet: 16, inches: 0 }, { feet: 15, inches: 2 }, { feet: 13, inches: 10 }];
const KEEP = "route-test-ways-1";

export async function onRequestGet({ env, waitUntil }: { env: { TOMTOM_KEY?: string; TRAILERS?: unknown }; waitUntil?: (p: Promise<unknown>) => void }): Promise<Response> {
  const key = (env.TOMTOM_KEY || "").trim();
  const store = env.TRAILERS as Kept | undefined;
  if (!key || !store) return Response.json({ error: "not-set-up" }, { status: 503 });
  const kept = await store.get(KEEP);
  if (kept) return new Response(kept, { headers: { "Content-Type": "application/json" } });
  const out = [];
  for (const height of HEIGHTS)
    for (const ways of ["more", "round"] as const) {
      const avoid: Box[] = ways === "round" ? roundLondon(TRIP) : [];
      const found = await oneRoute(TRIP, metresFor(height, 0), false, null, key, ways === "round" ? { avoid } : { others: 2 }).catch(() => null);
      const list = [];
      if (Array.isArray(found)) for (const part of found) list.push(await answerOf([{ part, own: false }], height, key, waitUntil, false));
      out.push({ ...height, ways, list, error: found instanceof Response ? await found.text() : found ? "" : "no-answer" });
    }
  const text = JSON.stringify(out);
  if (out.every((o) => o.list.length)) await store.put(KEEP, text, { expirationTtl: 86_400 });
  return new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
