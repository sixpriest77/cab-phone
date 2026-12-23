/** Working time log: shifts, breaks and the trailers sent. Kept on this phone only.
 *
 *  Everything is worked out from saved moments (epoch ms), never from a running counter, so it is right
 *  again after the app was closed, over midnight and through a clock change.
 *
 *  Rules, from GOV.UK "Drivers' hours and tachographs: goods vehicles" (section 1 and annex 2)
 *  and the Road Transport (Working Time) Regulations 2005. Driving time is what the driver reads off the tacho. */

/** Driving time read off the tacho when the break or the end of the shift came: since the last break that
 *  counts, or of the whole shift, whichever the tacho shows. */
export type Drove = { ms: number; whole: boolean };
export type Break = { from: number; to: number | null; drove?: Drove };
export type Shift = {
  id: string;
  start: number;
  end: number | null;
  plan: number | null;
  breaks: Break[];
  note: string;
  drove?: Drove;
  /** Read from the driver card, and not changed by hand since. */
  card?: boolean;
  /** Periods of availability on the card: neither work nor break. */
  poa?: [number, number][];
};
/** A height that went out with Send. It belongs to the shift it falls in, whatever is corrected later. */
export type SentHeight = { at: number; trailer: string; feet: number; inches: number };
export type Log = { shifts: Shift[]; sends: SentHeight[] };

export const LOG_KEY = "cab-shifts-v1";
export const EMPTY_LOG: Log = { shifts: [], sends: [] };

export const MIN = 60_000;
export const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MIN_BREAK = 15 * MIN;
const MAX_SENDS = 5000;
export const WEEK_MAX = 60 * HOUR;
export const AVERAGE_MAX = 48 * HOUR;
export const SHORT_RESTS_MAX = 3;
export const DRIVE_MAX = 4.5 * HOUR;
export const DAY_DRIVE = 9 * HOUR;
export const LONG_DAY_DRIVE = 10 * HOUR;
export const WEEK_DRIVE = 56 * HOUR;
export const TWO_WEEKS_DRIVE = 90 * HOUR;

/* ---------- time ---------- */

/** Starts count from the minute begun, ends from the minute finished: a break is never shown longer than it was. */
export const floorMin = (t: number) => Math.floor(t / MIN) * MIN;
export const ceilMin = (t: number) => Math.ceil(t / MIN) * MIN;

const two = (n: number) => String(n).padStart(2, "0");

export function clock(t: number): string {
  const d = new Date(t);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 6:10 */
export function span(ms: number): string {
  const m = Math.max(0, Math.floor(ms / MIN));
  return `${Math.floor(m / 60)}:${two(m % 60)}`;
}

function atClock(day: number, hhmm: string, addDays = 0): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const d = new Date(day);
  d.setDate(d.getDate() + addDays);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return d.getTime();
}

/** The first time the clock shows hhmm at or after `ref`. In the autumn hour that comes twice, the second one counts too. */
export function nextClock(ref: number, hhmm: string): number | null {
  for (const add of [0, 1]) {
    const t = atClock(ref, hhmm, add);
    if (t === null) return null;
    if (t >= ref) return t;
    if (t + HOUR >= ref && clock(t + HOUR) === clock(t)) return t + HOUR;
  }
  return null;
}

/** The time the clock showed hhmm that is nearest to `ref`. */
export function nearClock(ref: number, hhmm: string): number | null {
  const all = [-1, 0, 1].map((add) => atClock(ref, hhmm, add));
  if (all[0] === null) return null;
  return (all as number[]).reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a));
}

