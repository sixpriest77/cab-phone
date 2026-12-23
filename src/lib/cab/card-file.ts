/** Reads the driver card download (.ddd), alone or in a ZIP, on this phone only. Nothing is sent anywhere, and
 *  nothing but the times is taken out of it: no name, card number, truck or place.
 *
 *  Layout: Regulation (EU) 2016/799, Annex 1C, Appendix 7 (3.4, the file) and Appendix 1 (CardDriverActivity,
 *  ActivityChangeInfo). Times on the card are UTC. */
import { type Break, HOUR, MIN, type Shift, newShift } from "./shift-log.ts";

const DAY_MIN = 1440;
/** EF Driver_Activity_Data */
const ACTIVITY = 0x0504;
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
type CardDay = { day: number; minutes: Uint8Array; changes: number; last: boolean; open: boolean };

export type CardRead = {
  shifts: Shift[];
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
    const seconds = ((r[4] << 24) | (r[5] << 16) | (r[6] << 8) | r[7]) >>> 0;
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
    if (seconds && changes) days.push({ day: Math.floor(seconds / 86400), minutes, changes, last: pos === newest, open });
    if (pos === newest) break;
    pos = (pos + length) % size;
  }
  return days;
}

/** The days in one download, or null if it is not from a driver card. */
export function readCard(file: Uint8Array): CardDay[] | null {
  let i = file[0] === 0x76 && file[1] === 0x06 ? 2 : 0;
  const days: CardDay[] = [];
  let found = false;
  // Each block: file id (2), kind (1: 0 and 2 are data, 1 and 3 signatures), length (2), content.
  while (i + 5 <= file.length) {
    const id = (file[i] << 8) | file[i + 1];
    const kind = file[i + 2];
    const length = (file[i + 3] << 8) | file[i + 4];
    if (kind > 3 || i + 5 + length > file.length) break;
    if (id === ACTIVITY && kind % 2 === 0) {
      found = true;
      days.push(...readDays(file.subarray(i + 5, i + 5 + length)));
    }
    i += 5 + length;
  }
  return found ? days : null;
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

export function cardShifts(all: CardDay[]): Omit<CardRead, "bad"> {
  const days = pickDays(all);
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

  const out: Omit<CardRead, "bad"> = { shifts: [], cut: 0, gaps: 0 };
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
    out.shifts.push({ ...s, breaks, drove: { ms: drove, whole: true }, card: true, ...(poa.length ? { poa } : {}) });
  }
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
  const days: CardDay[] = [];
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
      if (got) days.push(...got);
      else bad++;
    }
  }
  return { ...cardShifts(days), bad };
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
