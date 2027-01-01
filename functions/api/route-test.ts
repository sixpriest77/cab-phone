/**
 * GET /api/route-test: TomTom's real truck answers for one fixed trip at 16'0", to check what the app offers.
 * Only the few fixed choices below can be asked for, and each answer is kept for a day, so nobody can use up the free
 * allowance with it. ?at=2|12 (hour), &rules=all|plain|height, &ends=depot|road, &way=more|round|1|2|3
 */
import { type Box, type Pt, type RouteAnswer, roundLondon, shut } from "../../src/lib/cab/truck-map.ts";
import { answerOf, metresFor, oneRoute } from "./map.ts";

type Kept = { get: (k: string) => Promise<string | null>; put: (k: string, v: string, o: { expirationTtl: number }) => Promise<void> };
/** DPD Docklands to NW10 7XF. */
const DEPOT: Pt[] = [[51.518563, -0.005178], [51.535463, -0.275035]];
/** The same trip between two places on main roads next to them: the A12 north of Devas Street, the A406 before Abbey Road. */
const ROAD: Pt[] = [[51.534516, -0.023799], [51.555488, -0.252589]];
/** Places to shut on the way over the M11: on the M25, the M11, and the M25 further west. */
const SPOTS: Pt[] = [[51.688, -0.02], [51.6596, 0.0975], [51.69, -0.17]];
const HEIGHT = { feet: 16, inches: 0 };
const WAYS = ["more", "round", "1", "2", "3"];

export async function onRequestGet({ request, env, waitUntil }: { request: Request; env: { TOMTOM_KEY?: string; TRAILERS?: unknown }; waitUntil?: (p: Promise<unknown>) => void }): Promise<Response> {
  const key = (env.TOMTOM_KEY || "").trim();
  const store = env.TRAILERS as Kept | undefined;
  if (!key || !store) return Response.json({ error: "not-set-up" }, { status: 503 });
  const q = new URL(request.url).searchParams;
  const at = q.get("at") === "2" ? 2 : 12;
  const rules = ["plain", "height"].find((r) => r === q.get("rules")) ?? "all";
  const ends = q.get("ends") === "road" ? "road" : "depot";
  const way = WAYS.find((w) => w === q.get("way")) ?? "more";
  const name = `route-test-3-${at}-${rules}-${ends}-${way}`;
  const kept = await store.get(name);
  if (kept) return new Response(kept, { headers: { "Content-Type": "application/json" } });
  const trip = ends === "road" ? ROAD : DEPOT;
  // London as it is kept clear for the depots, whichever ends are used.
  const avoid: Box[] = way === "more" ? [] : [...roundLondon(DEPOT), ...(way === "round" ? [] : [shut(SPOTS[Number(way) - 1])])];
  const found = await oneRoute(trip, metresFor(HEIGHT, 0), rules === "height", null, key, { ...(avoid.length ? { avoid } : { others: 2 }), at, plain: rules === "plain" }).catch(() => null);
  const list: RouteAnswer[] = [];
  if (Array.isArray(found)) for (const part of found) list.push(await answerOf([{ part, own: false }], HEIGHT, key, waitUntil, false));
  const text = JSON.stringify({ ...HEIGHT, at, rules, ends, ways: way, list, error: found instanceof Response ? await found.text() : found ? "" : "no-answer" });
  // A failed answer is kept for a minute only, the least the store allows.
  await store.put(name, text, { expirationTtl: list.length ? 86_400 : 60 });
  return new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