export function dayStart(t: number, addDays = 0): number {
  const d = new Date(t);
  d.setDate(d.getDate() + addDays);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A week runs from Monday 00:00 to Sunday 24:00. */
export function weekStart(t: number, addWeeks = 0): number {
  const d = new Date(t);
  return dayStart(t, -((d.getDay() + 6) % 7) + addWeeks * 7);
}

/* ---------- sums ---------- */

const overlap = (a: number, b: number, from: number, to: number) => Math.max(0, Math.min(b, to) - Math.max(a, from));

/** Breaks that count: 15 minutes or more. */
export function goodBreaks(s: Shift, now: number): { from: number; to: number }[] {
  return s.breaks.map((b) => ({ from: b.from, to: b.to ?? s.end ?? Math.max(b.from, now) })).filter((b) => b.to - b.from >= MIN_BREAK);
}

export function breakTime(s: Shift, now: number): number {
  return goodBreaks(s, now).reduce((sum, b) => sum + b.to - b.from, 0);
}

/** Working time between two moments. Everything in the shift counts except breaks of 15 minutes or more
 *  and the periods of availability read from the card. */
export function worked(s: Shift, now: number, from = -Infinity, to = Infinity): number {
  const end = s.end ?? Math.max(s.start, now);
  const off = [...goodBreaks(s, now).map((b) => [b.from, b.to]), ...(s.poa ?? [])];
  return overlap(s.start, end, from, to) - off.reduce((sum, [a, b]) => sum + overlap(a, b, from, to), 0);
}

export function weekWorked(log: Log, monday: number, now: number): number {
  const next = weekStart(monday, 1);
  return log.shifts.reduce((sum, s) => sum + worked(s, now, monday, next), 0);
}

/** Average over the last full weeks in the log, 17 at most. A week without a shift is left out (it may be
 *  leave, which counts as 48 h), and so is the first week if the log began after its Monday. */
export function average(log: Log, now: number): { ms: number; weeks: number } | null {
  if (!log.shifts.length) return null;
  const first = log.shifts[0].start;
  const began = weekStart(first);
  const sums: number[] = [];
  for (let k = 1; k <= 17; k++) {
    const monday = weekStart(now, -k);
    if (monday < began || (monday === began && first >= dayStart(monday, 1))) break;
    const ms = weekWorked(log, monday, now);
    if (ms > 0) sums.push(ms);
  }
  return sums.length ? { ms: sums.reduce((a, b) => a + b, 0) / sums.length, weeks: sums.length } : null;
}

/** Daily rests under 11 h since the last weekly rest (24 h or more). The rest has to fit in the 24 h from the
 *  start of the shift, so a shift over 13 h makes it a short one as well. */
export function shortRests(log: Log, now: number): number {
  let n = 0;
  log.shifts.forEach((s, i) => {
    const next = log.shifts[i + 1];
    const end = s.end ?? now;
    const rest = (next ? next.start : now) - end;
    if (s.end !== null && rest >= DAY) n = 0;
    else if (end - s.start > 13 * HOUR || (next && rest < 11 * HOUR)) n++;
  });
  return n;
}

export function restAfter(log: Log, s: Shift): number | null {
  const next = log.shifts[log.shifts.findIndex((x) => x.id === s.id) + 1];
  return next && s.end !== null ? next.start - s.end : null;
}

/* ---------- driving ---------- */

export type Driving = {
  /** Driven in the shift, as of `at`. null: nothing was typed in. */
  total: number | null;
  at: number;
  /** A stretch was not typed in, so the total can be too low. */
  gap: boolean;
  /** The earliest moment 4.5 h of driving can be full, if the driver drove without a stop. null: not known. */
  limit: number | null;
  /** What the running or last break still needs to start the 4.5 h again: 45 min, or 30 after one of 15. */
  need: number;
  /** Driving time by the break or end it was typed in for. */
  parts: { at: number; ms: number }[];
  problem: string;
};

/** Adds up the readings. 4.5 h starts again after a 45 min break, or one of 15 and then one of 30. */
export function driving(s: Shift, now: number): Driving {
  const out: Driving = { total: null, at: s.start, gap: false, limit: null, need: 45 * MIN, parts: [], problem: "" };
  let total = 0;
  // Driven since the 4.5 h last started again, and from when it can grow. null: not known.
  let since: number | null = 0;
  let from = s.start;
  let base = 0;
  let split = false;
  let pause = 0;
  let restPause = 0;
  const read = (d: Drove, at: number) => {
    const sum: number = d.whole ? d.ms : base + d.ms;
    if (sum < total) out.problem = `The driving time at ${clock(at)} is less than before it.`;
    else if (sum - total > at - restPause - out.at + MIN || sum > at - s.start - pause + MIN) out.problem = `The driving time at ${clock(at)} is longer than the time worked.`;
    since = !d.whole ? d.ms : out.gap ? null : sum - base;
    out.parts.push({ at, ms: sum - total });
    if (d.whole) out.gap = false;
    total = sum;
    out.total = sum;
    out.at = at;
    restPause = 0;
  };
  for (const b of s.breaks) {
    if (b.drove) read(b.drove, b.from);
    const len = Math.max(0, (b.to ?? Math.max(now, b.from)) - b.from);
    out.need = split ? 30 * MIN : 45 * MIN;
    if (len >= out.need) {
      if (!b.drove) out.gap = true;
      base = total;
      since = 0;
      from = b.from + len;
      split = false;
    } else {
      if (len >= MIN_BREAK) split = true;
      // Known again from here; without a reading only this break is left out of the possible driving.
      from = b.drove ? b.from + len : from + len;
    }
    pause += len;
    restPause += len;
  }
  if (s.end !== null) {
    if (s.drove) read(s.drove, s.end);
    else out.gap = true;
  }
  if (out.total !== null && s.end === null && since !== null) out.limit = from + DRIVE_MAX - since;
  return out;
}

/** Driving in a fixed week. A stretch counts for the moment it was typed in for. null: nothing typed in. */
export function weekDriven(log: Log, monday: number, now: number): { ms: number | null; gap: boolean } {
  const next = weekStart(monday, 1);
  const shifts = log.shifts.filter((s) => s.start < next && (s.end ?? now) > monday);
  let ms: number | null = null;
  let gap = false;
  for (const s of shifts) {
    const d = driving(s, now);
    if (d.gap || (s.end !== null && d.total === null)) gap = true;
    for (const p of d.parts) if (p.at >= monday && p.at < next) ms = (ms ?? 0) + p.ms;
  }
  return { ms, gap };
}

/** 9 h of driving a day; 10 h if the day is over 9 h already. More than two such days in a week is too many. */
export function dayDriveMax(log: Log, s: Shift, now: number): { max: number; hot: boolean } {
  const total = driving(s, now).total ?? 0;
  if (total <= DAY_DRIVE) return { max: DAY_DRIVE, hot: false };
  const monday = weekStart(s.start);
  const long = log.shifts.filter((x) => x.id !== s.id && weekStart(x.start) === monday && (driving(x, now).total ?? 0) > DAY_DRIVE).length;
  return { max: LONG_DAY_DRIVE, hot: long >= 2 || total > LONG_DAY_DRIVE };
}

/** "350", "3:50" and "0350" are 3 h 50; two digits are minutes. */
export function readDrive(text: string): number | null {
  const d = text.replace(/\D/g, "");
  if (!d || d.length > 4) return null;
  const m = Number(d.slice(-2));
  if (m > 59) return null;
  return (Number(d.slice(0, -2) || 0) * 60 + m) * MIN;
}

/* ---------- what comes next ---------- */

export type Next = { label: string; at: number; tone: "" | "hot" | "ok" };

/** When the next break has to start at the latest, and how long it has to be. */
export function breakDue(s: Shift, now: number): { at: number; need: number } {
  const good = goodBreaks(s, now);
  const had = good.reduce((sum, b) => sum + b.to - b.from, 0);
  // No more than 6 h of work in a row.
  let at = (good.length ? Math.max(...good.map((b) => b.to)) : s.start) + 6 * HOUR;
  // 30 min in all for more than 6 h of work, 45 min for more than 9 h: asked for before that point, to be safe.
  if (had < 30 * MIN) at = Math.min(at, s.start + had + 6 * HOUR);
  else if (had < 45 * MIN) at = Math.min(at, s.start + had + 9 * HOUR);
  const left = had < 30 * MIN ? 30 * MIN - had : 45 * MIN - had;
  return { at, need: Math.max(MIN_BREAK, left) };
}

export function openBreak(s: Shift): Break | null {
  return s.breaks.find((b) => b.to === null) ?? null;
}

export function nextUp(s: Shift, now: number, shortLeft: boolean): Next {
  const on = openBreak(s);
  if (on) {
    const before = breakTime({ ...s, breaks: s.breaks.filter((b) => b !== on) }, now);
    const lens = [30 * MIN - before, 45 * MIN - before].filter((l) => l > 0).map((l) => Math.max(MIN_BREAK, l));
    if (!lens.length) lens.push(MIN_BREAK);
    // Someone who types in the driving time is also told when the 4.5 h starts again.
    if (driving(s, now).total !== null) lens.push(driving({ ...s, breaks: s.breaks.map((b) => (b === on ? { ...b, to: b.from } : b)) }, now).need);
    lens.sort((a, b) => a - b);
    const len = lens.find((l) => on.from + l > now);
    if (len) return { label: `${len / MIN} min break until`, at: on.from + len, tone: "ok" };
    return { label: "Break done since", at: on.from + lens[lens.length - 1], tone: "ok" };
  }
  const end = s.start + (shortLeft ? 15 : 13) * HOUR;
  if (now >= end) return { label: `${shortLeft ? 15 : 13} h ended`, at: end, tone: "hot" };
  const due = breakDue(s, now);
  if (due.at <= now) return { label: `${due.need / MIN} min break was due`, at: due.at, tone: "hot" };
  const all: Next[] = [{ label: `${due.need / MIN} min break by`, at: due.at, tone: "" }];
  if (s.plan) all.push({ label: "Planned end", at: s.plan, tone: "" });
  const drive = driving(s, now).limit;
  if (drive) all.push({ label: "4\u00bd h driving, earliest", at: drive, tone: "" });
  all.push({ label: "13 h ends", at: s.start + 13 * HOUR, tone: "" });
  if (shortLeft) all.push({ label: "15 h ends", at: end, tone: "" });
  return all.filter((n) => n.at > now).reduce((a, b) => (b.at <= a.at ? b : a));
}

/* ---------- changes ---------- */

export function currentShift(log: Log): Shift | null {
  const s = log.shifts[log.shifts.length - 1];
  return s && s.end === null ? s : null;
}

const sorted = (shifts: Shift[]) => [...shifts].sort((a, b) => a.start - b.start);

export function putShift(log: Log, s: Shift): Log {
  const next = { ...s, breaks: [...s.breaks].sort((a, b) => a.from - b.from) };
  return { ...log, shifts: sorted([...log.shifts.filter((x) => x.id !== s.id), next]) };
}

export function dropShift(log: Log, id: string): Log {
  return { ...log, shifts: log.shifts.filter((s) => s.id !== id) };
}

export function newShift(start: number, end: number | null = null): Shift {
  return { id: `s${start.toString(36)}${Math.random().toString(36).slice(2, 6)}`, start, end, plan: null, breaks: [], note: "" };
}

/** Starts a shift now. The planned end is the same clock time as last time. */
export function startShift(log: Log, now: number): Log {
  if (currentShift(log)) return log;
  const before = log.shifts[log.shifts.length - 1];
  const start = Math.max(floorMin(now), before?.end ?? 0);
  const s = newShift(start);
  const plan = before?.plan ? nextClock(start + MIN, clock(before.plan)) : null;
  s.plan = plan && plan - start <= 15 * HOUR ? plan : null;
  return putShift(log, s);
}

export function toggleBreak(s: Shift, now: number): Shift {
  const on = openBreak(s);
  if (!on) {
    const after = Math.max(s.start, ...s.breaks.map((b) => b.to ?? 0));
    return { ...s, breaks: [...s.breaks, { from: Math.max(ceilMin(now), after), to: null }] };
  }
  const to = floorMin(now);
  return { ...s, breaks: s.breaks.flatMap((b) => (b !== on ? [b] : to > b.from ? [{ ...b, to }] : [])) };
}

export function endShift(s: Shift, now: number): Shift {
  const end = Math.max(ceilMin(now), s.start + MIN);
  return { ...s, end, breaks: s.breaks.flatMap((b) => (b.to !== null ? [b] : b.from < end ? [{ ...b, to: end }] : [])) };
}

/** What is wrong with a shift after a correction, or "". */
export function problem(log: Log, s: Shift, now: number): string {
  const end = s.end ?? Math.max(now, s.start);
  if (s.start > now + MIN) return "The start is in the future.";
  if (s.end !== null) {
    if (s.end <= s.start) return "The end has to be after the start.";
    if (s.end > now + MIN) return "The end is in the future.";
  }
  const breaks = [...s.breaks].sort((a, b) => a.from - b.from);
  for (let i = 0; i < breaks.length; i++) {
    const b = breaks[i];
    const to = b.to ?? Math.max(end, b.from);
    if (b.to !== null && b.to <= b.from) return "A break has to end after it starts.";
    if (b.from < s.start || b.from > end + MIN || to > end + MIN) return `The break at ${clock(b.from)} is outside the shift.`;
    if (i && b.from < (breaks[i - 1].to ?? Infinity)) return `The break at ${clock(b.from)} overlaps another one.`;
  }
  const drive = driving({ ...s, breaks }, now).problem;
  if (drive) return drive;
  const other = log.shifts.find((x) => x.id !== s.id && x.start < end && (x.end ?? now) > s.start);
  if (other) return `It overlaps the shift that started at ${clock(other.start)}.`;
  if (s.end === null && log.shifts.some((x) => x.id !== s.id && x.start > s.start)) return "A later shift has already started. Set the end.";
  return "";
}

/** What the card would change in the log. A shift that is still running is left alone. */
export type CardPlan = {
  /** Not in the log yet, or longer than what an earlier file held. */
  fresh: Shift[];
  /** Already in the log. */
  same: number;
  /** Shifts on the card that were put in by hand here. */
  mine: Shift[];
};

const hits = (log: Log, c: Shift) => log.shifts.filter((x) => x.start < (c.end ?? Infinity) && (x.end ?? Infinity) > c.start);

export function planCard(log: Log, card: Shift[], now: number): CardPlan {
  const out: CardPlan = { fresh: [], same: 0, mine: [] };
  for (const c of card) {
    const had = hits(log, c);
    if ((c.end ?? now) > now + MIN || had.some((x) => x.end === null)) continue;
    if (had.some((x) => !x.card)) out.mine.push(c);
    else if (had.some((x) => x.start <= c.start && (x.end as number) >= (c.end as number))) out.same++;
    else out.fresh.push(c);
  }
  return out;
}

/** Puts card shifts in the place of what they overlap. The note stays. */
export function applyCard(log: Log, card: Shift[]): Log {
  let shifts = log.shifts;
  for (const c of card) {
    const had = hits({ ...log, shifts }, c);
    if (had.some((x) => x.end === null)) continue;
    const note = had.map((x) => x.note).filter(Boolean).join(" ");
    shifts = [...shifts.filter((x) => !had.includes(x)), { ...c, id: had[0]?.id ?? c.id, plan: had[0]?.plan ?? null, note }];
  }
  return { ...log, shifts: sorted(shifts) };
}

/** A height went out. The same one again right after is not a new line. */
export function addSend(log: Log, sent: SentHeight): Log {
  const last = log.sends[log.sends.length - 1];
  if (last && last.trailer === sent.trailer && last.feet === sent.feet && last.inches === sent.inches && sent.at - last.at < 10 * MIN) return log;
  return { ...log, sends: [...log.sends, sent].slice(-MAX_SENDS) };
}

/** The heights sent in a shift, and the one the shift began with if it went out shortly before the start. */
export function sendsIn(log: Log, s: Shift, now: number): SentHeight[] {
  const inside = log.sends.filter((x) => x.at >= s.start && x.at <= (s.end ?? now) + MIN);
  const index = log.shifts.findIndex((x) => x.id === s.id);
  const from = Math.max(s.start - 2 * HOUR, index > 0 ? (log.shifts[index - 1].end ?? 0) : 0);
  const before = log.sends.filter((x) => x.at >= from && x.at < s.start).slice(-1);
  return [...before, ...inside];
}

/* ---------- saving ---------- */

const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 1e12 && v < 1e13 ? v : null);

