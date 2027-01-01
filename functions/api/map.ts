import { sameCode } from "./trailers.ts";
import { validHeight } from "../../src/lib/cab/shared.ts";
import { MAX_AVOID, type Limit, type Pt, type RouteAnswer, feetText, whyBad } from "../../src/lib/cab/truck-map.ts";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

/**
 * The truck map, from TomTom. The key stays here; phones never see it.
 *   GET  /api/map/tile/{z}/{x}/{y}                    -> vector tile with truck restrictions
 *   GET  /api/map/search?q=                           -> { places }
 *   POST /api/map/route { points, feet, inches, avoid } -> RouteAnswer
 *   GET  /api/map/closures/{lat},{lon}                -> TomTom incidents in that one degree box, now and planned
 *   GET  /api/map/live/{z}/{x}/{y}                    -> vector tile with the incidents of now
 * All need the X-Team-Code header, so a stranger cannot use up the free monthly allowance.
 */
type Env = { TEAM_CODE?: string; TOMTOM_KEY?: string };
type Ctx = { request: Request; env: Env; waitUntil?: (p: Promise<unknown>) => void };

const HOST = "https://api.tomtom.com";
/** An ordinary artic: 44 t, 2.55 m wide, 16.5 m long. */
const TRUCK = "vehicleWidth=2.55&vehicleWeight=44000";
/** Tiles list every limit up to this height and the phone picks out its own, so all drivers share the same tiles. */
const TILE_HEIGHT_M = 5.4;
const MAX_POINTS = 12;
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

/** One answer for all drivers: kept at Cloudflare for `seconds`, or as long as TomTom says. */
async function shared(url: string, key: string, waitUntil: Ctx["waitUntil"], type: string, seconds?: number) {
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const kept = await cache?.match(url);
  if (kept) return kept;
  const res = await ask(`${url}&key=${encodeURIComponent(key)}`);
  if (!res.ok) return reply({ error: res.status === 429 ? "limit" : "tile" }, res.status === 429 ? 429 : 502);
  const out = new Response(await res.arrayBuffer(), {
    headers: { "Content-Type": type, "Cache-Control": seconds ? `max-age=${seconds}` : (res.headers.get("cache-control") ?? "max-age=3600") },
  });
  if (cache) {
    const put = cache.put(url, out.clone()).catch(() => undefined);
    if (waitUntil) waitUntil(put);
    else await put;
  }
  return out;
}

const FIELDS = "{incidents{geometry{type,coordinates},properties{iconCategory,startTime,endTime,roadNumbers}}}";

/** TomTom allows only 2,500 of these a month, so the boxes are fixed and every answer is kept most of an hour. */
function closures(path: string, key: string, waitUntil: Ctx["waitUntil"]) {
  const m = /^(\d{2}),(-?\d)$/.exec(path);
  const [lat, lon] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (lat < 49 || lat > 60 || lon < -9 || lon > 2) return reply({ error: "bad-box" }, 400);
  const url =
    `${HOST}/traffic/services/5/incidentDetails?bbox=${lon},${lat},${lon + 1},${lat + 1}&fields=${encodeURIComponent(FIELDS)}` +
    `&language=en-GB&timeValidityFilter=present,future&categoryFilter=1,7,8,9,14`;
  return shared(url, key, waitUntil, "application/json", 55 * 60);
}

function live(path: string, key: string, waitUntil: Ctx["waitUntil"]) {
  const m = /^11\/(\d{1,4})\/(\d{1,4})$/.exec(path);
  if (!m || Number(m[1]) > 2047 || Number(m[2]) > 2047) return reply({ error: "bad-tile" }, 400);
  return shared(`${HOST}/traffic/map/4/tile/incidents/${path}.pbf?t=-1&tags=%5Bicon_category,delay%5D`, key, waitUntil, "application/x-protobuf", 14 * 60);
}

/** More than this many tiles for the reasons of one route: left unexplained, and red. */
const MAX_WHY_TILES = 8;
const Z = 14;

function tileOf([lat, lon]: Pt): string {
  const n = 2 ** Z;
  return `${Z}/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)}`;
}

/** London Lorry Control: over 18 t at night. Roughly the Greater London boundary. */
const inLondon = ([lat, lon]: Pt) => lat > 51.28 && lat < 51.7 && lon > -0.52 && lon < 0.34;

