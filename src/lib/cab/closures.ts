import { locale } from "../../i18n/lang.ts";
import { condensePlace } from "./national.ts";
import { type Pt, flat, metresToSegment, points } from "./truck-map.ts";

/** What is in the way on a saved route, by position: National Highways (motorways and main A roads) and TfL (London). */

/** From leaving until well after the last mile. */
export type TripWindow = { startMs: number; endMs: number };
/** Breaks, queues and a later start. */
const SLACK_MS = 2 * 3_600_000;

/** `leaveMs` null: leaving now. A trip that must be over counts as now again. */
export function tripFrom(leaveMs: number | null, driveS: number, nowMs: number): TripWindow & { planned: boolean } {
  const len = driveS * 1000 + SLACK_MS;
  if (leaveMs !== null && leaveMs + len > nowMs) return { startMs: Math.max(nowMs, leaveMs), endMs: leaveMs + len, planned: true };
  return { startMs: nowMs, endMs: nowMs + len, planned: false };
}

/** The next time the clock shows this. */
export function nextTime(clockText: string, nowMs: number): number {
  const [h, m] = clockText.split(":").map(Number);
  const d = new Date(nowMs);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();
  return today > nowMs - 60_000 ? today : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, h, m).getTime();
}

export type Kind = "CLOSED" | "ACCIDENT" | "LANES" | "WORKS" | "BREAKDOWN";
export type Incident = {
  /** One notice often covers many pieces of road. They share the id. */
  id: string;
  kind: Kind;
  road: string;
  /** "J2-J4" */
  place: string;
  /** In driving order, unless `both`. One point when that is all the feed gives. */
  line: Pt[];
  both?: boolean;
  /** Reported now. Its end is not known, so it says nothing about a later trip. */
  live?: boolean;
  /** An entry, exit or link road. */
  slip?: boolean;
  way?: "n" | "s" | "e" | "w";
  startMs?: number;
  endMs?: number;
  text: string;
  src: "NH" | "TfL";
};
/** An incident on the route, with the stretch of the route it covers, in metres from the start. */
export type Hit = Incident & { from: number; to: number };

/** Reasons to drive another way. The others are only shown. */
export const isSerious = (h: { kind: Kind }) => h.kind === "CLOSED" || h.kind === "ACCIDENT";

/** Roughly Greater London, where TfL reports. */
export const inLondon = ([lat, lon]: Pt) => lat > 51.28 && lat < 51.7 && lon > -0.52 && lon < 0.34;

/** The days to ask National Highways about. */
export function daysOf(w: TripWindow): string[] {
  const out: string[] = [];
  const last = new Date(w.endMs).toISOString().slice(0, 10);
  for (let t = w.startMs; out.length < 4; t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (d > last) break;
    out.push(d);
  }
  return out;
}

/** How far a point of an incident may lie from the drawn line. The line itself is thinned to 5 m. */
const ON_ROUTE_M = 12;
const POINT_M = 20;
/** What has no end, or was only just reported, says nothing about a trip that starts later than this. */
const SOON_MS = 2 * 3_600_000;
const LONG_MS = 72 * 3_600_000;

const time = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined);
// The feeds give one thing bare and several as a list.
const list = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
type Json = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function nhPlace(text: string, road: string): string {
  const slip = /\b(J\d+[A-Z]?)\b.*\b(access|exit)\b/i.exec(text);
  if (slip) return `${slip[1]} ${/access/i.test(slip[2]) ? "entry" : "exit"}`;
  return condensePlace(text, road).replace(/\b(NB|SB|EB|WB|CW|ACW|within)\b/g, "").replace(/\u2013/g, "-").replace(/\s+/g, " ").trim();
}

/** National Highways "Road and Lane Closures", DATEX II as JSON. Throws when it is something else.
 *  `live`: the unplanned list. Its end times are only "15 minutes after the start", while the notice stays active until it
 *  is withdrawn ("suspended"), so there the end is left out. */
