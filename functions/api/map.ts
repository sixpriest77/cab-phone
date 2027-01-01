import { sameCode } from "./trailers.ts";
import { validHeight } from "../../src/lib/cab/shared.ts";
import { type Limit, type Pt, type RoadPart, type RouteAnswer, feetText, whyBad } from "../../src/lib/cab/truck-map.ts";
import { inLondon } from "../../src/lib/cab/closures.ts";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

/**
 * The truck map, from TomTom. The key stays here; phones never see it.
 *   GET  /api/map/tile/{z}/{x}/{y}                    -> vector tile with truck restrictions
 *   GET  /api/map/search?q=                           -> { places }
 *   POST /api/map/route { points, feet, inches }      -> RouteAnswer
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

async function ask(url: string): Promise<Response> {
  for (let n = 0; ; n++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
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
const Z = 14;

function tileOf([lat, lon]: Pt): string {
  const n = 2 ** Z;
  return `${Z}/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)}`;
}

export function limitFrom(p: Record<string, unknown>, line: Pt[]): Limit | null {
  if (p.max_height !== undefined && String(p.max_height_unit) === "9") return { text: `${feetText(Number(p.max_height))} bridge`, low: Number(p.max_height), line };
  if (p.no_entry_icon) return { text: "no trucks sign", line };
  const when = p.max_weight_period;
  // London Lorry Control: over 18 t at night.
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

async function route(request: Request, key: string, waitUntil: Ctx["waitUntil"]) {
  const body = (await request.json().catch(() => null)) as { points?: unknown; feet?: unknown; inches?: unknown } | null;
  const points = pointsFrom(body?.points);
  const height = validHeight(body?.feet, body?.inches);
  if (!points || !height) return reply({ error: "bad-request" }, 400);
  // Rounded up, never down.
  const metres = Math.ceil((height.feet * 12 + height.inches) * 2.54) / 100;
  const url =
    `${HOST}/routing/1/calculateRoute/${points.map((p) => p.map((n) => n.toFixed(5)).join(",")).join(":")}/json?key=${encodeURIComponent(key)}` +
      `&travelMode=truck&vehicleHeight=${metres}&${TRUCK}&vehicleLength=16.5&vehicleCommercial=true&traffic=false&sectionType=travelMode`;
  type Answer = { routes?: TomTomRoute[]; detailedError?: { code?: string } };
  // The instructions only name the roads. A route without names is better than none.
  let res = await ask(`${url}&instructionsType=text&language=en-GB`);
  let answer = (await res.json().catch(() => ({}))) as Answer;
  if (res.status === 400 && answer.detailedError?.code !== "NO_ROUTE_FOUND") {
    res = await ask(url);
    answer = (await res.json().catch(() => ({}))) as Answer;
  }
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
    roads: roadsFrom(best.guidance?.instructions ?? []),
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
    if (request.method === "GET" && path === "search") return await search(url.searchParams.get("q") ?? "", key);
    if (request.method === "POST" && path === "route") return await route(request, key, waitUntil);
  } catch {
    // TomTom did not answer in time. Its address holds the key, so the error itself is not passed on.
    return reply({ error: "no-answer" }, 504);
  }
  return reply({ error: "not-found" }, 404);
};