export function limitFrom(p: Record<string, unknown>, line: Pt[]): Limit | null {
  if (p.max_height !== undefined && String(p.max_height_unit) === "9") return { text: `${feetText(Number(p.max_height))} bridge`, low: Number(p.max_height), line };
  if (p.no_entry_icon) return { text: "no trucks sign", line };
  const when = p.max_weight_period;
  if (p.max_weight) return { text: `${p.max_weight} t${when ? `, ${when}` : ""}`, night: String(p.max_weight) === "18" && !!when && line.every(inLondon), line };
  if (p.max_width || p.max_length) return { text: p.max_width ? "width limit" : "length limit", line };
  return null;
}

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
    const roads = new VectorTile(new PbfReader(new Uint8Array(await res.arrayBuffer()))).layers.roads;
    const [z, x, y] = name.split("/").map(Number);
    for (let i = 0; i < (roads?.length ?? 0); i++) {
      const f = roads.feature(i);
      // Drawing the shape is the slow part, and most roads have no limit.
      if (!limitFrom(f.properties, [])) continue;
      const g = f.toGeoJSON(x, y, z).geometry;
      const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
      for (const l of lines) {
        const limit = limitFrom(f.properties, l.map(([lon, lat]): Pt => [lat, lon]));
        if (limit) out.push(limit);
      }
    }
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

type TomTomRoute = {
  summary?: { lengthInMeters?: number; travelTimeInSeconds?: number };
  legs?: { points?: { latitude: number; longitude: number }[] }[];
  sections?: { startPointIndex: number; endPointIndex: number; travelMode?: string }[];
};

function inBritain(value: unknown, least: number, most: number): Pt[] | null {
  if (!Array.isArray(value) || value.length < least || value.length > most) return null;
  const out = value.map((p): Pt => [Number(p?.[0]), Number(p?.[1])]);
  // Great Britain and Northern Ireland, roughly.
  return out.every(([lat, lon]) => lat > 49 && lat < 61 && lon > -9 && lon < 2.5) ? out : null;
}

/** About 80 m across: enough to shut the road there, small enough to leave its neighbours open. */
const square = ([lat, lon]: Pt) => ({
  southWestCorner: { latitude: lat - 0.00036, longitude: lon - 0.00058 },
  northEastCorner: { latitude: lat + 0.00036, longitude: lon + 0.00058 },
});

async function route(request: Request, key: string, waitUntil: Ctx["waitUntil"]) {
  const body = (await request.json().catch(() => null)) as { points?: unknown; feet?: unknown; inches?: unknown; avoid?: unknown } | null;
  const points = inBritain(body?.points, 2, MAX_POINTS);
  const height = validHeight(body?.feet, body?.inches);
  const avoid = body?.avoid === undefined ? [] : inBritain(body.avoid, 0, MAX_AVOID);
  if (!points || !height || !avoid) return reply({ error: "bad-request" }, 400);
  // Rounded up, never down.
  const metres = Math.ceil((height.feet * 12 + height.inches) * 2.54) / 100;
  const res = await ask(
    `${HOST}/routing/1/calculateRoute/${points.map((p) => p.map((n) => n.toFixed(5)).join(",")).join(":")}/json?key=${encodeURIComponent(key)}` +
      `&travelMode=truck&vehicleHeight=${metres}&${TRUCK}&vehicleLength=16.5&vehicleCommercial=true&traffic=false&sectionType=travelMode`,
    avoid.length ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avoidAreas: { rectangles: avoid.map(square) } }) } : undefined,
  );
  const answer = (await res.json().catch(() => ({}))) as { routes?: TomTomRoute[]; detailedError?: { code?: string } };
  const best = answer.routes?.[0];
  if (!best) {
    const code = answer.detailedError?.code ?? "";
    return res.status === 429 ? reply({ error: "limit" }, 429) : reply({ error: code === "NO_ROUTE_FOUND" ? "no-route" : "route" }, 502);
  }
  const line: Pt[] = [];
  const cuts: number[] = [];
  for (const leg of best.legs ?? []) {
    cuts.push(line.length);
    for (const p of leg.points ?? []) line.push([p.latitude, p.longitude]);
  }
  // Parts TomTom could not plan for a truck.
  const bad = (best.sections ?? []).filter((s) => s.travelMode !== "truck").map((s): [number, number] => [s.startPointIndex, s.endPointIndex]);
  const why = [];
  for (const [a, b] of bad) {
    const part = line.slice(a, b + 1);
    const limits = await limitsAlong(part, key, waitUntil).catch(() => null);
    why.push(limits ? whyBad(part, limits, height.feet * 12 + height.inches) : { text: "", night: false });
  }
  const out: RouteAnswer = {
    line,
    cuts: cuts.slice(1),
    bad,
    why,
    metres: best.summary?.lengthInMeters ?? 0,
    seconds: best.summary?.travelTimeInSeconds ?? 0,
    feet: height.feet,
    inches: height.inches,
  };
  return reply(out);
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
    if (request.method === "GET" && path.startsWith("closures/")) return await closures(decodeURIComponent(path.slice(9)), key, waitUntil);
    if (request.method === "GET" && path.startsWith("live/")) return await live(path.slice(5), key, waitUntil);
    if (request.method === "GET" && path === "search") return await search(url.searchParams.get("q") ?? "", key);
    if (request.method === "POST" && path === "route") return await route(request, key, waitUntil);
  } catch {
    // TomTom did not answer in time. Its address holds the key, so the error itself is not passed on.
    return reply({ error: "no-answer" }, 504);
  }
  return reply({ error: "not-found" }, 404);
};
