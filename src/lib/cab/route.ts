/**
 * Route filter. A route is a list of stretches, one per line:
 *
 *   M25 J21-J27 CW             M25 from junction 21 to 27, clockwise only
 *   M1 J18-J6A S               M1 from junction 18 down to 6A, southbound only
 *   A5 @ Hinckley, Rugby       a road without junction numbers: place words
 *   A5 N @ M69 > A428          between two places that have no junction number (see road-nodes.ts)
 *   A13                        the whole road, both ways
 *
 * Directions: N S E W CW ACW (also NB SB EB WB). Leave it out to watch both ways.
 * Only events that touch one of these stretches reach the panel.
 */
import { roadRank, type PanelLine, type RoadEvent } from "./model.ts";
import { junctionPos, namesOf, nodePos, roadInfo, roadsIn } from "./road-nodes.ts";

export { junctionPos };

export type Dir = "N" | "S" | "E" | "W" | "CW" | "ACW";

export type Leg = {
  road: string;
  /** Where the driver joins and leaves: "21", "6A", or a place of road-nodes.ts such as "M69". Both null when the
   *  leg has no range. */
  from: string | null;
  to: string | null;
  dir: Dir | null;
  /** Lower-case place words for roads that have no junction numbers. */
  words: string[];
};

export type Variant = { id: string; name: string; text: string };
export type Journey = { id: string; name: string; variants: Variant[] };

export type ParsedRoute = { legs: Leg[]; errors: string[] };

const DIR_WORDS: Record<string, Dir> = {
  N: "N",
  NB: "N",
  NORTH: "N",
  S: "S",
  SB: "S",
  SOUTH: "S",
  E: "E",
  EB: "E",
  EAST: "E",
  W: "W",
  WB: "W",
  WEST: "W",
  CW: "CW",
  CLOCKWISE: "CW",
  ACW: "ACW",
  ANTICLOCKWISE: "ACW",
};

const FLIP: Record<Dir, Dir> = { N: "S", S: "N", E: "W", W: "E", CW: "ACW", ACW: "CW" };

export function flipDir(dir: Dir | null): Dir | null {
  return dir ? FLIP[dir] : null;
}

export function cleanRoadName(value: string): string | null {
  const road = value.trim().toUpperCase().replace(/\s+/g, "");
  return /^([AM])\d+(\(M\))?$/.test(road) ? road : null;
}

function cleanJunction(value: string): string {
  return value.toUpperCase().replace(/^0+(?=\d)/, "");
}

export function parseLegs(text: string): ParsedRoute {
  const legs: Leg[] = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) return;
    const at = line.indexOf("@");
    const head = (at >= 0 ? line.slice(0, at) : line).trim();
    const wordPart = at >= 0 ? line.slice(at + 1) : "";
    const label = `Line ${index + 1}`;

    const roadMatch = head.match(/^([AaMm]\s*\d+(?:\s*\(\s*[Mm]\s*\))?)/);
    const road = roadMatch ? cleanRoadName(roadMatch[1]) : null;
    if (!roadMatch || !road) {
      errors.push(`${label}: start with a road such as M25 or A406.`);
      return;
    }
    let rest = head.slice(roadMatch[0].length);

    let from: string | null = null;
    let to: string | null = null;
    const range = rest.match(/\bJ?\s*(\d{1,2}[A-Za-z]?)\s*(?:-|\u2013|\u2014|>|\u2192|\bto\b)\s*J?\s*(\d{1,2}[A-Za-z]?)(?![A-Za-z0-9])/i);
    if (range) {
      from = cleanJunction(range[1]);
      to = cleanJunction(range[2]);
      rest = rest.replace(range[0], " ");
    } else {
      const single = rest.match(/\bJ\s*(\d{1,2}[A-Za-z]?)(?![A-Za-z0-9])/i);
      if (single) {
        from = to = cleanJunction(single[1]);
        rest = rest.replace(single[0], " ");
      }
    }
    if (from !== null && (Number.isNaN(junctionPos(from)) || Number.isNaN(junctionPos(to as string)))) {
      errors.push(`${label}: junction numbers look wrong.`);
      return;
    }

    let dir: Dir | null = null;
    for (const token of rest.toUpperCase().split(/[\s,]+/).filter(Boolean)) {
      const found = DIR_WORDS[token];
      if (found) dir = found;
      else errors.push(`${label}: "${token}" is not understood. Directions are N S E W CW ACW.`);
    }

    const ends = wordPart.split(">").map((w) => w.trim());
    if (ends.length === 2 && ends[0] && ends[1]) {
      if (Number.isNaN(nodePos(road, ends[0])) || Number.isNaN(nodePos(road, ends[1]))) {
        errors.push(`${label}: these places are not on the list of the ${road}.`);
        return;
      }
      legs.push({ road, from: ends[0].replace(/^J(?=\d)/i, ""), to: ends[1].replace(/^J(?=\d)/i, ""), dir, words: [] });
      return;
    }

    const words = wordPart
      .split(",")
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean);

    legs.push({ road, from, to, dir, words });
  });
  if (!legs.length && !errors.length) errors.push("No stretches yet. Add one line per road.");
  return { legs, errors };
}

