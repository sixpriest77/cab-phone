import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { TripWindow } from "./route.ts";
import { type Pt, type RouteAnswer, flat, metresToSegment, points } from "./truck-map.ts";

/** What is in the way on a drawn route, from TomTom: planned and present closures, and fresh accidents and queues. */

export type Kind = "CLOSED" | "ACCIDENT" | "LANES" | "WORKS" | "BREAKDOWN" | "QUEUE";
export type Incident = { kind: Kind; road: string; line: Pt[]; startMs?: number; endMs?: number; delayMin?: number; live: boolean };
/** An incident on the route, with the stretch of the route it covers, in metres from the start. */
export type Hit = Incident & { from: number; to: number };

/** Reasons to drive another way. The others are only shown. */
export const isSerious = (h: { kind: Kind }) => h.kind === "CLOSED" || h.kind === "ACCIDENT";

const KINDS: Record<number, Kind> = { 1: "ACCIDENT", 6: "QUEUE", 7: "LANES", 8: "CLOSED", 9: "WORKS", 14: "BREAKDOWN" };
/** A queue shorter than this is everyday traffic. */
const QUEUE_MIN = 10;
/** How far a point of an incident may lie from the drawn line. The line itself is thinned to 5 m. */
const ON_ROUTE_M = 10;
/** An incident with no end, or one just reported, says nothing about a trip that starts later than this. */
export const SOON_MS = 2 * 3_600_000;
const LIVE_Z = 11;

const time = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined);
const swap = (l: number[][]): Pt[] => l.map(([lon, lat]) => [lat, lon]);

type Detail = {
  geometry?: { type?: string; coordinates?: number[][] };
  properties?: { iconCategory?: number; startTime?: string | null; endTime?: string | null; roadNumbers?: string[] | null };
};

export function fromDetails(body: unknown): Incident[] {
  const list = (body as { incidents?: Detail[] } | null)?.incidents;
  if (!Array.isArray(list)) throw new Error("not a list");
  return list.flatMap((i) => {
    const kind = KINDS[i.properties?.iconCategory ?? -1];
    const line = i.geometry?.type === "LineString" ? i.geometry.coordinates : null;
    if (!kind || !line || line.length < 2) return [];
    return [{ kind, road: i.properties?.roadNumbers?.[0] ?? "", line: swap(line), startMs: time(i.properties?.startTime), endMs: time(i.properties?.endTime), live: false }];
  });
}

export function fromTile(data: ArrayBuffer, name: string): Incident[] {
  const layer = new VectorTile(new PbfReader(new Uint8Array(data))).layers["Traffic incident flow"];
  const [z, x, y] = name.split("/").map(Number);
  const out: Incident[] = [];
  for (let n = 0; n < (layer?.length ?? 0); n++) {
    const f = layer.feature(n);
    const kind = KINDS[Number(f.properties.icon_category_0)];
    const delayMin = Math.round(Number(f.properties.delay ?? 0) / 60);
    // Works and lane closures come with their hours from the other list.
    if (!kind || kind === "WORKS" || kind === "LANES" || (kind === "QUEUE" && delayMin < QUEUE_MIN)) continue;
    const g = f.toGeoJSON(x, y, z).geometry;
    const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const l of lines) if (l.length > 1) out.push({ kind, road: "", line: swap(l), delayMin, live: true });
  }
  return out;
}

const alongLine = (line: Pt[], step: number) => [line[0], ...points(line, step), line[line.length - 1]];

/** One degree boxes: the same for every driver, so that one answer serves all. */
export const boxesFor = (line: Pt[]) => [...new Set(alongLine(line, 500).map(([lat, lon]) => `${Math.floor(lat)},${Math.floor(lon)}`))];

export function tilesFor(line: Pt[]): string[] {
  const n = 2 ** LIVE_Z;
  return [
    ...new Set(
      alongLine(line, 300).map(([lat, lon]) => {
        const r = (lat * Math.PI) / 180;
        return `${LIVE_Z}/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n)}`;
      }),
    ),
  ];
}

const CELL = 0.01;
const cell = (lat: number, lon: number) => `${Math.floor(lat / CELL)},${Math.floor(lon / CELL)}`;

