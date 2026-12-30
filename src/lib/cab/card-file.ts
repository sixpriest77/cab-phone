/** Reads the driver card download (.ddd), alone or in a ZIP, on this phone only. Nothing is sent anywhere, and
 *  only the times, distances and truck registrations are taken out of it: no name, card number or place.
 *
 *  Layout: Regulation (EU) 2016/799, Annex 1C, Appendix 7 (3.4, the file) and Appendix 1 (CardDriverActivity,
 *  ActivityChangeInfo, CardVehicleRecord, PlaceRecord). Times on the card are UTC, distances are km. */
import { type Break, type CardShift, HOUR, MIN, type CardDrive, type UnitUse, newShift, tidyReg } from "./shift-log.ts";

const DAY_MIN = 1440;
/** Driver_Activity_Data, Vehicles_Used and Places */
const ACTIVITY = 0x0504;
const VEHICLES = 0x0505;
const PLACES = 0x0506;
const REST = 0;
const AVAILABLE = 1;
const DRIVING = 3;
/** Card out and nothing typed in for it. */
const UNKNOWN = 4;
/** A stop this long ends the shift. */
const SHIFT_GAP = 7 * HOUR;
const MIN_BREAK = 15 * MIN;
const MAX_FILE = 5_000_000;

/** One day on the card: what was going on in each minute, in UTC. `last`: the newest day in its file, so it may not be over. */
type CardDay = { day: number; minutes: Uint8Array; changes: number; last: boolean; open: boolean; km: number };
/** One truck, from the first use on a day to the last. */
type CardVehicle = { from: number; to: number; reg: string };
/** The start or end place a driver enters, with the odometer. */
type CardPlace = { at: number; begin: boolean; km: number };
export type CardData = { days: CardDay[]; vehicles: CardVehicle[]; places: CardPlace[] };

export type CardRead = {
  shifts: CardShift[];
  /** Distance by day number (days since 1970, UTC). */
  km: Record<string, number>;
  /** Files that are not a driver card download. */
  bad: number;
  /** Shifts left out: the files do not hold them from start to end. */
  cut: number;
  /** Stretches of 15 min or more inside a shift with the card out. They count as work. */
  gaps: number;
};

/* ---------- the card ---------- */

function readDays(data: Uint8Array): CardDay[] {
  if (data.length < 16) return [];
  const u16 = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
  const newest = u16(data, 2);
  const ring = data.subarray(4);
  const size = ring.length;
  let pos = u16(data, 0);
  if (pos >= size || newest >= size) return [];
  // The day records go round in a ring, so one can start at its end and go on at its beginning.
  const at = (from: number, n: number) => Uint8Array.from({ length: n }, (_, i) => ring[(from + i) % size]);
  const days: CardDay[] = [];
  for (let used = 0; ; ) {
    const length = u16(at(pos, 4), 2);
    if (length < 12 || used + length > size) break;
    used += length;
    const r = at(pos, length);
    const start = seconds(r, 4);
    const minutes = new Uint8Array(DAY_MIN).fill(UNKNOWN);
    let changes = 0;
    let open = false;
    for (let i = 12; i + 1 < length; i += 2) {
      const v = u16(r, i);
      const minute = v & 0x7ff;
      // Unused room is filled with ones or zeros; a zero is real only as the first entry.
      if (minute >= DAY_MIN || (v === 0 && changes)) continue;
      const out = (v & 0x2000) !== 0;
      const typedIn = out && (v & 0x4000) !== 0;
      minutes.fill(out && !typedIn ? UNKNOWN : (v >> 11) & 3, minute);
      open = !out;
      changes++;
    }
    if (start && changes) days.push({ day: Math.floor(start / 86400), minutes, changes, last: pos === newest, open, km: u16(r, 10) });
    if (pos === newest) break;
    pos = (pos + length) % size;
  }
  return days;
}

