/** CrowPanel 5.79" — 272×792 px, 0.1755 mm pitch. C&U reg. 10: feet/inches ≥ 40 mm. */
export const PANEL = {
  pxW: 792,
  pxH: 272,
  pitchMm: 0.1755,
} as const;

export const MIN_FIGURE_MM = 40;
export const FIGURE_PX = Math.ceil(MIN_FIGURE_MM / PANEL.pitchMm);

export type Height = {
  feet: number;
  inches: number;
  imperial: string;
  metres: string;
  deltaMm: number;
  mm: number;
  over3m: boolean;
  metricOk: boolean;
  figureMm: number;
};

export function heightFrom(feet: number, inches: number): Height {
  const totalIn = feet * 12 + inches;
  const mm = totalIn * 25.4;
  const shown = Math.round(mm / 10) / 100;
  const deltaMm = Math.abs(shown * 1000 - mm);
  return {
    feet,
    inches,
    imperial: `${feet}'${inches}"`,
    metres: shown.toFixed(2),
    deltaMm: Math.round(deltaMm),
    mm,
    over3m: mm > 3000,
    metricOk: deltaMm <= 50,
    figureMm: Math.round(FIGURE_PX * PANEL.pitchMm * 10) / 10,
  };
}

export type RoadKind = "ACCIDENT" | "CLOSED" | "DELAY";

export type RoadEvent = {
  id: string;
  road: string;
  closure: boolean;
  kind: RoadKind;
  severity: string;
  where: string;
  detail: string;
  /** Original location text from the feed. Used only to place the event on a route. */
  raw?: string;
  /** The feed's own title for the event, before it is condensed. */
  head?: string;
  /** Start and end of a planned closure, in ms since 1970. */
  startMs?: number;
  endMs?: number;
  /** Which feed it came from. */
  src?: "NH" | "TfL";
  /** Lanes shut out of the lanes the carriageway has, when the feed says. */
  lanesClosed?: number;
  lanesTotal?: number;
  /** For the phone's picture: what it is, where, how far from the start, and the notice in its own words. */
  about?: { what: string; place: string; miles: number; text: string };
};

type TflDisruption = {
  id?: string;
  severity?: string;
  category?: string;
  subCategory?: string;
  comments?: string;
  currentUpdate?: string;
  location?: string;
  hasClosures?: boolean;
  corridorIds?: string[];
  startDateTime?: string;
  endDateTime?: string;
  streets?: { name?: string; directions?: string | string[] }[];
};

function roadPattern(road: string): RegExp | null {
  const raw = road.trim().toUpperCase().replace(/\s+/g, "");
  const m = raw.match(/^([AM])(\d+)(\(M\))?$/);
  if (!m) return null;
  const token = `${m[1]}${m[2]}${m[3] ? "\\(M\\)" : ""}`;
  return new RegExp(`(?:^|[^A-Z0-9])${token}(?!\\d)`, "i");
}

function tidy(raw: string) {
  return raw.replace(/\[[^\]]+\]/g, " ").replace(/\s+/g, " ").trim();
}

function tidyPlace(raw: string) {
  let text = tidy(raw).replace(/\(\s*[A-Z]{1,2}\d[0-9A-Z]*\s*\)/gi, " ");
  const borough = text.match(/\(([^)]+)\)\s*$/);
  text = text.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (borough && text && text.length < 32) text = `${text}, ${borough[1].trim()}`;
  return text.replace(/\s+/g, " ").trim();
}

