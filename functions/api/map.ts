import { sameCode } from "./trailers.ts";
import { TRUCK_MIN, validHeight } from "../../src/lib/cab/shared.ts";
import { limitFrom, roadsIn, tileOf } from "../../src/lib/cab/road-tiles.ts";
import { MAX_POINTS } from "../../src/lib/cab/trace.ts";
import { MAX_SHUT, type Box, type Height, type Limit, MARGIN_IN, type Pt, type RoadPart, type RouteAnswer, type Why, flat, middleOnly, roundLondon, shut, wideRound, shutSmall, whyBad } from "../../src/lib/cab/truck-map.ts";

/**
 * The truck map, from TomTom. The key stays here; phones never see it.
 *   GET  /api/map/tile/{z}/{x}/{y}                    -> vector tile with truck restrictions
 *   GET  /api/map/search?q=                           -> { places }
 *   POST /api/map/route { points, free, feet, inches } -> RouteAnswer, or with ways: "more" | "round" | "else" (and block: a point to stay away from; avoid: closures to go round) -> { ways: RouteAnswer[] }
 * All need the X-Team-Code header, so a stranger cannot use up the free monthly allowance.
 */
type Env = { TEAM_CODE?: string; TOMTOM_KEY?: string };
type Ctx = { request: Request; env: Env; waitUntil?: (p: Promise<unknown>) => void };

const HOST = "https://api.tomtom.com";
/** An ordinary artic: 44 t, 2.55 m wide, 16.5 m long. */
const TRUCK = "vehicleWidth=2.55&vehicleWeight=44000";
/** Tiles list every limit up to this height and the phone picks out its own, so all drivers share the same tiles. */
const TILE_HEIGHT_M = 5.4;
/** The free key allows only a few requests a second. */
const RETRY_MS = 1200;

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function ask(url: string, init?: RequestInit): Promise<Response> {
  for (let n = 0; ; n++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
    if (res.status !== 429 || n === 2) return res;
    await new Promise((r) => setTimeout(r, RETRY_MS * (n + 1)));
  }
}

async function tile(path: string, key: string, waitUntil: Ctx["waitUntil"]) {
  const m = /^(\d{1,2})\/(\d{1,5})\/(\d{1,5})$/.exec(path);
  const [z, x, y] = m ? m.slice(1).map(Number) : [99, 0, 0];
  if (z < 5 || z > 14 || x >= 2 ** z || y >= 2 ** z) return reply({ error: "bad-tile" }, 400);
  const url =
    `${HOST}/map/2/tile/basic/${z}/${x}/${y}.pbf?include=%5Broad_restrictions%5D&travelMode=Truck` +
    `&vehicleHeight=${TILE_HEIGHT_M}&${TRUCK}&commercialVehicle=true`;
  return shared(url, key, waitUntil, "application/x-protobuf");
}

/** One answer for all drivers: kept at Cloudflare as long as TomTom says. */
async function shared(url: string, key: string, waitUntil: Ctx["waitUntil"], type: string) {
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const kept = await cache?.match(url);
  if (kept) return kept;
  const res = await ask(`${url}&key=${encodeURIComponent(key)}`);
  if (!res.ok) return reply({ error: res.status === 429 ? "limit" : "tile" }, res.status === 429 ? 429 : 502);
  const out = new Response(await res.arrayBuffer(), {
    headers: { "Content-Type": type, "Cache-Control": res.headers.get("cache-control") ?? "max-age=3600" },
  });
  if (cache) {
    const put = cache.put(url, out.clone()).catch(() => undefined);
    if (waitUntil) waitUntil(put);
    else await put;
  }
  return out;
}

