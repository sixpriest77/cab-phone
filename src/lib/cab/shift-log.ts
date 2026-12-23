/** Working time log: shifts, breaks and the trailers sent. Kept on this phone only.
 *
 *  Everything is worked out from saved moments (epoch ms), never from a running counter, so it is right
 *  again after the app was closed, over midnight and through a clock change.
 *
 *  Rules, from GOV.UK "Drivers' hours and tachographs: goods vehicles" (section 1 and annex 2)
 *  and the Road Transport (Working Time) Regulations 2005. Driving time is not known here. */

export type Break = { from: number; to: number | null };
export type Shift = { id: string; start: number; end: number | null; plan: number | null; breaks: Break[]; note: string };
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

/** Working time between two moments. Everything in the shift counts except breaks of 15 minutes or more. */
export function worked(s: Shift, now: number, from = -Infinity, to = Infinity): number {
  const end = s.end ?? Math.max(s.start, now);
  return overlap(s.start, end, from, to) - goodBreaks(s, now).reduce((sum, b) => sum + overlap(b.from, b.to, from, to), 0);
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
  return { ...s, breaks: s.breaks.flatMap((b) => (b !== on ? [b] : to > b.from ? [{ from: b.from, to }] : [])) };
}

export function endShift(s: Shift, now: number): Shift {
  const end = Math.max(ceilMin(now), s.start + MIN);
  return { ...s, end, breaks: s.breaks.flatMap((b) => (b.to !== null ? [b] : b.from < end ? [{ from: b.from, to: end }] : [])) };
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
  const other = log.shifts.find((x) => x.id !== s.id && x.start < end && (x.end ?? now) > s.start);
  if (other) return `It overlaps the shift that started at ${clock(other.start)}.`;
  if (s.end === null && log.shifts.some((x) => x.id !== s.id && x.start > s.start)) return "A later shift has already started. Set the end.";
  return "";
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
    return [{ from, to }];
  });
  return {
    id: typeof s.id === "string" && s.id ? s.id.slice(0, 40) : newShift(start).id,
    start,
    end,
    plan: time(s.plan),
    breaks: breaks.sort((a, b) => a.from - b.from),
    note: typeof s.note === "string" ? s.note.slice(0, 300) : "",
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