/** A junction number gets its J back. "6A" is J6A, "M69" stays. */
export function placeLabel(label: string): string {
  return Number.isNaN(junctionPos(label)) ? label : `J${label.replace(/^J/i, "")}`;
}

/** The leg as one line of route text, the way parseLegs reads it. */
export function legText(leg: Leg): string {
  const dir = leg.dir ? ` ${leg.dir}` : "";
  if (leg.from !== null && leg.to !== null) {
    const a = placeLabel(leg.from);
    const b = placeLabel(leg.to);
    if (![leg.from, leg.to].some((x) => Number.isNaN(junctionPos(x)))) return `${leg.road} ${a}-${b}${dir}`;
    return `${leg.road}${dir} @ ${a} > ${b}`;
  }
  return `${leg.road}${dir}${leg.words.length ? ` @ ${leg.words.join(", ")}` : ""}`;
}

/** The way back: the same roads from last to first, each the other way round. A line that cannot be read stays as it is. */
export function wayBack(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .reverse()
    .map((line) => {
      const { legs, errors } = parseLegs(line);
      const leg = legs[0];
      return errors.length || !leg ? line : legText({ ...leg, from: leg.to, to: leg.from, dir: flipDir(leg.dir) });
    })
    .join("\n");
}

/** The direction from one place to another. On a ring road: the shorter way round. Null when the road is not on the list. */
export function dirBetween(road: string, from: string, to: string): Dir | null {
  const info = roadInfo(road);
  if (!info) return null;
  const a = nodePos(road, from);
  const b = nodePos(road, to);
  if (Number.isNaN(a) || Number.isNaN(b) || a === b) return null;
  let rising = b > a;
  if (info.ring) {
    const at = (pos: number) => info.nodes.filter((n) => n.pos < pos).length;
    const steps = (at(b) - at(a) + info.nodes.length) % info.nodes.length;
    rising = steps <= info.nodes.length / 2;
  }
  return rising ? info.up : FLIP[info.up];
}

const DIR_NAME: Record<Dir, string> = {
  N: "northbound",
  S: "southbound",
  E: "eastbound",
  W: "westbound",
  CW: "clockwise",
  ACW: "anticlockwise",
};
export function dirName(dir: Dir): string {
  return DIR_NAME[dir];
}

/* ---------- reading an event ---------- */

type Side = "EXIT" | "ENTRY";

type Reading = {
  event: RoadEvent;
  dir: Dir | null;
  /** First and last junction the event touches, as positions. Null when the text names none. */
  span: [number, number] | null;
  /** Only one end of the stretch could be placed. */
  partial: boolean;
  /** The span is a whole street or borough: the event is somewhere in it. */
  wide: boolean;
  /** London feed: the event is on a side street, not on the road it is listed under. */
  side: boolean;
  /** The event is on a slip road or link road, so the road itself is open. Which slips: off the road, onto it. */
  slip: Side[] | null;
  /** For a link road: the road at its other end, and the way that one goes. */
  link: { road: string; dir: Dir | null } | null;
  /** A service road beside the motorway: its closure never shuts the motorway itself. */
  service: boolean;
  hay: string;
};

function eventDir(raw: string): Dir | null {
  let s = raw.toLowerCase();
  if (/\b(both|all)\s+(directions|carriageways)\b|\beither direction\b/.test(s)) return null;
  if (/\b(north|south|east|west)\s*(and|&|\/)\s*(north|south|east|west)\s?bound\b/.test(s)) return null;
  const found = new Set<Dir>();
  if (/\banti[\s-]?clockwise\b|\bacw\b/.test(s)) found.add("ACW");
  s = s.replace(/\banti[\s-]?clockwise\b|\bacw\b/g, " ");
  if (/\bclockwise\b|\bcw\b/.test(s)) found.add("CW");
  if (/\bnorth\s?bound\b|\bnb\b|\bn\/b\b/.test(s)) found.add("N");
  if (/\bsouth\s?bound\b|\bsb\b|\bs\/b\b/.test(s)) found.add("S");
  if (/\beast\s?bound\b|\beb\b|\be\/b\b/.test(s)) found.add("E");
  if (/\bwest\s?bound\b|\bwb\b|\bw\/b\b/.test(s)) found.add("W");
  return found.size === 1 ? [...found][0] : null;
}