function cleanDrove(v: unknown): { drove?: Drove } {
  const d = v as Partial<Drove> | null | undefined;
  return d && typeof d.ms === "number" && d.ms >= 0 && d.ms < DAY ? { drove: { ms: d.ms, whole: d.whole === true } } : {};
}

function cleanPoa(v: unknown): { poa?: [number, number][] } {
  const poa = (Array.isArray(v) ? v : []).flatMap((p: unknown): [number, number][] => {
    const [from, to] = Array.isArray(p) ? [time(p[0]), time(p[1])] : [null, null];
    return from !== null && to !== null && to > from ? [[from, to]] : [];
  });
  return poa.length ? { poa } : {};
}

function cleanShift(v: unknown): Shift | null {
  const s = v as Partial<Shift> | null;
  if (!s || typeof s !== "object") return null;
  const start = time(s.start);
  const end = time(s.end);
  if (start === null || (end === null && s.end !== null) || (end !== null && end <= start)) return null;
  const breaks = (Array.isArray(s.breaks) ? s.breaks : []).flatMap((b: Partial<Break> | null) => {
    const from = time(b?.from);
    const to = time(b?.to);
    if (from === null || (to !== null && to <= from) || (to === null && end !== null)) return [];
    return [{ from, to, ...cleanDrove(b?.drove) }];
  });
  return {
    id: typeof s.id === "string" && s.id ? s.id.slice(0, 40) : newShift(start).id,
    start,
    end,
    plan: time(s.plan),
    breaks: breaks.sort((a, b) => a.from - b.from),
    note: typeof s.note === "string" ? s.note.slice(0, 300) : "",
    ...cleanDrove(s.drove),
    ...(s.card === true ? { card: true } : {}),
    ...cleanPoa(s.poa),
  };
}

