import type { RoadEvent, RoadKind } from "./model.ts";

const EVENTS = "https://nationalhighways.co.uk/trafficsearchapi/events";
const CLOSURES = "https://nationalhighways.co.uk/roadclosureapi/Results";

export type NationalRoadResult = {
  ok: boolean;
  events: RoadEvent[];
  live: boolean;
  closures: boolean;
};

type NhEvent = {
  id?: string;
  road?: string;
  title?: string;
  location?: string;
  reason?: string;
  type?: string;
  isActive?: boolean;
  lanesClosedText?: string;
  timeToClearText?: string;
  direction?: string;
  overallStartTime?: string;
  overallEndTime?: string;
};

type NhClosure = {
  roadnumber?: string;
  direction?: string;
  location?: string;
  scheduledstartdate?: string;
  scheduledstarttime?: string;
  scheduledenddate?: string;
  scheduledendtime?: string;
  closuredetailsincludingdiversions?: string;
};

export function cleanRoads(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const item of list) {
    const road = String(item).trim().toUpperCase().replace(/\s+/g, "");
    if (!/^([AM])\d+(\(M\))?$/.test(road) || out.includes(road)) continue;
    out.push(road);
    if (out.length >= 24) break;
  }
  return out;
}

function clip(raw: string, max: number) {
  const text = raw.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function sameRoad(selected: string, itemRoad: string) {
  return selected.toUpperCase().replace(/\s+/g, "") === itemRoad.toUpperCase().replace(/\s+/g, "");
}

/** Short place line a driver can read: "SB J34–J32". */
export function condensePlace(raw: string, road: string) {
  let text = raw.replace(/\s+/g, " ").trim().replace(/^the\s+/i, "");
  text = text.replace(new RegExp(`\\b${road.replace(/[()]/g, "\\$&")}(?!\\d)`, "ig"), " ");
  // Names in brackets after a junction ("J10 (A3 Wisley)") do not fit on the panel. Keep them only when nothing else is left.
  const unbracketed = text.replace(/\s*\((?:[^()]|\([^()]*\))*\)/g, " ").replace(/\s+/g, " ").trim();
  if (unbracketed) text = unbracketed;
  text = text.replace(/\bjunctions\s+(\d+[A-Z]?)\s*(?:and|to|&|,)\s*(\d+[A-Z]?)\b/gi, "J$1-J$2");
  text = text
    .replace(/\bnorthbound\b/gi, "NB")
    .replace(/\bsouthbound\b/gi, "SB")
    .replace(/\beastbound\b/gi, "EB")
    .replace(/\bwestbound\b/gi, "WB")
    .replace(/\banti-?\s?clockwise\b/gi, "ACW")
    .replace(/\bclockwise\b/gi, "CW")
    .replace(/\bbetween junctions\b/gi, "")
    .replace(/\bjunctions?\s+(?=\d)/gi, "J")
    .replace(/\bJct\.?\s*(\d+[A-Z]?)/gi, "J$1")
    .replace(/\bcarriageway closure\b/gi, "")
    .replace(/\bslip road closure\b/gi, "slip")
    .replace(/\blink road closure\b/gi, "link")
    .replace(/\bexit slip road\b/gi, "exit")
    .replace(/\bentry slip road\b/gi, "entry");
  text = text.replace(/\b(J\d+[A-Z]?)\s+(?:and|to)\s+(J\d+[A-Z]?)\b/gi, "$1–$2");
  text = text.replace(/\bJ\s+J(?=\d)/g, "J");
  text = text.replace(/\bbetween\s+(?=J\d)/gi, "");
  text = text.replace(/\s+/g, " ").replace(/\s+–\s+/g, "–").trim();
  return clip(text || road, 72);
}

function lanesOf(text: string) {
  const match = text.match(/(\d+)\s+of\s+(\d+)\s+lanes?\s+closed/i);
  if (!match) return null;
  return { closed: Number(match[1]), total: Number(match[2]) };
}

function liveKind(item: NhEvent): { kind: RoadKind; severity: string } | null {
  if (item.isActive === false) return null;
  const type = (item.type || "").toLowerCase();
  const reason = item.reason || "";
  const lanes = lanesOf(item.lanesClosedText || "");
  const allClosed = !!lanes && lanes.total > 0 && lanes.closed >= lanes.total;
  if (type === "accident" || /accident|collision/i.test(reason)) return { kind: "ACCIDENT", severity: "Accident" };
  if (type === "abnormaltraffic" || /congestion|delay/i.test(reason)) return { kind: "DELAY", severity: "Congestion" };
  if (type.includes("obstruction")) {
    return allClosed
      ? { kind: "CLOSED", severity: "Obstruction" }
      : { kind: "DELAY", severity: "Obstruction" };
  }
  // Works that run for more than a week show all lanes shut while traffic is moved onto a temporary road.
  const startMs = parseLondonIso(item.overallStartTime);
  const endMs = parseLondonIso(item.overallEndTime);
  if (type === "maintenanceworks" && startMs !== undefined && endMs !== undefined && endMs - startMs > 7 * 86_400_000) {
    return lanes && lanes.closed > 0 ? { kind: "DELAY", severity: "Works" } : null;
  }
  if (allClosed || /carriageway closed|road closed|full closure/i.test(`${item.title} ${item.location} ${item.lanesClosedText}`)) {
    return { kind: "CLOSED", severity: reason || "Closure" };
  }
  if (type === "maintenanceworks") {
    if (lanes && lanes.closed > 0) return { kind: "DELAY", severity: "Works" };
    return null;
  }
  if (lanes && lanes.closed > 0) return { kind: "DELAY", severity: reason || "Delay" };
  return null;
}

const DIR_WORD: Record<string, string> = {
  N: "northbound",
  S: "southbound",
  E: "eastbound",
  W: "westbound",
  CW: "clockwise",
  ACW: "anticlockwise",
};

export function eventsFromLive(roads: string[], items: NhEvent[]): RoadEvent[] {
  const out: RoadEvent[] = [];
  for (const item of items) {
    const road = roads.find((candidate) => sameRoad(candidate, item.road || ""));
    if (!road) continue;
    const mapped = liveKind(item);
    if (!mapped) continue;
    const lanes = lanesOf(item.lanesClosedText || "");
    const where = condensePlace(item.title || item.location || road, road);
    const bits = [item.reason, item.lanesClosedText, item.timeToClearText]
      .map((part) => (part || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    out.push({
      id: `nh-${item.id || `${road}-${where}`}`,
      road,
      closure: mapped.kind === "CLOSED",
      kind: mapped.kind,
      severity: mapped.severity,
      where,
      detail: clip(bits.length ? `NH · ${bits.join(". ")}` : "NH", 240),
      raw: `${item.title || ""} ${item.location || ""} ${DIR_WORD[(item.direction || "").toUpperCase()] || ""}`.replace(/\s+/g, " ").trim(),
      head: (item.title || "").replace(/\s+/g, " ").trim() || undefined,
      src: "NH",
      startMs: parseLondonIso(item.overallStartTime),
      endMs: parseLondonIso(item.overallEndTime),
      lanesClosed: lanes?.closed,
      lanesTotal: lanes?.total,
    });
  }
  return out;
}

function zonedToUtc(y: number, month: number, day: number, hour: number, minute: number) {
  const guess = Date.UTC(y, month - 1, day, hour, minute, 0);
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(guess)).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    parts.hour === "24" ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return new Date(guess - (asUtc - guess));
}

/** The live feed writes London local time as 2026-12-18T21:00:00, with no zone. */
function parseLondonIso(value?: string): number | undefined {
  const m = (value || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return undefined;
  const t = zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime();
  return Number.isFinite(t) ? t : undefined;
}


function parseLondon(date: string, time: string) {
  const day = date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const clock = time.match(/^(\d{1,2}):(\d{2})$/);
  if (!day || !clock) return null;
  return zonedToUtc(Number(day[3]), Number(day[2]), Number(day[1]), Number(clock[1]), Number(clock[2]));
}

function clock(time: string) {
  const match = time.match(/^(\d{1,2}):(\d{2})$/);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : time.trim();
}

/** "Lane 1 closure", "hard shoulder closure": the planned list also has works that leave the road open. */
export function lanesOnlyClosure(location: string): boolean {
  if (/\b(carriageway|road|slips?|roundabout|bridge|fully?|total)\s+clos/i.test(location)) return false;
  return /\b(lanes?\s+\d[\d,&\sand]*|hard shoulder( and lanes?\s+\d+)?|narrow lanes?)\b/i.test(location);
}

export function eventsFromClosures(roads: string[], rows: NhClosure[], now = new Date()): RoadEvent[] {
  const horizon = now.getTime() + 48 * 3_600_000;
  const out: RoadEvent[] = [];
  for (const row of rows) {
    const road = roads.find((candidate) => sameRoad(candidate, row.roadnumber || ""));
    if (!road) continue;
    const start = parseLondon(row.scheduledstartdate || "", row.scheduledstarttime || "");
    const end = parseLondon(row.scheduledenddate || "", row.scheduledendtime || "");
    if (end && end.getTime() <= now.getTime()) continue;
    if (start && start.getTime() > horizon) continue;
    const started = !start || start.getTime() <= now.getTime();
    const location = row.location || road;
    const direction = row.direction || "";
    const raw = direction && !new RegExp(direction.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(location)
      ? `${direction} ${location}`
      : location;
    const place = condensePlace(raw, road);
    const window = `${clock(row.scheduledstarttime || "")}–${clock(row.scheduledendtime || "")}`;
    const where = clip(`${place} · ${window}`, 72);
    const detailBody = (row.closuredetailsincludingdiversions || row.location || "").replace(/\s+/g, " ").trim();
    const lanesOnly = lanesOnlyClosure(location);
    out.push({
      id: `plan-${road}-${row.scheduledstartdate || ""}-${row.scheduledstarttime || ""}-${place}`,
      road,
      closure: !lanesOnly,
      kind: lanesOnly ? "DELAY" : "CLOSED",
      severity: !started ? "Planned" : lanesOnly ? "Works" : "Closure",
      where,
      detail: clip(
        `NH · ${started ? "Closure in force" : "Planned closure"} ${row.scheduledstartdate || ""} ${window}. ${detailBody}`,
        240,
      ),
      raw,
      src: "NH",
      startMs: start?.getTime(),
      endMs: end?.getTime(),
    });
  }
  return out;
}

async function readJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "CabCard/1.0" },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

async function loadLive(): Promise<NhEvent[]> {
  const first = (await readJson(`${EVENTS}?page=1&limit=50`)) as {
    data?: NhEvent[];
    pagination?: { totalPages?: number };
  };
  const rows = Array.isArray(first.data) ? [...first.data] : [];
  const pages = Math.min(12, Math.max(1, Number(first.pagination?.totalPages) || 1));
  if (pages > 1) {
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, index) =>
        readJson(`${EVENTS}?page=${index + 2}&limit=50`).then((body) => {
          const data = (body as { data?: NhEvent[] }).data;
          return Array.isArray(data) ? data : [];
        }),
      ),
    );
    for (const page of rest) rows.push(...page);
  }
  return rows;
}

