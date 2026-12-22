/**
 * Route filter. A route is a list of stretches, one per line:
 *
 *   M25 J21-J27 CW             M25 from junction 21 to 27, clockwise only
 *   M1 J18-J6A S               M1 from junction 18 down to 6A, southbound only
 *   A5 @ Hinckley, Rugby       a road without junction numbers: place words
 *   A13                        the whole road, both ways
 *
 * Directions: N S E W CW ACW (also NB SB EB WB). Leave it out to watch both ways.
 * Only events that touch one of these stretches reach the panel.
 */
import { roadRank, type PanelLine, type RoadEvent } from "./model.ts";

export type Dir = "N" | "S" | "E" | "W" | "CW" | "ACW";

export type Leg = {
  road: string;
  /** Junction labels as written, "21" or "6A". Both null when the leg has no junction range. */
  from: string | null;
  to: string | null;
  dir: Dir | null;
  /** Lower-case place words for roads that have no junction numbers. */
  words: string[];
};

export type Variant = { id: string; name: string; text: string };
/** reverse: the road list is written for one way and this journey is driven the other way round. */
export type Journey = { id: string; name: string; variants: Variant[]; reverse?: boolean };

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

/** Position along a road. 6 < 6A < 7, 1A < 1B < 2. Junction numbers rise along the road. */
export function junctionPos(label: string): number {
  const m = label.toUpperCase().match(/^(\d{1,2})([A-Z])?$/);
  if (!m) return NaN;
  return Number(m[1]) * 10 + (m[2] ? m[2].charCodeAt(0) - 64 : 0);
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

    const words = wordPart
      .split(",")
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean);

    legs.push({ road, from, to, dir, words });
  });
  if (!legs.length && !errors.length) errors.push("No stretches yet. Add one line per road.");
  return { legs, errors };
}

export function describeLeg(leg: Leg): string {
  const range = leg.from !== null ? (leg.from === leg.to ? ` J${leg.from}` : ` J${leg.from}-J${leg.to}`) : "";
  const words = leg.words.length ? ` @ ${leg.words.join(", ")}` : "";
  return `${leg.road}${range}${leg.dir ? ` ${leg.dir}` : ""}${words}`;
}

/* ---------- reading an event ---------- */

type Reading = {
  event: RoadEvent;
  dir: Dir | null;
  /** First and last junction the event touches, as positions. Null when the text names none. */
  span: [number, number] | null;
  slip: boolean;
  /** A service road beside the motorway: its closure never shuts the motorway itself. */
  service: boolean;
  hay: string;
};