/** More than this many tiles for the reasons of one route: left unexplained, and red. */
const MAX_WHY_TILES = 8;
async function limitsAlong(part: Pt[], key: string, waitUntil: Ctx["waitUntil"]): Promise<Limit[] | null> {
  const tiles = new Set<string>();
  part.forEach((b, i) => {
    const a = part[Math.max(0, i - 1)];
    for (let n = 0; n <= 10; n++) tiles.add(tileOf([a[0] + (n / 10) * (b[0] - a[0]), a[1] + (n / 10) * (b[1] - a[1])]));
  });
  if (tiles.size > MAX_WHY_TILES) return null;
  const out: Limit[] = [];
  for (const name of tiles) {
    const res = await tile(name, key, waitUntil);
    if (!res.ok) return null;
    for (const road of roadsIn(await res.arrayBuffer(), name, false)) if (road.limit) out.push(road.limit);
  }
  return out;
}

type Found = { poi?: { name?: string }; address?: { freeformAddress?: string; extendedPostalCode?: string }; position?: { lat: number; lon: number } };

async function search(q: string, key: string) {
  const text = q.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 100);
  if (text.length < 3) return reply({ places: [] });
  const res = await ask(`${HOST}/maps/orbis/places/search/${encodeURIComponent(text)}.json?apiVersion=1&countrySet=GB&limit=6&key=${encodeURIComponent(key)}`);
  if (!res.ok) return reply({ error: res.status === 429 ? "limit" : "search" }, res.status === 429 ? 429 : 502);
  const body = (await res.json()) as { results?: Found[] };
  const places = (body.results ?? []).flatMap((r) =>
    r.position ? [{ name: r.poi?.name ?? "", address: r.address?.freeformAddress ?? "", lat: r.position.lat, lon: r.position.lon }] : [],
  );
  return reply({ places });
}

type Instruction = { routeOffsetInMeters?: number; roadNumbers?: string[]; exitNumber?: string };

/** "A406(N)" is the A406; "A1(M)" stays. European numbers say nothing to a British driver. */
export function roadsFrom(list: Instruction[]): RoadPart[] {
  const out: RoadPart[] = [];
  for (const i of list) {
    const road = (i.roadNumbers ?? []).map((n) => /^([AMB]\d+)(\(M\))?/.exec(n.trim())).find(Boolean)?.slice(1).join("") ?? "";
    const last = out[out.length - 1];
    if (i.exitNumber && last?.road) last.exit = i.exitNumber;
    if (last?.road !== road) out.push({ road, from: Math.round(i.routeOffsetInMeters ?? 0) });
  }
  return out;
}

type TomTomRoute = {
  summary?: { lengthInMeters?: number; travelTimeInSeconds?: number };
  legs?: { points?: { latitude: number; longitude: number }[] }[];
  guidance?: { instructions?: Instruction[] };
  sections?: { startPointIndex: number; endPointIndex: number; travelMode?: string }[];
};

function pointsFrom(value: unknown): Pt[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_POINTS) return null;
  const out = value.map((p): Pt => [Number(p?.[0]), Number(p?.[1])]);
  // Great Britain and Northern Ireland, roughly.
  return out.every(([lat, lon]) => lat > 49 && lat < 61 && lon > -9 && lon < 2.5) ? out : null;
}

type Answer = { routes?: TomTomRoute[]; detailedError?: { code?: string } };

/**
 * Noon on a weekday, UK time, at least a day ahead. With a depot inside a night limit TomTom finds no lawful way at night,
 * and then drops every rule: through the City, and through the areas to avoid. London's limit also runs from Saturday
 * 1 pm to Monday 7 am, so a weekend noon is no better. The phone checks the limits on the way itself.
 */
export function nextNoon(now = Date.now()): string {
  let at = now + 36 * 3_600_000;
  while ([0, 6].includes(new Date(at).getUTCDay())) at += 24 * 3_600_000;
  return `${new Date(at).toISOString().slice(0, 10)}T12:00:00`;
}

type More = { others?: number; avoid?: Box[] };