async function closurePage(roads: string[]): Promise<{ rows: NhClosure[]; more: boolean }> {
  const filter = encodeURIComponent(roads.join(","));
  const body = (await readJson(`${CLOSURES}?filterRoads=${filter}&displayPerPage=200`)) as {
    FilteredSearchResults?: NhClosure[];
    TotalNumberOfResults?: number;
  };
  const rows = Array.isArray(body.FilteredSearchResults) ? body.FilteredSearchResults : [];
  return { rows, more: (Number(body.TotalNumberOfResults) || 0) > rows.length };
}

/** Every planned closure of these roads. When one answer cannot hold them all, each road is asked by itself. */
async function loadClosures(roads: string[]): Promise<NhClosure[]> {
  if (!roads.length) return [];
  const all = await closurePage(roads);
  if (!all.more || roads.length < 2) return all.rows;
  const each = await Promise.all(roads.map((road) => closurePage([road])));
  return each.flatMap((page) => page.rows);
}

/** Server side (the Worker): NH has no CORS, so the browser cannot call it directly. */
export async function loadNationalRoads(input: unknown): Promise<NationalRoadResult> {
  const roads = cleanRoads((input as { roads?: unknown } | null)?.roads);
  if (!roads.length) return { ok: true, events: [], live: true, closures: true };
  const [liveResult, closureResult] = await Promise.allSettled([loadLive(), loadClosures(roads)]);
  const live = liveResult.status === "fulfilled";
  const closures = closureResult.status === "fulfilled";
  const events = [
    ...(live ? eventsFromLive(roads, liveResult.value) : []),
    ...(closures ? eventsFromClosures(roads, closureResult.value) : []),
  ];
  return { ok: live || closures, events, live, closures };
}

/** Browser side: same call shape as the old server function. */
export async function fetchNationalRoads({ data }: { data: { roads?: unknown } }): Promise<NationalRoadResult> {
  const res = await fetch("/api/national", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roads: data?.roads ?? [] }),
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as NationalRoadResult;
}