function isPlace(text: string) {
  const t = text.trim().replace(/^the\s+/i, "");
  return /^[A-Z]/.test(t) && !/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b|^(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d/.test(t);
}

function placeOnly(text: string) {
  return tidy(text.replace(/\s+[-\u2013\u2014]\s.*$/, ""));
}

function whereOf(item: TflDisruption, road: string) {
  const comments = `${item.comments ?? ""} ${item.currentUpdate ?? ""}`;
  const from = comments.match(/from\s+(.{3,42}?)\s+to\s+([^.]{3,36})/i);
  const between = comments.match(/between\s+([^.]{3,56})/i);
  const junction = comments.match(/junction (?:of|with)\s+([^.]{3,48})/i);
  // "from" is often a date or a time, and what follows " - " is about the works, not the place.
  if (from && isPlace(from[1])) return placeOnly(`${from[1]} to ${from[2]}`);
  if (between && isPlace(between[1])) return placeOnly(between[1]);
  if (junction && isPlace(junction[1])) return placeOnly(`Jct ${junction[1]}`);
  return tidyPlace(item.location || "") || road;
}

/** Some lanes shut, not the road. "Hall Lane closed" is a street, so a bare "Lane closed" does not count. */
const LANES_SHUT =
  /(?:\b(?:[Bb]us|[Cc]ycle|[Nn]earside|[Oo]ffside) lanes?|\b[Ll]anes? (?:one|two|three|four|\d)\b|\b(?:[Oo]ne|[Tt]wo|[Tt]hree) (?:of (?:the )?\w+ )?lanes?\b)(?:(?!\b(?:and|with|while|but|when)\b)[^.;]){0,120}?\b(?:closures?|closed)\b|(?<![A-Z][\w']*\s)\b[Ll]ane closures?\b/g;

function kindOf(item: TflDisruption): RoadKind {
  const blob = `${item.category ?? ""} ${item.subCategory ?? ""} ${item.comments ?? ""}`;
  if (/collision|accident/i.test(blob)) return "ACCIDENT";
  if (item.hasClosures) return "CLOSED";
  // "Lane one (of two) is closed" or "bus lane closure" is not a closed road. In doubt it stays CLOSED.
  const rest = blob.replace(LANES_SHUT, " ");
  if (/closure|closed/i.test(rest)) return "CLOSED";
  return "DELAY";
}

/** Accidents first, then a live closure, then a planned closure, then a delay. */
export function roadRank(event: RoadEvent): number {
  if (event.kind === "ACCIDENT") return 0;
  if (event.kind === "CLOSED" && event.severity !== "Planned") return 1;
  if (event.kind === "CLOSED") return 2;
  if (event.severity === "Congestion" || event.severity === "Obstruction") return 3;
  return 4;
}

function eventKey(event: RoadEvent) {
  return `${event.road}|${event.where.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
}

/** Collapse the same place and keep the more serious report. The caller cuts the list to size
 *  after the route filter, so a far-away closure never pushes out one on the route. */
export function mergeRoadEvents(groups: RoadEvent[][]): RoadEvent[] {
  const best = new Map<string, RoadEvent>();
  for (const event of groups.flat()) {
    const key = eventKey(event);
    const prev = best.get(key);
    if (!prev || roadRank(event) < roadRank(prev)) best.set(key, event);
  }
  return [...best.values()].sort((a, b) => roadRank(a) - roadRank(b) || a.road.localeCompare(b.road));
}

function streetText(item: TflDisruption) {
  const parts: string[] = [];
  for (const street of item.streets ?? []) {
    if (street.name) parts.push(street.name);
    const dirs = street.directions;
    if (typeof dirs === "string") parts.push(dirs);
    else if (Array.isArray(dirs)) parts.push(...dirs);
  }
  return parts.join(" ");
}

function stamp(value?: string) {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

export function matchRoads(roads: string[], items: TflDisruption[]): RoadEvent[] {
  const out: RoadEvent[] = [];
  for (const road of roads) {
    const re = roadPattern(road);
    if (!re) continue;
    const name = road.toUpperCase();
    for (const item of items) {
      const blob = `${item.location ?? ""} ${item.comments ?? ""} ${item.currentUpdate ?? ""} ${(item.corridorIds ?? []).join(" ")}`;
      // TfL names the roads an event is on. Use that when it is a road number, so a closure that only
      // mentions the A406 in its text is not filed under the A406.
      const corridors = (item.corridorIds ?? [])
        .map((id) => id.toUpperCase().replace(/\s+/g, ""))
        .filter((id) => /^[AM]\d+(\(M\))?$/.test(id));
      if (corridors.length ? !corridors.includes(name) : !re.test(blob)) continue;
      const kind = kindOf(item);
      out.push({
        id: `${road}-${item.id ?? blob.slice(0, 24)}`,
        road: name,
        closure: kind === "CLOSED",
        kind,
        severity: item.severity || item.subCategory || item.category || "EVENT",
        where: whereOf(item, name),
        detail: clipDetail(item.currentUpdate || item.comments || ""),
        raw: `${item.location ?? ""} ${streetText(item)}`.replace(/\s+/g, " ").trim() || tidy(item.comments ?? ""),
        src: "TfL",
        startMs: stamp(item.startDateTime),
        endMs: stamp(item.endDateTime),
      });
    }
  }
  out.sort((a, b) => roadRank(a) - roadRank(b));
  return out;
}

function clipDetail(raw: string) {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return "TfL";
  const body = text.length > 220 ? `${text.slice(0, 219)}…` : text;
  return `TfL · ${body}`;
}

export type PanelLine = { road: string; text: string; where: string };

/** The panel shows height and trailer only, so it never turns pages by itself. No page and no height in it: nothing is redrawn. */
export const NO_TURNS = JSON.stringify({ rotOn: 0, rotMain: 10, rotRoad: 3, rotWeather: 3 });

/** The light in the panel's case. */
export type Light = { on: boolean; r: number; g: number; b: number; br: number };
/** rgb goes to the LEDs, show is how the phone paints the button. */
export const LIGHT_COLOURS: { name: string; rgb: [number, number, number]; show: string }[] = [
  { name: "Warm", rgb: [255, 150, 40], show: "#ffc27a" },
  { name: "White", rgb: [255, 255, 255], show: "#ffffff" },
  { name: "Amber", rgb: [255, 90, 0], show: "#ff8a00" },
  { name: "Red", rgb: [255, 0, 0], show: "#ff3b30" },
  { name: "Green", rgb: [0, 255, 40], show: "#3ddc5b" },
  { name: "Blue", rgb: [0, 60, 255], show: "#3f7bff" },
  { name: "Purple", rgb: [150, 0, 255], show: "#b25cff" },
];
/** From this firmware on, the panel can switch the light in its case. */
export const FW_LIGHT = "3.10.0";
/** Shows a truck lower than 13 feet from this version on. */
export const FW_LOW = "3.13.0";
/** Shown until the panel says what its light does. */
export const LIGHT_START: Light = { on: false, r: 255, g: 150, b: 40, br: 60 };
/** The light as the panel reports it. Null from a panel without one in its software. */
export function lightFrom(msg: object): Light | null {
  const m = msg as Record<string, unknown>;
  if (typeof m.ledOn !== "number") return null;
  const n = (v: unknown, most: number, or: number) => (typeof v === "number" ? Math.min(most, Math.max(0, Math.round(v))) : or);
  return { on: m.ledOn === 1, r: n(m.ledR, 255, 255), g: n(m.ledG, 255, 150), b: n(m.ledB, 255, 40), br: n(m.ledBr, 100, 60) };
}
/** All of it every time: a newer message takes the place of one still waiting. The panel does not redraw for it. */
export const lightBody = (l: Light) => JSON.stringify({ led: { on: l.on ? 1 : 0, r: l.r, g: l.g, b: l.b, br: l.br } });

/** Calls the panel to a page. With "tap" the panel (fw 3.9.6+) shows it even if it is the page asked for last. */
export function pageBody(page: 0 | 1 | 2): string {
  return JSON.stringify({ page, tap: 1 });
}

/** The Send message: height and trailer together, nothing else. */
export function heightBody(h: { feet: number; inches: number; trailer: string; fromList: boolean }): string {
  return JSON.stringify({ feet: h.feet, inches: h.inches, trailer: h.trailer, fromList: h.fromList ? 1 : 0 });
}

export const NORDIC_UART = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
export const NORDIC_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
export const NORDIC_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";





/** True when the panel firmware version (e.g. "3.6.2") is at least the given one. Empty or odd text = false. */
export function fwAtLeast(fw: string, min: string): boolean {
  const a = fw.split(".").map((n) => parseInt(n, 10));
  const b = min.split(".").map((n) => parseInt(n, 10));
  if (!fw || a.some((n) => Number.isNaN(n))) return false;
  for (let i = 0; i < b.length; i++) {
    const x = a[i] ?? 0;
    if (x !== b[i]) return x > b[i];
  }
  return true;
}

/** From this firmware on, the panel queues messages that arrive while it draws, instead of dropping them. */
export const FW_QUEUES = "3.9.0";