const u24 = (b: Uint8Array, i: number) => (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
const seconds = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const EMPTY_KM = 0xffffff;

function readVehicles(data: Uint8Array, size: number): CardVehicle[] {
  const out: CardVehicle[] = [];
  for (let i = 2; i + size <= data.length; i += size) {
    const from = seconds(data, i + 6) * 1000;
    const to = seconds(data, i + 10) * 1000;
    // Country, code page, then 13 letters.
    const reg = tidyReg(String.fromCharCode(...data.subarray(i + 16, i + 29)));
    if (from && to >= from && reg) out.push({ from, to: to + MIN, reg });
  }
  return out;
}

function readPlaces(data: Uint8Array, start: number, size: number): CardPlace[] {
  const out: CardPlace[] = [];
  for (let i = start; i + size <= data.length; i += size) {
    const at = seconds(data, i) * 1000;
    const km = u24(data, i + 7);
    if (at && km && km !== EMPTY_KM && data[i + 4] < 6) out.push({ at, begin: data[i + 4] % 2 === 0, km });
  }
  return out;
}

/** What one download holds, or null if it is not from a driver card. */
export function readCard(file: Uint8Array): CardData | null {
  let i = file[0] === 0x76 && file[1] === 0x06 ? 2 : 0;
  const out: CardData = { days: [], vehicles: [], places: [] };
  let found = false;
  // Each block: file id (2), kind (1: 0 and 2 are data, 1 and 3 signatures), length (2), content.
  while (i + 5 <= file.length) {
    const id = (file[i] << 8) | file[i + 1];
    const kind = file[i + 2];
    const length = (file[i + 3] << 8) | file[i + 4];
    if (kind > 3 || i + 5 + length > file.length) break;
    if (kind % 2 === 0) {
      const data = file.subarray(i + 5, i + 5 + length);
      if (id === ACTIVITY) {
        found = true;
        out.days.push(...readDays(data));
      } else if (id === VEHICLES) out.vehicles.push(...readVehicles(data, kind ? 48 : 31));
      else if (id === PLACES) out.places.push(...(kind ? readPlaces(data, 2, 21) : readPlaces(data, 1, 10)));
    }
    i += 5 + length;
  }
  return found ? out : null;
}

/* ---------- days to shifts ---------- */

type Piece = { from: number; to: number; kind: number };

/** The same day can be in several files: a finished one goes before one that was still running, then the fuller one. */
function pickDays(all: CardDay[]): CardDay[] {
  const best = new Map<number, CardDay>();
  for (const d of all) {
    const had = best.get(d.day);
    if (!had || (had.last && !d.last) || (had.last === d.last && d.changes > had.changes)) best.set(d.day, d);
  }
  return [...best.values()].sort((a, b) => a.day - b.day);
}

/** The odometer at the start or end of a shift, if the driver entered the place there. */
function odometer(places: CardPlace[], at: number, begin: boolean): number | null {
  const near = places.filter((p) => p.begin === begin && Math.abs(p.at - at) <= 30 * MIN);
  return near.length ? near.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a)).km : null;
}

/** Driving stretches. A stop under 15 minutes does not cut one in two; moves under 5 minutes are left out. */
function drivesIn(pieces: Piece[]): CardDrive[] {
  const out: CardDrive[] = [];
  for (const p of pieces) {
    if (p.kind !== DRIVING) continue;
    const last = out[out.length - 1];
    if (last && p.from - last.to < MIN_BREAK) {
      last.to = p.to;
      last.ms += p.to - p.from;
    } else out.push({ from: p.from, to: p.to, ms: p.to - p.from });
  }
  return out.filter((d) => d.ms >= 5 * MIN);
}

function unitsIn(vehicles: CardVehicle[], from: number, to: number): UnitUse[] {
  const out: UnitUse[] = [];
  for (const v of vehicles.filter((x) => x.from < to && x.to > from).sort((a, b) => a.from - b.from))
    if (out[out.length - 1]?.reg !== v.reg) out.push({ at: Math.max(from, v.from), reg: v.reg });
  return out;
}