/** Junction numbers an event names. A junction written next to another road ("(M1 J19)") is skipped. */
export function eventJunctions(raw: string, road: string): number[] {
  const out: number[] = [];
  const single = /(?:\bjunctions?|\bjcts?\.?|\bJ)\s*(\d{1,2}[A-Za-z]?)(?![A-Za-z0-9])/gi;
  for (let m = single.exec(raw); m; m = single.exec(raw)) {
    const before = raw.slice(Math.max(0, m.index - 12), m.index);
    const other = before.match(/([AM]\d+(?:\(M\))?)\s*$/i);
    if (other && cleanRoadName(other[1]) !== road) continue;
    const pos = junctionPos(cleanJunction(m[1]));
    if (!Number.isNaN(pos)) out.push(pos);
  }
  const plural = /\bjunctions\s+(\d{1,2}[A-Za-z]?)\s*(?:,|and|&|to|-|\u2013)\s*(\d{1,2}[A-Za-z]?)(?![A-Za-z0-9])/gi;
  for (let m = plural.exec(raw); m; m = plural.exec(raw)) {
    for (const label of [m[1], m[2]]) {
      const pos = junctionPos(cleanJunction(label));
      if (!Number.isNaN(pos)) out.push(pos);
    }
  }
  return [...new Set(out)];
}

/** The way the event's own road goes: the direction written right after the road number, else any in the text. */
function ownDir(raw: string, road: string): Dir | null {
  const name = road.replace(/[()]/g, "\\$&");
  const m = raw.match(
    new RegExp(`\\b${name}(?![\\d(])\\s+(?:(?:J|jct\\.?|junction)\\s*\\d+[A-Z]?\\s+)?((?:north|south|east|west)\\s?bound|anti[\\s-]?clockwise|clockwise)\\b(?!\\s*(?:and|&|/)\\s*(?:north|south|east|west|anti|clock))`, "i"),
  );
  return m ? eventDir(m[1]) : eventDir(raw);
}

/** Is the event on a slip road or link road? Then the road itself stays open. */
function slipOf(head: string, road: string): Pick<Reading, "slip" | "link"> {
  const none = { slip: null, link: null };
  const text = head.replace(/\([^()]*\)/g, " ");
  const ends = text.match(/\blink road from\s+(.+?)\s+to\s+(.+)$/i);
  if (ends) {
    const mine = ends.slice(1, 3).map((end) => roadsIn(end).includes(road));
    if (mine[0] !== mine[1]) {
      const far = mine[0] ? ends[2] : ends[1];
      const other = roadsIn(far)[0];
      return { slip: [mine[0] ? "EXIT" : "ENTRY"], link: other ? { road: other, dir: ownDir(far, other) } : null };
    }
    return { slip: ["EXIT", "ENTRY"], link: null };
  }
  const word = text.search(/\b(slip|slips|sliproad|entry|exit|access|link road)\b/i);
  if (word < 0) return none;
  // "Carriageway closure between the exit and entry slip roads": here the road itself is shut.
  const shut = text.search(/\bcarriageway\s+clos(ure|ed)\b|\bmain\s+carriageway\b/i);
  if (shut >= 0 && (shut < word || eventJunctions(text, road).length > 1)) return none;
  const exit = /\bexit\b|\boff[\s-]?slip\b/i.test(text);
  const entry = /\bentry\b|\baccess\b|\bon[\s-]?slip\b/i.test(text);
  return { slip: exit === entry ? ["EXIT", "ENTRY"] : exit ? ["EXIT"] : ["ENTRY"], link: null };
}