/** One request. `free`: a part the driver drew, where only the height counts. */
export async function oneRoute(points: Pt[], metres: number, free: boolean, heading: number | null, key: string, more: More = {}): Promise<TomTomRoute[] | Response> {
  const url =
    `${HOST}/routing/1/calculateRoute/${points.map((p) => p.map((n) => n.toFixed(5)).join(",")).join(":")}/json?key=${encodeURIComponent(key)}` +
    `&travelMode=truck&vehicleHeight=${metres}${free ? "" : `&${TRUCK}&vehicleLength=16.5&vehicleCommercial=true`}&traffic=false&sectionType=travelMode` +
    (heading === null ? "" : `&vehicleHeading=${heading}`) +
    (free ? "" : `&departAt=${nextNoon()}`) +
    (more.others ? `&maxAlternatives=${more.others}` : "");
  const corner = (latitude: number, longitude: number) => ({ latitude, longitude });
  const init = more.avoid?.length
    ? {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avoidAreas: { rectangles: more.avoid.map(([s, w, n, e]) => ({ southWestCorner: corner(s, w), northEastCorner: corner(n, e) })) } }),
      }
    : undefined;
  // The instructions only name the roads. A route without names is better than none.
  let res = await ask(`${url}&instructionsType=text&language=en-GB`, init);
  let answer = (await res.json().catch(() => ({}))) as Answer;
  if (res.status === 400 && answer.detailedError?.code !== "NO_ROUTE_FOUND") {
    res = await ask(url, init);
    answer = (await res.json().catch(() => ({}))) as Answer;
  }
  if (answer.routes?.[0]) return answer.routes;
  return res.status === 429 ? reply({ error: "limit" }, 429) : reply({ error: answer.detailedError?.code === "NO_ROUTE_FOUND" ? "no-route" : "route" }, 502);
}

/** Which way the line runs at its end, in degrees from north. */
function headingAt(line: Pt[]): number | null {
  const end = line[line.length - 1];
  for (let i = line.length - 2; i >= 0; i--) {
    const [x, y] = flat(line[i])(end);
    if (Math.hypot(x, y) > 5) return (Math.round((Math.atan2(x, y) * 180) / Math.PI) + 360) % 360;
  }
  return null;
}

/** TomTom lets a trailer through under a sign of just its own height, so it is asked for an inch more. */
export const metresFor = (h: Height, raise: number) => Math.floor((h.feet * 12 + h.inches + MARGIN_IN + 1 + raise) * 2.54) / 100;

async function route(request: Request, key: string, waitUntil: Ctx["waitUntil"]) {
  const body = (await request.json().catch(() => null)) as { points?: unknown; free?: unknown; feet?: unknown; inches?: unknown; raise?: unknown; ways?: unknown; block?: unknown; avoid?: unknown } | null;
  const points = pointsFrom(body?.points);
  const height = validHeight(body?.feet, body?.inches, TRUCK_MIN);
  const drawn = body?.free ?? [];
  if (!points || !height || !Array.isArray(drawn) || !drawn.every((n) => Number.isInteger(n) && n >= 0 && n < points.length - 1)) return reply({ error: "bad-request" }, 400);
  // `raise`: the phone still found a sign that is too low on the way.
  const metres = metresFor(height, body?.raise === 2 ? 2 : 0);
  const isFree = new Set(drawn as number[]);

  // Ways to choose from: TomTom's best and two others, or one that stays out of London, and away from a place on a way found before.
  if (body?.ways === "more" || body?.ways === "round" || body?.ways === "else" || body?.ways === "mend" || body?.ways === "wide") {
    if (points.length !== 2) return reply({ error: "bad-request" }, 400);
    const block = body.ways === "else" ? pointsFrom([body.block, body.block]) : null;
    if (body.ways === "else" && !block) return reply({ error: "bad-request" }, 400);
    const closed = Array.isArray(body.avoid) && body.avoid.length ? pointsFrom([body.avoid[0], ...body.avoid.slice(0, MAX_SHUT)]) : [];
    if (!closed) return reply({ error: "bad-request" }, 400);
    const avoid = body.ways === "more" ? [] : [...(body.ways === "mend" ? middleOnly : body.ways === "wide" ? wideRound : roundLondon)(points), ...(block ? [shut(block[0])] : []), ...closed.slice(1).map(shutSmall)];
    if ((body.ways === "round" || body.ways === "wide") && !avoid.length) return reply({ ways: [] });
    const found = await oneRoute(points, metres, false, null, key, avoid.length ? { avoid } : { others: 2 });
    if (found instanceof Response) return found;
    const ways = [];
    for (const one of found) ways.push(await answerOf([{ part: one, own: false }], height, key, waitUntil));
    return reply({ ways });
  }

  // Legs with the same rules go in one request.
  const parts: Part[] = [];
  for (let a = 0; a < points.length - 1; ) {
    let b = a + 1;
    while (b < points.length - 1 && isFree.has(b) === isFree.has(a)) b++;
    const own = isFree.has(a);
    const before = parts.at(-1)?.part.legs?.flatMap((l) => l.points ?? []).map((p): Pt => [p.latitude, p.longitude]);
    const found = await oneRoute(points.slice(a, b + 1), metres, own, before ? headingAt(before) : null, key);
    if (found instanceof Response) return found;
    parts.push({ part: found[0], own });
    a = b;
  }
  return reply(await answerOf(parts, height, key, waitUntil));
}