export function cardShifts(all: CardData): Omit<CardRead, "bad"> {
  const days = pickDays(all.days);
  const pieces: Piece[] = [];
  /** Moments the record starts or stops in the middle of something. */
  const edges = new Set<number>();
  days.forEach((d, n) => {
    const start = d.day * DAY_MIN * MIN;
    const before = days[n - 1];
    if (before?.day !== d.day - 1) {
      edges.add(start);
      if (before) {
        const end = (before.day + 1) * DAY_MIN * MIN;
        edges.add(end);
        pieces.push({ from: end, to: start, kind: UNKNOWN });
      }
    }
    const minutes = d.minutes;
    // The card was read while something was still going on: how long it lasted is not known.
    let stop = DAY_MIN;
    if (d.last && d.open) while (stop > 0 && minutes[stop - 1] === minutes[DAY_MIN - 1]) stop--;
    if (stop < DAY_MIN && minutes[DAY_MIN - 1] !== REST) edges.add(start + stop * MIN);
    else stop = DAY_MIN;
    for (let a = 0; a < DAY_MIN; ) {
      const kind = a < stop ? minutes[a] : UNKNOWN;
      let b = a + 1;
      while (b < DAY_MIN && (b < stop ? minutes[b] : UNKNOWN) === kind) b++;
      const last = pieces[pieces.length - 1];
      if (last && last.kind === kind) last.to = start + b * MIN;
      else pieces.push({ from: start + a * MIN, to: start + b * MIN, kind });
      a = b;
    }
  });
  if (days.length) edges.add((days[days.length - 1].day + 1) * DAY_MIN * MIN);

  // Cut into shifts where nothing was done for 7 hours or more.
  const busy = (p: Piece) => p.kind !== REST && p.kind !== UNKNOWN;
  const groups: Piece[][] = [];
  let end = -Infinity;
  for (const p of pieces) {
    if (busy(p)) {
      if (p.from - end >= SHIFT_GAP) groups.push([]);
      groups[groups.length - 1].push(p);
      end = p.to;
    } else if (groups.length) groups[groups.length - 1].push(p);
  }

  const out: Omit<CardRead, "bad"> = { shifts: [], km: {}, cut: 0, gaps: 0 };
  const seen = days.length ? days[days.length - 1].day : 0;
  const byDay = new Map(days.map((d) => [d.day, d]));
  for (const d of days) out.km[d.day] = d.km;
  /** Minutes driven by day, in one shift. */
  const drivenIn = (g: Piece[]) => {
    const sum = new Map<number, number>();
    for (const p of g)
      if (p.kind === DRIVING)
        for (let a = p.from; a < p.to; ) {
          const day = Math.floor(a / (DAY_MIN * MIN));
          const b = Math.min(p.to, (day + 1) * DAY_MIN * MIN);
          sum.set(day, (sum.get(day) ?? 0) + (b - a) / MIN);
          a = b;
        }
    return sum;
  };
  for (const g of groups) {
    while (!busy(g[g.length - 1])) g.pop();
    const s = newShift(g[0].from, g[g.length - 1].to);
    if (edges.has(s.start) || edges.has(s.end as number)) {
      out.cut++;
      continue;
    }
    let drove = 0;
    const poa: [number, number][] = [];
    const breaks: Break[] = [];
    for (const p of g) {
      if (p.kind === DRIVING) drove += p.to - p.from;
      else if (p.kind === AVAILABLE) poa.push([p.from, p.to]);
      else if (p.kind === REST && p.to - p.from >= MIN_BREAK) breaks.push({ from: p.from, to: p.to, drove: { ms: drove, whole: true } });
      else if (p.kind === UNKNOWN && p.to - p.from >= MIN_BREAK) out.gaps++;
    }
    const units = unitsIn(all.vehicles, s.start, s.end as number);
    // The card keeps the distance by day, and a night shift shares its days with its neighbours. The odometer entered
    // with the start and end place settles it; without that, the day is shared out by the time driven.
    let km = 0;
    let about = false;
    for (const [day, minutes] of drivenIn(g)) {
      const d = byDay.get(day);
      const whole = d ? d.minutes.reduce((n, k) => n + (k === DRIVING ? 1 : 0), 0) : 0;
      if (d && whole) km += (d.km * minutes) / whole;
      if (minutes !== whole) about = true;
    }
    if (about && units.length === 1) {
      const a = odometer(all.places, s.start, true);
      const b = odometer(all.places, s.end as number, false);
      if (a !== null && b !== null && b >= a && Math.abs(b - a - km) <= Math.max(60, km)) {
        km = b - a;
        about = false;
      }
    }
    out.shifts.push({
      ...s,
      breaks,
      drove: { ms: drove, whole: true },
      drives: drivesIn(g),
      seen,
      km: Math.round(km),
      ...(about ? { about: true } : {}),
      ...(units.length ? { units } : {}),
      ...(poa.length ? { poa } : {}),
    });
  }
  // The driver types the rest of the last shift into the tacho only when the next one starts.
  const last = out.shifts[out.shifts.length - 1];
  if (last && last.end === end) last.waits = true;
  return out;
}

/* ---------- files ---------- */

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_FILE) {
      await reader.cancel();
      throw new Error("too big");
    }
    parts.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** The files in a ZIP. One that cannot be unpacked comes back as null. */
async function unzip(zip: Uint8Array<ArrayBuffer>): Promise<(Uint8Array | null)[]> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.length);
  let end = zip.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return [null];
  const out: (Uint8Array | null)[] = [];
  let i = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0 && i + 46 <= zip.length && v.getUint32(i, true) === 0x02014b50; n--) {
    const method = v.getUint16(i + 10, true);
    const packed = v.getUint32(i + 20, true);
    const size = v.getUint32(i + 24, true);
    const at = v.getUint32(i + 42, true);
    i += 46 + v.getUint16(i + 28, true) + v.getUint16(i + 30, true) + v.getUint16(i + 32, true);
    if (!size) continue; // a folder
    try {
      const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
      const data = zip.subarray(from, from + packed);
      out.push(method === 0 ? data : method === 8 ? await inflate(data) : null);
    } catch {
      out.push(null);
    }
  }
  return out;
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;

/** Reads the chosen files together: each day counts once, however many files it is in. */
export async function readCardFiles(files: Blob[]): Promise<CardRead> {
  const all: CardData = { days: [], vehicles: [], places: [] };
  let bad = 0;
  for (const f of files) {
    let inside: (Uint8Array | null)[];
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      inside = isZip(bytes) ? await unzip(bytes) : [bytes];
    } catch {
      inside = [null];
    }
    for (const b of inside) {
      const got = b && readCard(b);
      if (got) {
        all.days.push(...got.days);
        all.vehicles.push(...got.vehicles);
        all.places.push(...got.places);
      } else bad++;
    }
  }
  return { ...cardShifts(all), bad };
}

/* ---------- from the Share list ---------- */

/** public/sw.js puts shared files here. Same names there. */
const SHARED = "shared-card";

/** Takes over the files another app shared with this one, and forgets them. null: none. */
export async function takeShared(): Promise<Blob[] | null> {
  if (!new URLSearchParams(location.search).has(SHARED)) return null;
  history.replaceState(null, "", "/");
  try {
    const cache = await caches.open(SHARED);
    const files = await Promise.all((await cache.keys()).map(async (k) => (await cache.match(k))!.blob()));
    await caches.delete(SHARED);
    return files;
  } catch {
    return [];
  }
}