/** Where the event is on a road whose places have no junction number, from the roads and place names in its text. */
function placesOf(text: string, road: string): { span: [number, number]; partial: boolean } | null {
  const info = roadInfo(road);
  if (!info) return null;
  const between = text.match(/\bbetween\s+(?:the\s+)?(.+?)\s+and\s+(?:the\s+)?(.+)$/i);
  const parts = between ? [between[1], between[2]] : [text];
  const found: number[][] = [];
  let missed = false;
  for (const part of parts) {
    const named = info.nodes.filter((n) => namesOf(n).some((name) => wordIn(part.toLowerCase(), name.toLowerCase())));
    const roads = roadsIn(part).filter((r) => r !== road);
    const sets = (between ? roads.slice(0, 1) : roads).map((r) => info.nodes.filter((n) => roadsIn(`${n.id} ${n.meets}`).includes(r)));
    const known = sets.filter((set) => set.length);
    if (known.length) {
      for (const set of known) {
        const both = set.filter((n) => named.includes(n));
        found.push((both.length ? both : set).map((n) => n.pos));
      }
    } else if (named.length && !roads.length) found.push(named.map((n) => n.pos));
    else missed = true;
  }
  if (!found.length) return null;
  // A road met twice: the pair of places closest to each other is the stretch meant.
  let best: [number, number] | null = null;
  const at = (pos: number) => info.nodes.findIndex((n) => n.pos === pos);
  if (found.length === 1) {
    const [only] = found;
    return { span: [Math.min(...only), Math.max(...only)], partial: missed };
  }
  if (found.length > 2) {
    const all = found.map((set) => set[0]);
    return { span: [Math.min(...all), Math.max(...all)], partial: missed };
  }
  for (const a of found[0]) {
    for (const b of found[1]) {
      const pair: [number, number] = [Math.min(a, b), Math.max(a, b)];
      if (!best || at(pair[1]) - at(pair[0]) < at(best[1]) - at(best[0])) best = pair;
    }
  }
  return best && { span: best, partial: missed };
}

/** The street or borough named in a London text, as a stretch of the road. The smallest one that fits. */
function areaOf(text: string, road: string): [number, number] | null {
  const hits = (roadInfo(road)?.areas ?? []).filter((a) => wordIn(text.toLowerCase(), a.name.toLowerCase())).map((a) => a.span);
  if (!hits.length) return null;
  return hits.reduce((best, span) => (span[1] - span[0] < best[1] - best[0] ? span : best));
}

/** The London feed names places in words: "[A13] NEWHAM WAY (E6) (Newham)", then a comment with the junction. */
function readLondon(event: RoadEvent): Reading {
  const place = event.raw ?? event.where;
  const note = event.note ?? "";
  const tags = [...`${place} ${note}`.matchAll(/\[([^\]]+)\]/g)].flatMap((m) => roadsIn(m[1]));
  const bare = (t: string) => t.replace(/\[[^\]]*\]/g, " ").replace(/\((?:both directions|\w+bound)\)/gi, " ").replace(/\s+/g, " ");
  const exact = placesOf(bare(note), event.road) ?? placesOf(bare(place), event.road);
  const area = exact ? null : areaOf(`${place} ${note}`, event.road);
  const slips = /\bslips?\b|\bsliproad\b/i.test(note) ? slipOf(note, event.road) : { slip: null, link: null };
  return {
    event,
    dir: eventDir(note) ?? eventDir(place),
    span: exact?.span ?? area,
    partial: exact?.partial ?? false,
    wide: !!area,
    side: tags.length > 0 && !tags.includes(event.road),
    ...slips,
    service: false,
    hay: `${place} ${note} ${event.where}`.toLowerCase(),
  };
}

function read(event: RoadEvent): Reading {
  if (event.src === "TfL") return readLondon(event);
  const raw = event.raw ?? event.where;
  // The live feed's title is exact ("M25 J6 clockwise access"); its location line can name a wider stretch.
  const head = event.head || raw;
  const { slip, link } = slipOf(head, event.road);
  const service = /\bservice\s+road\b/i.test(head);
  const headPos = eventJunctions(head, event.road);
  const pos = headPos.length ? headPos : eventJunctions(raw, event.road);
  const places = pos.length ? null : (placesOf(head, event.road) ?? placesOf(raw, event.road));
  return {
    event,
    dir: ownDir(head, event.road) ?? ownDir(raw, event.road),
    span: pos.length ? [Math.min(...pos), Math.max(...pos)] : (places?.span ?? null),
    partial: places?.partial ?? false,
    wide: false,
    side: false,
    slip,
    link,
    service,
    hay: `${raw} ${event.where}`.toLowerCase(),
  };
}

/* ---------- matching ---------- */

type Match = "yes" | "unplaced" | "no";

/** Whole-word match, so "m1" does not hit "m11" and "a5" does not hit "a50". */
function wordIn(hay: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(hay);
}

/** The stretches of a leg as position ranges. Two of them when a ring road passes its first junction. */
function rangesOf(leg: Leg): [number, number][] | null {
  if (leg.from === null || leg.to === null) return null;
  const a = nodePos(leg.road, leg.from);
  const b = nodePos(leg.road, leg.to);
  const info = roadInfo(leg.road);
  if (info?.ring && leg.dir && a !== b) {
    const [start, end] = leg.dir === info.up ? [a, b] : [b, a];
    if (start > end) return [[start, Infinity], [-Infinity, end]];
  }
  return [[Math.min(a, b), Math.max(a, b)]];
}