type Part = { part: TomTomRoute; own: boolean };

/** TomTom's answer, in one or more parts, as the phone wants it. */
export async function answerOf(parts: Part[], height: Height, key: string, waitUntil: Ctx["waitUntil"], reasons = true): Promise<RouteAnswer> {
  const line: Pt[] = [];
  const cuts: number[] = [];
  const bad: [number, number][] = [];
  const why: Why[] = [];
  const free: [number, number][] = [];
  const instructions: Instruction[] = [];
  let length = 0;
  let seconds = 0;
  for (const { part, own } of parts) {
    const from = line.length;
    for (const leg of part.legs ?? []) {
      cuts.push(line.length);
      for (const p of leg.points ?? []) line.push([p.latitude, p.longitude]);
    }
    if (own) free.push([from, line.length - 1]);
    // Parts TomTom could not plan for a truck.
    for (const s of part.sections ?? []) {
      if (s.travelMode === "truck") continue;
      bad.push([from + s.startPointIndex, from + s.endPointIndex]);
      const piece = line.slice(from + s.startPointIndex, from + s.endPointIndex + 1);
      const limits = reasons ? await limitsAlong(piece, key, waitUntil).catch(() => null) : null;
      why.push(limits ? whyBad(piece, limits, height.feet * 12 + height.inches) : { text: "", night: false });
    }
    for (const i of part.guidance?.instructions ?? []) instructions.push({ ...i, routeOffsetInMeters: (i.routeOffsetInMeters ?? 0) + length });
    length += part.summary?.lengthInMeters ?? 0;
    seconds += part.summary?.travelTimeInSeconds ?? 0;
  }
  return { line, cuts: cuts.slice(1), bad, why, ...(free.length ? { free } : {}), roads: roadsFrom(instructions), metres: length, seconds, feet: height.feet, inches: height.inches };
}

export const onRequest = async ({ request, env, waitUntil }: Ctx) => {
  const team = (env.TEAM_CODE || "").trim();
  const key = (env.TOMTOM_KEY || "").trim();
  if (!team || !key) return reply({ error: "not-set-up" }, 503);
  if (!sameCode((request.headers.get("x-team-code") || "").trim().toUpperCase(), team.toUpperCase())) return reply({ error: "bad-code" }, 401);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/map\//, "");
  try {
    if (request.method === "GET" && path.startsWith("tile/")) return await tile(path.slice(5), key, waitUntil);
    if (request.method === "GET" && path === "search") return await search(url.searchParams.get("q") ?? "", key);
    if (request.method === "POST" && path === "route") return await route(request, key, waitUntil);
  } catch {
    // TomTom did not answer in time. Its address holds the key, so the error itself is not passed on.
    return reply({ error: "no-answer" }, 504);
  }
  return reply({ error: "not-found" }, 404);
};