export function cleanLog(v: unknown): Log {
  const raw = v as { shifts?: unknown; sends?: unknown } | null;
  const shifts = Array.isArray(raw?.shifts) ? raw.shifts.flatMap((s) => cleanShift(s) ?? []) : [];
  const sends = (Array.isArray(raw?.sends) ? raw.sends : []).flatMap((x: Partial<SentHeight> | null) => {
    const at = time(x?.at);
    if (!x || at === null || !Number.isInteger(x.feet) || !Number.isInteger(x.inches)) return [];
    return [{ at, trailer: String(x.trailer ?? "").slice(0, 10), feet: x.feet as number, inches: x.inches as number }];
  });
  return { shifts: sorted(shifts), sends: sends.sort((a, b) => a.at - b.at) };
}

/** Adds what a saved file has and this phone does not. What is on the phone is never changed. */
export function mergeLog(log: Log, file: Log, now: number): { log: Log; added: number; skipped: number } {
  let next = log;
  let added = 0;
  let skipped = 0;
  for (const s of file.shifts) {
    if (next.shifts.some((x) => x.id === s.id)) continue;
    if (problem(next, s, now)) skipped++;
    else {
      next = putShift(next, s);
      added++;
    }
  }
  const have = new Set(next.sends.map((x) => x.at));
  const sends = [...next.sends, ...file.sends.filter((x) => !have.has(x.at))].sort((a, b) => a.at - b.at).slice(-MAX_SENDS);
  return { log: { ...next, sends }, added, skipped };
}