/** True only when the event is surely on the other carriageway. A road can be signed two ways (the M3 is W and S). */
function otherWay(road: string, mine: Dir, theirs: Dir): boolean {
  const info = roadInfo(road);
  if (info?.also) {
    const up = [info.up, info.also];
    const down = up.map((d) => FLIP[d]);
    if (up.includes(mine)) return down.includes(theirs);
    if (down.includes(mine)) return up.includes(theirs);
  }
  return FLIP[mine] === theirs;
}

type Found = { match: Match; slip?: { side: Side; at: string } };
const NO: Found = { match: "no" };

/** Does the event touch this leg? `before` and `after` are the legs driven just before and after it. */
function matchLeg(r: Reading, leg: Leg, before?: Leg, after?: Leg): Found {
  if (r.event.road !== leg.road) return NO;
  if (r.service || r.side) return NO;
  if (leg.dir && r.dir && otherWay(leg.road, leg.dir, r.dir)) return NO;

  const wordHit = () => leg.words.some((w) => wordIn(r.hay, w));
  const ranges = rangesOf(leg);

  if (r.wide && r.span && ranges) {
    const [from, to] = r.span;
    if (!ranges.some(([lo, hi]) => to > lo && from < hi)) return NO;
    // Somewhere in a street that is only partly on the trip: shown with a ?, never a reason to change route.
    return { match: !r.slip && ranges.some(([lo, hi]) => from >= lo && to <= hi) ? "yes" : "unplaced" };
  }

  if (r.slip) {
    // A shut slip road leaves the road open. It matters only where the driver joins or leaves.
    if (!ranges) return NO;
    if (!r.span) return { match: "unplaced" };
    for (const side of r.slip) {
      const at = (side === "EXIT" ? leg.to : leg.from) as string;
      const next = side === "EXIT" ? after : before;
      const pos = nodePos(leg.road, at);
      if (pos < r.span[0] || pos > r.span[1]) continue;
      if (r.link && next && next.road === r.link.road && next.dir && r.link.dir && otherWay(next.road, next.dir, r.link.dir)) continue;
      return { match: "yes", slip: { side, at: placeLabel(at) } };
    }
    return NO;
  }

  if (!ranges) {
    if (!leg.words.length) return { match: "yes" };
    return wordHit() ? { match: "yes" } : NO;
  }
  if (!r.span) return { match: leg.words.length && wordHit() ? "yes" : "unplaced" };

  const [from, to] = r.span;
  const inside = ranges.some(([lo, hi]) => (from === to ? from >= lo && from <= hi : to > lo && from < hi));
  if (inside) return { match: "yes" };
  if (!r.partial) return NO;
  // One end is not on the list. It can still reach the leg when the end we know is right next to it.
  const nodes = roadInfo(leg.road)?.nodes ?? [];
  const at = (pos: number) => nodes.filter((n) => n.pos < pos).length;
  const near = ranges.some(([lo, hi]) => Math.abs(at(from) - at(lo)) <= 1 || Math.abs(at(to) - at(hi)) <= 1);
  return near ? { match: "unplaced" } : NO;
}

/* ---------- when the trip is driven ---------- */

/** on: the driver gave the hours, "22:00" to "03:00". Off: driving now. The hours stay for the next day. */
export type TripTime = { on: boolean; from: string; to: string };
export type TripWindow = { startMs: number; endMs: number; planned: boolean };

/** Without given hours the next four count. */
export const NOW_HOURS = 4;

function clockOn(day: Date, clock: string, plusDays: number): number {
  const [h, m] = clock.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + plusDays, h, m).getTime();
}

/** The trip the hours mean: the one being driven, else the next one. */
export function tripWindow(trip: TripTime, nowMs: number): TripWindow {
  if (!trip.on) return { startMs: nowMs, endMs: nowMs + NOW_HOURS * 3_600_000, planned: false };
  const day = new Date(nowMs);
  const over = trip.to <= trip.from ? 1 : 0;
  for (const shift of [-1, 0, 1]) {
    const endMs = clockOn(day, trip.to, shift + over);
    if (endMs > nowMs) return { startMs: Math.max(nowMs, clockOn(day, trip.from, shift)), endMs, planned: true };
  }
  return { startMs: nowMs, endMs: nowMs + NOW_HOURS * 3_600_000, planned: false };
}