export function fromNh(body: unknown, live = false): Incident[] {
  const payload = (body as Json | null)?.D2Payload;
  if (!payload || typeof payload !== "object") throw new Error("not DATEX");
  const out: Incident[] = [];
  for (const situation of list<Json>(payload.situation))
    for (const entry of list<Json>(situation.situationRecord)) {
      const r: Json = entry?.sitRoadOrCarriagewayOrLaneManagement ?? Object.values(entry ?? {})[0];
      if (!r || r.validity?.validityStatus === "suspended") continue;
      const source = String(r.source?.sourceIdentification ?? "");
      const cause = String(r.cause?.causeType ?? "");
      const spec = r.validity?.validityTimeSpecification ?? {};
      const text = String(list<Json>(r.generalPublicComment)[0]?.comment ?? "").split("\n").join(" ").trim();
      const all = list<Json>(r.locationReference?.locLocationGroupByList?.locationContainedInGroup);
      for (const loc of all.length ? all : list<Json>(r.locationReference)) {
        const point = loc.locPointLocation;
        const where = (loc.locLinearLocation ?? point)?.supplementaryPositionalDescription;
        const numbers = String(list(loc.locLinearLocation?.gmlLineString?.locGmlLineString?.posList).join(" ")).trim().split(/\s+/).map(Number);
        const line: Pt[] = [];
        if (point) line.push([Number(point.pointByCoordinates?.pointCoordinates?.latitude), Number(point.pointByCoordinates?.pointCoordinates?.longitude)]);
        else for (let i = 0; i + 1 < numbers.length; i += 2) line.push([numbers[i], numbers[i + 1]]);
        if (!line.length || !line.every((p) => p.every(Number.isFinite))) continue;
        const element = list<Json>(loc.locSingleRoadLinearLocation?.linearWithinLinearElement ?? point?.pointAlongLinearElement)[0];
        const open = list<Json>(where?.carriageway).map((c) => c.carriagewayExtensionG?.impactOnCarriageway?.numberOfOperationalLanes).filter((n) => n !== undefined);
        const begins = time(spec.overallStartTime);
        const ends = time(spec.overallEndTime);
        // Works of months that speak only of a lane or a speed limit are marked "no lanes open" on single roads. Traffic still runs.
        const partly = begins !== undefined && ends !== undefined && ends - begins > LONG_MS && /\blanes?\b|speed/i.test(text) && !/(carriageway|road|slip|full) clos/i.test(text);
        const shut = partly ? false : open.length ? open.every((n) => Number(n) === 0) : r.roadOrCarriagewayOrLaneManagementType?.value === "carriagewayClosures";
        // Nothing of the road itself is taken.
        if (!shut && !/obstruction|accident/i.test(cause) && /hard ?shoulder/i.test(text) && !/lane/i.test(text)) continue;
        const road = String(element?.linearElement?.locLinearElementByCode?.roadName ?? "");
        out.push({
          id: `NH-${r.idG ?? situation.idG}`,
          kind: shut ? "CLOSED" : cause === "accident" ? "ACCIDENT" : /obstruction/i.test(cause) ? "BREAKDOWN" : source === "roadworks" ? "WORKS" : "LANES",
          road,
          place: nhPlace(String(where?.locationDescription ?? ""), road),
          line,
          slip: /\b(access|exit|entry|slip|link)\b/i.test(String(where?.locationDescription ?? "")) || undefined,
          way: point ? (/^[nsew]/.exec(String(element?.directionAtPoint ?? "").toLowerCase())?.[0] as Incident["way"]) : undefined,
          startMs: begins,
          endMs: live ? undefined : ends,
          live: live || undefined,
          text: text === "laneClosures" ? "Lanes closed by the signs" : text,
          src: "NH",
        });
      }
    }
  return out;
}

const pairs = (v: unknown): Pt[] => {
  try {
    const l = typeof v === "string" ? JSON.parse(v) : v;
    return (Array.isArray(l?.[0]) ? l : [l]).map((p: number[]): Pt => [p[1], p[0]]).filter((p: Pt) => p.every(Number.isFinite));
  } catch {
    return [];
  }
};

/** TfL disruptions. A street shut one way only does not say which way, so it is shown but is no reason to turn off. */
export function fromTfl(body: unknown): Incident[] {
  if (!Array.isArray(body)) throw new Error("not a list");
  return (body as Json[]).flatMap((d): Incident[] => {
    const crash = /collision|accident/i.test(`${d.category} ${d.subCategory}`);
    const location = String(d.location ?? "");
    const base = {
      id: `TfL-${d.id}`,
      startMs: time(d.startDateTime),
      endMs: time(d.endDateTime),
      text: String(d.currentUpdate || d.comments || "").replace(/\s+/g, " ").trim(),
      src: "TfL" as const,
    };
    const name = (text: string) => ({
      road: /\[([AM]\d+(?:\(M\))?)/.exec(text)?.[1] ?? "",
      place: text.replace(/\[[^\]]*\]/g, "").replace(/\([^)]*\)/g, "").split(/[,/]/)[0].trim(),
    });
    const parts = list<Json>(d.streets).flatMap((s) =>
      list<Json>(s.segments).map((g): Incident => {
        const closed = /^closed$/i.test(String(s.closure ?? ""));
        const allWays = /both|all/i.test(String(s.directions ?? ""));
        return { ...base, ...name(String(s.name ?? location)), kind: closed && allWays ? "CLOSED" : crash ? "ACCIDENT" : closed ? "LANES" : "WORKS", line: pairs(g.lineString), both: true };
      }),
    );
    const spot = pairs(d.point);
    const all = parts.length ? parts : [{ ...base, ...name(location), kind: crash ? ("ACCIDENT" as const) : ("WORKS" as const), line: spot }];
    return all.filter((i) => i.line.length);
  });
}