function eventDir(raw: string): Dir | null {
  let s = raw.toLowerCase();
  if (/\b(both|all)\s+(directions|carriageways)\b|\beither direction\b/.test(s)) return null;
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

function read(event: RoadEvent): Reading {
  const raw = event.raw ?? event.where;
  // The live feed's title is exact ("M25 J6 clockwise access"); its location line can name a wider stretch.
  const head = event.head || raw;
  const slip = /\b(slip|slips|sliproad|entry|exit|access|link road)\b/i.test(head);
  const service = /\bservice\s+road\b/i.test(head);
  const headPos = slip ? eventJunctions(head, event.road) : [];
  const pos = headPos.length ? headPos : eventJunctions(raw, event.road);
  return {
    event,
    dir: eventDir(raw),
    span: pos.length ? [Math.min(...pos), Math.max(...pos)] : null,
    slip,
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

function matchLeg(r: Reading, leg: Leg, reverse: boolean): Match {
  if (r.event.road !== leg.road) return "no";
  if (r.service) return "no";
  const legDir = reverse ? flipDir(leg.dir) : leg.dir;
  if (legDir && r.dir && r.dir !== legDir) return "no";

  const wordHit = () => leg.words.some((w) => wordIn(r.hay, w));
  const hasRange = leg.from !== null && leg.to !== null;

  if (!hasRange) {
    if (!leg.words.length) return "yes";
    return wordHit() ? "yes" : "no";
  }

  const a = junctionPos(leg.from as string);
  const b = junctionPos(leg.to as string);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);

  if (!r.span) {
    if (leg.words.length && wordHit()) return "yes";
    return "unplaced";
  }
  const [from, to] = r.span;
  if (from === to) {
    if (from < lo || from > hi) return "no";
    // A slip road shut at a junction the route only passes is no reason to change. At the ends it is.
    if (r.slip && from > lo && from < hi) return "no";
    return "yes";
  }
  return to > lo && from < hi ? "yes" : "no";
}

export type Options = {
  /** Drive the route the other way round: every direction is flipped. */
  reverse: boolean;
  /** Plain delays also count as a reason to change route. Closures and accidents always do. */
  delaysSerious: boolean;
  /** Keep events whose position on the road cannot be read, marked with a ?. */
  showUnplaced: boolean;
  /** List only events that are a reason to change route. Unplaced ones stay when they would be serious. */
  onlySerious?: boolean;
  nowMs: number;
};

export type Hit = { event: RoadEvent; placed: boolean; serious: boolean };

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
 * A planned closure that has not started is ignored until it is two hours away.
 */
export function isSerious(event: RoadEvent, opt: Pick<Options, "delaysSerious" | "nowMs">): boolean {
  if (event.endMs !== undefined && event.endMs <= opt.nowMs) return false;
  if (event.startMs !== undefined && event.startMs - opt.nowMs > 2 * 3_600_000) return false;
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

export function evaluate(variants: Variant[], events: RoadEvent[], opt: Options): Report {
  const readings = events.map(read);
  const onAny = new Set<string>();

  const reports: VariantReport[] = variants.map((variant) => {
    const { legs, errors } = parseLegs(variant.text);
    const hits: Hit[] = [];
    for (const r of readings) {
      let best: Match = "no";
      for (const leg of legs) {
        const m = matchLeg(r, leg, opt.reverse);
        if (m === "yes") {
          best = "yes";
          break;
        }
        if (m === "unplaced") best = "unplaced";
      }
      if (best === "no") continue;
      if (best === "unplaced" && !opt.showUnplaced) continue;
      onAny.add(r.event.id);
      if (opt.onlySerious && !isSerious(r.event, opt)) continue;
      // An event whose place is unknown is shown with a ? but never switches the route by itself.
      const placed = best === "yes";
      hits.push({ event: r.event, placed, serious: placed && isSerious(r.event, opt) });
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

function hitLine(h: Hit, fit: (s: string) => string): PanelLine {
  const e = h.event;
  const place = placeOf(e);
  return {
    road: upper(e.road, 7),
    text: upper(e.severity === "Planned" ? "PLANNED" : e.kind, 11),
    where: fit(panelPlace(place, h.placed)),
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
      where: fit(why ? `${why.event.road} ${placeOf(why.event)}${more}` : "SEE PHONE"),
    });
  } else if (report.pick > 0) {
    const why = first.serious[0];
    const more = first.serious.length > 1 ? ` +${first.serious.length - 1}` : "";
    out.push({
      road: "USE",
      text: upper(picked.variant.name, 11) || "ALT",
      where: fit(why ? `${why.event.road} ${placeOf(why.event)}${more}` : "MAIN ROUTE HIT"),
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

/** Add a road as a new line, unless the last line already is that road. */
export function addQuickRoad(text: string, road: string): string {
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  if (lines.length && lines[lines.length - 1].trim().toUpperCase() === road.toUpperCase()) return lines.join("\n");
  return [...lines, road].slice(-12).join("\n");
}

/** Put a direction on the last line. A second tap replaces it, the same tap again takes it off. */
export function addQuickDir(text: string, dir: Dir): string {
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  if (!lines.length) return text;
  const last = lines[lines.length - 1];
  const bare = last.replace(/\s+(ACW|CW|N|S|E|W)\s*$/i, "");
  const had = last.slice(bare.length).trim().toUpperCase();
  lines[lines.length - 1] = had === dir ? bare : `${bare} ${dir}`;
  return lines.join("\n");
}

/** A hidden event stays hidden for one shift, then comes back by itself. */
export const MUTE_MS = 8 * 3_600_000;

/** The ids still hidden at this moment. */
export function liveMutes(muted: Record<string, number>, nowMs: number): Set<string> {
  return new Set(Object.keys(muted).filter((id) => muted[id] > nowMs));
}