function inWindow(event: RoadEvent, w: TripWindow, nowMs: number): boolean {
  if (event.startMs !== undefined && event.startMs > w.endMs) return false;
  if (event.endMs !== undefined) return event.endMs > w.startMs;
  // An accident or a queue with no end time says nothing about a trip that starts hours later.
  return event.kind === "CLOSED" || w.startMs - nowMs < 2 * 3_600_000;
}

export type Options = {
  /** Plain delays also count as a reason to change route. Closures and accidents always do. */
  delaysSerious: boolean;
  /** Keep events whose position on the road cannot be read, marked with a ?. */
  showUnplaced: boolean;
  /** List only events that are a reason to change route. Unplaced ones stay when they would be serious. */
  onlySerious?: boolean;
  nowMs: number;
  /** When the trip is driven. Left out: everything the feeds list counts. */
  window?: TripWindow;
};

export type Hit = {
  event: RoadEvent;
  placed: boolean;
  serious: boolean;
  /** The event shuts only the slip road where the driver joins or leaves. */
  slip?: { side: Side; at: string };
  /** Every feed entry that says the same thing. Hiding the event hides them all. */
  ids: string[];
};

export type VariantReport = {
  variant: Variant;
  legs: Leg[];
  errors: string[];
  hits: Hit[];
  serious: Hit[];
};

export type Report = {
  variants: VariantReport[];
  /** Index of the route to use. */
  pick: number;
  /** Every route has a serious problem. `pick` is then the least bad one. */
  allBlocked: boolean;
  /** Events on the roads you watch that are not on any of your stretches. */
  off: RoadEvent[];
};

/**
 * Is this a reason to leave the route?
 *  - A closure: yes. For the London feed only when it says serious or severe, or says the road is shut,
 *    because that feed also lists every lane closure for roadworks.
 *  - An accident: yes when half the lanes or more are shut, or when the feed does not say how many.
 *  - A plain delay: only when the setting is on, or the London feed calls it serious or severe.
 * A planned closure that has not started is ignored until it is two hours away, unless it falls in the given hours.
 */
export function isSerious(event: RoadEvent, opt: Pick<Options, "delaysSerious" | "nowMs" | "window">): boolean {
  if (event.endMs !== undefined && event.endMs <= opt.nowMs) return false;
  const until = opt.window?.planned ? opt.window.endMs : opt.nowMs + 2 * 3_600_000;
  if (event.startMs !== undefined && event.startMs > until) return false;
  const heavy = /serious|severe/i.test(event.severity);
  if (event.kind === "CLOSED") {
    if (event.src !== "TfL") return true;
    return heavy || /\b(road|carriageway)\s+(is\s+)?(closed|shut)\b|\bfull(y)?\s+clos/i.test(`${event.raw ?? ""} ${event.detail}`);
  }
  if (event.kind === "ACCIDENT") {
    if (event.lanesTotal && event.lanesTotal > 0) return (event.lanesClosed ?? 0) * 2 >= event.lanesTotal;
    return heavy || !/minimal|moderate/i.test(event.severity);
  }
  return heavy || opt.delaysSerious;
}

/** Two reports of a closure that are in force at the same time. */
function overlap(a: RoadEvent, b: RoadEvent): boolean {
  return (a.startMs ?? -Infinity) < (b.endMs ?? Infinity) && (b.startMs ?? -Infinity) < (a.endMs ?? Infinity);
}

export function evaluate(variants: Variant[], events: RoadEvent[], opt: Options): Report {
  const readings = events.map(read);
  const onAny = new Set<string>();

  const reports: VariantReport[] = variants.map((variant) => {
    const { legs, errors } = parseLegs(variant.text);
    const hits: Hit[] = [];
    const same = new Map<string, Hit>();
    for (const r of readings) {
      if (opt.window && !inWindow(r.event, opt.window, opt.nowMs)) continue;
      let best: Found = NO;
      for (let i = 0; i < legs.length; i++) {
        const m = matchLeg(r, legs[i], legs[i - 1], legs[i + 1]);
        if (m.match === "yes") {
          best = m;
          break;
        }
        if (m.match === "unplaced") best = m;
      }
      if (best.match === "no") continue;
      if (best.match === "unplaced" && !opt.showUnplaced) continue;
      onAny.add(r.event.id);
      if (opt.onlySerious && !isSerious(r.event, opt)) continue;
      // An event whose place is unknown is shown with a ? but never switches the route by itself.
      const placed = best.match === "yes";
      const hit: Hit = { event: r.event, placed, serious: placed && isSerious(r.event, opt), ids: [r.event.id] };
      if (best.slip) hit.slip = best.slip;
      // The live list and the planned list both carry the same closure, often once per link road.
      const where = r.wide ? "" : hit.slip ? `${hit.slip.side} ${hit.slip.at}` : placed && r.span ? `${r.span.join("-")} ${r.dir ?? ""}` : "";
      if (where && r.event.kind === "CLOSED") {
        const key = `${r.event.road} ${where}`;
        const twin = same.get(key);
        if (twin && overlap(twin.event, r.event)) {
          twin.ids.push(r.event.id);
          twin.serious ||= hit.serious;
          continue;
        }
        same.set(key, hit);
      }
      hits.push(hit);
    }
    hits.sort((a, b) => roadRank(a.event) - roadRank(b.event) || a.event.road.localeCompare(b.event.road));
    return { variant, legs, errors, hits, serious: hits.filter((h) => h.serious) };
  });

  let pick = reports.findIndex((r) => r.serious.length === 0);
  const allBlocked = pick < 0 && reports.length > 0;
  if (pick < 0) {
    pick = 0;
    reports.forEach((r, i) => {
      if (r.serious.length < reports[pick].serious.length) pick = i;
    });
  }
  return {
    variants: reports,
    pick,
    allBlocked,
    off: events.filter((e) => !onAny.has(e.id)),
  };
}