/** The incidents that lie along the route in the direction it is driven. One that only crosses, or is on the other side, is not. */
export function onRoute(line: Pt[], incidents: Incident[]): Hit[] {
  const cells = new Map<string, number[]>();
  const start: number[] = [0];
  for (let i = 0; i + 1 < line.length; i++) {
    start.push(start[i] + Math.hypot(...flat(line[i])(line[i + 1])));
    for (const [lat, lon] of alongLine([line[i], line[i + 1]], 300))
      for (const a of [-CELL, 0, CELL])
        for (const b of [-CELL, 0, CELL]) {
          const key = cell(lat + a, lon + b);
          const list = cells.get(key) ?? cells.set(key, []).get(key)!;
          if (list[list.length - 1] !== i) list.push(i);
        }
  }
  const out: Hit[] = [];
  for (const inc of incidents) {
    if (!inc.line.some(([lat, lon]) => cells.has(cell(lat, lon)))) continue;
    const at = alongLine(inc.line, 20);
    const found: number[] = [];
    for (const p of at) {
      let best = ON_ROUTE_M;
      let where = -1;
      for (const i of cells.get(cell(p[0], p[1])) ?? []) {
        const d = metresToSegment(p, line[i], line[i + 1]);
        if (d >= best) continue;
        best = d;
        const to = flat(line[i]);
        const [bx, by] = to(line[i + 1]);
        const [px, py] = to(p);
        const len = bx * bx + by * by;
        where = start[i] + (len ? Math.min(1, Math.max(0, (px * bx + py * by) / len)) * Math.sqrt(len) : 0);
      }
      if (where >= 0) found.push(where);
    }
    if (found.length < 2) continue;
    let ahead = 0;
    for (let i = 1; i < found.length; i++) ahead += Math.sign(found[i] - found[i - 1]);
    const from = Math.min(...found);
    const to = Math.max(...found);
    // Most of it is on the route, or a good length of a long one is: a slip road beside the route is neither.
    if (ahead > 0 && (found.length >= at.length / 2 || found.length * 20 >= 200)) out.push({ ...inc, from, to });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** What counts for the trip. The same thing reported twice is listed once, the one with its hours first. */
export function forTrip(hits: Hit[], w: TripWindow, nowMs: number): Hit[] {
  const soon = w.startMs - nowMs < SOON_MS;
  const due = hits.filter((h) => {
    if (h.live) return soon;
    if (h.startMs !== undefined && h.startMs > w.endMs) return false;
    if (h.endMs !== undefined) return h.endMs > w.startMs;
    return soon || h.kind === "CLOSED" || h.kind === "WORKS" || h.kind === "LANES";
  });
  const out: Hit[] = [];
  for (const h of due.sort((a, b) => Number(a.live) - Number(b.live)))
    if (!out.some((o) => o.kind === h.kind && o.from <= h.to + 50 && o.to >= h.from - 50 && (h.live || (o.startMs === h.startMs && o.endMs === h.endMs)))) out.push(h);
  return out.sort((a, b) => a.from - b.from);
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

export function hoursText(h: Incident, nowMs: number): string {
  if (h.kind === "QUEUE" && h.delayMin) return `+${h.delayMin} min`;
  if (h.startMs !== undefined && h.endMs !== undefined && h.endMs - h.startMs < 86_400_000) return `${clock(h.startMs)} - ${clock(h.endMs)}`;
  if (h.endMs !== undefined) return `until ${day(h.endMs)}`;
  return h.startMs !== undefined && h.startMs > nowMs ? `from ${day(h.startMs)}` : "now";
}

export const windowText = (w: TripWindow) => (w.planned ? `${day(w.startMs)}, ${clock(w.startMs)} - ${clock(w.endMs)}` : "the next 4 hours");

/** Places the new route must keep off: both ends of each closure and along it, no more than `room` in all. */
export function avoidPoints(drawn: Pick<RouteAnswer, "line">, closed: Hit[], room: number): Pt[] {
  const each = Math.max(1, Math.floor(room / Math.max(1, closed.length)));
  return closed.slice(0, room).flatMap((h) => {
    const len = h.to - h.from;
    // Clear of the junction at either end, which stays open.
    const edge = Math.min(80, len / 4);
    const n = len < 200 ? 1 : Math.min(each, 1 + Math.ceil(len / 500));
    return Array.from({ length: n }, (_, i) => pointAt(drawn.line, n === 1 ? h.from + len / 2 : h.from + edge + (i / (n - 1)) * (len - 2 * edge)));
  });
}

function pointAt(line: Pt[], metres: number): Pt {
  let left = metres;
  for (let i = 0; i + 1 < line.length; i++) {
    const len = Math.hypot(...flat(line[i])(line[i + 1]));
    if (len >= left && len > 0) return [line[i][0] + (left / len) * (line[i + 1][0] - line[i][0]), line[i][1] + (left / len) * (line[i + 1][1] - line[i][1])];
    left -= len;
  }
  return line[line.length - 1];
}
