/**
 * GET /api/route-test: does TomTom's truck routing keep a tall trailer away from known low bridges?
 * Trial only, to be removed afterwards. It takes no input and runs a fixed list of routes, and the answer is kept
 * for a while, so nobody can use up the free allowance with it. The key never appears in the answer.
 */
type KV = { get: (k: string, t: "json") => Promise<unknown>; put: (k: string, v: string) => Promise<void> };
type Env = { TOMTOM_KEY?: string; TRAILERS?: KV };
type Point = [lat: number, lon: number];

const STORE = "route-test";
const KEEP_MS = 10 * 60_000;

/** The road goes under the bridge between the two ends. */
export const CASES: { name: string; from: Point; to: Point; bridge: Point }[] = [
  { name: "A5 Hinckley 15'0\"", from: [52.537, -1.4203], to: [52.525, -1.3874], bridge: [52.531, -1.403] },
  { name: "A406 Staples Corner, east", from: [51.5686, -0.2412], to: [51.5851, -0.2103], bridge: [51.5765, -0.2189] },
  { name: "A406 Staples Corner, west", from: [51.5851, -0.2103], to: [51.5686, -0.2412], bridge: [51.5765, -0.2189] },
  { name: "A406 Telford Road, east", from: [51.608, -0.1463], to: [51.6134, -0.1229], bridge: [51.6125, -0.1337] },
  { name: "A406 Telford Road, west", from: [51.6134, -0.1229], to: [51.608, -0.1463], bridge: [51.6125, -0.1337] },
];
/** 13'10" fits under all of them, 16'0" under none. */
export const HEIGHTS_M = [4.22, 4.88];

/** Metres from a point to the nearest part of a line. */
export function distanceTo(point: Point, line: Point[]): number {
  const k = Math.cos((point[0] * Math.PI) / 180);
  const at = (p: Point) => [(p[1] - point[1]) * 111_320 * k, (p[0] - point[0]) * 111_320];
  let best = Infinity;
  for (let i = 0; i < line.length; i++) {
    const [ax, ay] = at(line[i]);
    const [bx, by] = at(line[i + 1] ?? line[i]);
    const len = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len ? Math.min(1, Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * (bx - ax), ay + t * (by - ay)));
  }
  return Math.round(best);
}

type Answer = {
  routes?: {
    summary?: { lengthInMeters?: number; travelTimeInSeconds?: number };
    legs?: { points?: { latitude: number; longitude: number }[] }[];
    sections?: { sectionType?: string; travelMode?: string }[];
  }[];
  detailedError?: { code?: string; message?: string };
};

async function run(c: (typeof CASES)[number], height: number, key: string) {
  const url =
    `https://api.tomtom.com/routing/1/calculateRoute/${c.from.join(",")}:${c.to.join(",")}/json?key=${encodeURIComponent(key)}` +
    `&travelMode=truck&vehicleHeight=${height}&vehicleWidth=2.55&vehicleLength=16.5&vehicleWeight=44000&vehicleCommercial=true` +
    `&traffic=false&sectionType=travelMode`;
  const base = { name: c.name, height };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    const body = (await res.json().catch(() => ({}))) as Answer;
    const route = body.routes?.[0];
    if (!route) return { ...base, status: res.status, error: body.detailedError?.code ?? "no-route", message: body.detailedError?.message };
    const line = (route.legs ?? []).flatMap((leg) => (leg.points ?? []).map((p): Point => [p.latitude, p.longitude]));
    return {
      ...base,
      status: res.status,
      metres: route.summary?.lengthInMeters,
      seconds: route.summary?.travelTimeInSeconds,
      metresFromBridge: distanceTo(c.bridge, line),
      modes: [...new Set((route.sections ?? []).map((s) => s.travelMode))],
      line,
    };
  } catch (error) {
    return { ...base, status: 0, error: (error as Error).name };
  }
}

export const onRequestGet = async ({ env }: { env: Env }) => {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const key = (env.TOMTOM_KEY || "").trim();
  if (!key) return reply({ error: "no-key" }, 503);
  if (!env.TRAILERS) return reply({ error: "no-storage" }, 503);
  const kept = (await env.TRAILERS.get(STORE, "json")) as { at: number } | null;
  if (kept && Date.now() - kept.at < KEEP_MS) return reply(kept);
  const results = [];
  // One after the other: the free key allows only a few requests a second.
  for (const c of CASES) for (const h of HEIGHTS_M) results.push(await run(c, h, key));
  const out = { at: Date.now(), results };
  await env.TRAILERS.put(STORE, JSON.stringify(out));
  return reply(out);
};