/* ---------- what the panel gets ---------- */

function upper(text: string, max: number) {
  return text.toUpperCase().replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** The place text without the road number in front of it, because the panel prints the road separately. */
export function placeOf(event: RoadEvent): string {
  const road = event.road.replace(/[()]/g, "\\$&");
  return event.where.replace(new RegExp(`^${road}(?![0-9])\\s*`, "i"), "").trim() || event.where;
}

const DIR_START = /^(?:(?:CW|ACW|NB|SB|EB|WB|N\/B|S\/B|E\/B|W\/B|BOTH)\s+)+/i;
const SHORT: [RegExp, string][] = [
  [/\bROAD\b/g, "RD"],
  [/\bSTREET\b/g, "ST"],
  [/\bAVENUE\b/g, "AVE"],
  [/\bLANE\b/g, "LN"],
  [/\bROUNDABOUT\b/g, "RBT"],
];
/** Words that name no place by themselves. */
const NO_PLACE = /^(?:JCT|JUNCTIONS?|SLIP|LINK|EXIT|ENTRY|ACCESS|LANES?|ROAD|STREET|MAIN|CARRIAGEWAY|THE|NEAR|AT)$/;

/** The panel's road rows show one word of the place: a junction number, else the first word. So a street goes as
 *  one word ("HARBET-RD"), and a text that names no place goes out empty rather than as "JCT". */
export function panelPlace(place: string, placed = true): string {
  const mark = placed ? "" : "?";
  if (/(?:^|[\s(])J\d/i.test(place)) return placed ? place : `? ${place}`;
  const text = upper(place.replace(/[\u2013\u2014]/g, "-"), 200).replace(DIR_START, "");
  const roads = text.match(/\bBETWEEN\s+(?:THE\s+)?([AM]\d+(?:\(M\))?)(?![\d(]).*?\bAND\s+(?:THE\s+)?([AM]\d+(?:\(M\))?)(?![\d(])/);
  if (roads) return `${mark}${roads[1]}-${roads[2]}`;
  let name = text
    .replace(/^(?:BETWEEN|JCT|NEAR|AT)\s+/, "")
    .replace(/^THE\s+/, "")
    .split(/\s+(?:-|\.|AND|TO|DUE|USE|NEAR|WITH|AT)\s+|[,;(]|\s+\d{1,2}:\d{2}/)[0]
    .replace(/[^A-Z0-9' -]/g, "")
    .trim();
  for (const [long, short] of SHORT) if (name.indexOf(" ") > 0) name = name.replace(long, short);
  if (!name || NO_PLACE.test(name) || /^\d/.test(name)) return mark;
  return `${mark}${name.replace(/\s+/g, "-").slice(0, 23).replace(/-$/, "")}`;
}

/** Where the event is, in words. A shut slip road is named as the driver's own exit or entry. */
export function hitPlace(h: Hit): string {
  return h.slip ? `${h.slip.at} ${h.slip.side.toLowerCase()} slip road` : placeOf(h.event);
}

/** One word for the panel: "J6-EXIT". The road stays open, only the slip is shut. */
function hitToken(h: Hit): string {
  if (!h.slip) return panelPlace(placeOf(h.event), h.placed);
  return `${h.slip.at.replace(/\s+/g, "-")}-${h.slip.side}`;
}

function hitLine(h: Hit, fit: (s: string) => string): PanelLine {
  const e = h.event;
  return {
    road: upper(e.road, 7),
    text: upper(e.severity === "Planned" ? "PLANNED" : e.kind, 11),
    where: fit(hitToken(h)),
  };
}

/**
 * Up to `max` lines for the panel. First a line telling the driver which route to use when it is not
 * the main one, then the events on that route, worst first. `fit` shortens a place text for the panel.
 */
export function panelLines(report: Report, fit: (s: string) => string, extra: PanelLine[] = [], max = 6): PanelLine[] {
  const out: PanelLine[] = [...extra];
  const picked = report.variants[report.pick];
  if (!picked) return out.slice(0, max);

  const first = report.variants[0];
  if (report.allBlocked) {
    const why = first.serious[0];
    const more = first.serious.length > 1 ? ` +${first.serious.length - 1}` : "";
    const single = report.variants.length === 1;
    out.push({
      road: single ? "ROUTE" : "ALL",
      text: single ? "HIT" : "ROUTES HIT",
      where: fit(why ? `${why.event.road} ${why.slip ? hitToken(why) : placeOf(why.event)}${more}` : "SEE PHONE"),
    });
  } else if (report.pick > 0) {
    const why = first.serious[0];
    const more = first.serious.length > 1 ? ` +${first.serious.length - 1}` : "";
    out.push({
      road: "USE",
      text: upper(picked.variant.name, 11) || "ALT",
      where: fit(why ? `${why.event.road} ${why.slip ? hitToken(why) : placeOf(why.event)}${more}` : "MAIN ROUTE HIT"),
    });
  }

  const room = max - out.length;
  const events = picked.hits;
  if (events.length <= room) {
    for (const h of events) out.push(hitLine(h, fit));
  } else {
    for (const h of events.slice(0, Math.max(0, room - 1))) out.push(hitLine(h, fit));
    const left = events.length - Math.max(0, room - 1);
    if (room > 0) out.push({ road: `+${left}`, text: "MORE", where: "SEE PHONE" });
  }
  return out.slice(0, max);
}

/* ---------- starting point ---------- */

// The live feed names a stretch by the roads around it ("between A428 and A421"), so road numbers work as place words.
const MAIN_A5 = "A5 @ Hinckley, Dodwells, Sharnford, Claybrooke, Rugby, Lutterworth, Crick, Kilsby, Catthorpe, M69, A47, A426, A4303, A428, M1, M6";
const LONDON_END = [
  "A406 @ Woodford, Redbridge, Ilford, Barking, Gants Hill",
  "A13 @ Barking, Dagenham, Beckton, Creekmouth",
];

/** Example journey, Hinckley hub to Dagenham depot. These stretches are a starting point to check. */
export function exampleJourney(): Journey {
  return {
    id: "hinckley-dagenham",
    name: "Hinckley - Dagenham",
    variants: [
      {
        id: "main",
        name: "MAIN",
        text: [MAIN_A5, "M1 J18-J6A S", "M25 J21-J27 CW", "M11 J6-J4 S", ...LONDON_END].join("\n"),
      },
      {
        id: "alt-a14",
        name: "ALT A14",
        text: [MAIN_A5, "M1 J18-J19 N", "A14 J1-J31 E", "M11 J14-J4 S", ...LONDON_END].join("\n"),
      },
    ],
  };
}

/** The roads to ask the feeds about: every road named in any route of the journey. */
export function journeyRoads(journey: Journey): string[] {
  const roads: string[] = [];
  for (const variant of journey.variants) {
    for (const leg of parseLegs(variant.text).legs) if (!roads.includes(leg.road)) roads.push(leg.road);
  }
  return roads;
}

/* ---------- quick trip and hidden events ---------- */

export const QUICK_ID = "quick";

/** Roads offered as one-tap buttons in the quick trip box. */
export const COMMON_ROADS = ["M1", "M6", "M25", "M11", "M62", "M5", "M4", "M40", "M3", "M20", "M18", "M180", "A1(M)", "A1", "A14", "A5", "A12", "A406", "A13", "A19", "A38", "A50"];

/** The quick trip is a one-route journey kept as plain text, one road per line. */
export function quickJourney(text: string): Journey {
  return { id: QUICK_ID, name: "Quick trip", variants: [{ id: "quick-main", name: "MAIN", text }] };
}

/** A hidden event stays hidden for one shift, then comes back by itself. */
export const MUTE_MS = 8 * 3_600_000;

/** The ids still hidden at this moment. */
export function liveMutes(muted: Record<string, number>, nowMs: number): Set<string> {
  return new Set(Object.keys(muted).filter((id) => muted[id] > nowMs));
}