const alongLine = (line: Pt[], step: number) => [line[0], ...points(line, step), line[line.length - 1]];

const CELL = 0.01;
const cell = (lat: number, lon: number) => `${Math.floor(lat / CELL)},${Math.floor(lon / CELL)}`;

function sameWay(way: Incident["way"], line: Pt[], start: number[], metres: number): boolean {
  if (!way) return true;
  const i = Math.max(0, start.findIndex((s) => s > metres) - 1);
  const [x, y] = flat(line[i])(line[i + 1] ?? line[i]);
  return { n: y, s: -y, e: x, w: -x }[way] > -0.3 * Math.hypot(x, y);
}

/** What lies along the route in the direction it is driven. What only crosses it, or is on the other side, does not count. */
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
    const at = inc.line.length > 1 ? alongLine(inc.line, 20) : inc.line;
    const found: number[] = [];
    for (const p of at) {
      let best = inc.line.length > 1 ? ON_ROUTE_M : POINT_M;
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
    if (inc.line.length === 1) {
      // A single spot: the direction it names must be the way the route runs there.
      if (found.length && sameWay(inc.way, line, start, found[0])) out.push({ ...inc, from: found[0], to: found[0] });
      continue;
    }
    if (found.length < 2) continue;
    let ahead = 0;
    for (let i = 1; i < found.length; i++) ahead += Math.sign(found[i] - found[i - 1]);
    const from = Math.min(...found);
    const to = Math.max(...found);
    // Most of it is on the route, or a good length of a long one. A slip road counts only when the route takes it.
    const most = found.length >= at.length * 0.7;
    // Where a slip road meets the main road a few metres touch the route.
    if (to - from >= 15 && (inc.both ? ahead !== 0 : ahead > 0) && (most || (!inc.slip && found.length * 20 >= 200))) out.push({ ...inc, from, to });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Hours of one night and works of weeks are not joined into one. */
const nights = (h: Incident) => h.startMs !== undefined && h.endMs !== undefined && h.endMs - h.startMs < 86_400_000;
const least = (a?: number, b?: number) => (a === undefined || b === undefined ? undefined : Math.min(a, b));
const most = (a?: number, b?: number) => (a === undefined || b === undefined ? undefined : Math.max(a, b));

/** What counts for the trip, one entry for a notice however many pieces of the route it covers. */
export function forTrip(hits: Hit[], w: TripWindow, nowMs: number): Hit[] {
  const soon = w.startMs - nowMs < SOON_MS;
  const byId = new Map<string, Hit>();
  for (const h of hits) {
    if (h.startMs !== undefined && h.startMs > w.endMs) continue;
    if (h.live && !soon) continue;
    if (h.endMs !== undefined ? h.endMs <= w.startMs : !soon && !(h.kind === "CLOSED" || h.kind === "WORKS")) continue;
    const had = byId.get(h.id);
    // The worst piece gives the kind and the place.
    const lead = had && (isSerious(had) || !isSerious(h)) ? had : h;
    byId.set(h.id, had ? { ...lead, from: Math.min(had.from, h.from), to: Math.max(had.to, h.to) } : h);
  }
  const out: Hit[] = [];
  for (const h of [...byId.values()].sort((a, b) => a.from - b.from)) {
    // The same works often have several notices. One line, with the widest hours.
    const i = out.findIndex((o) => o.kind === h.kind && o.road === h.road && o.place === h.place && nights(o) === nights(h) && (o.startMs ?? 0) <= (h.endMs ?? Infinity) && (h.startMs ?? 0) <= (o.endMs ?? Infinity));
    if (i < 0) out.push(h);
    else out[i] = { ...out[i], to: Math.max(out[i].to, h.to), startMs: least(out[i].startMs, h.startMs), endMs: most(out[i].endMs, h.endMs) };
  }
  return out;
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = (ms: number) => new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "short" });

export function hoursText(h: Pick<Incident, "startMs" | "endMs">, nowMs: number): string {
  if (h.startMs !== undefined && h.endMs !== undefined && h.endMs - h.startMs < 86_400_000) return `${clock(h.startMs)} - ${clock(h.endMs)}`;
  if (h.endMs !== undefined) return `until ${day(h.endMs)}`;
  return h.startMs !== undefined && h.startMs > nowMs ? `from ${day(h.startMs)}` : "now";
}
