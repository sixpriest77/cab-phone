/** Working time log: shifts, breaks and the trailers sent. Kept on this phone only.
 *
 *  Everything is worked out from saved moments (epoch ms), never from a running counter, so it is right
 *  again after the app was closed, over midnight and through a clock change.
 *
 *  Rules, from GOV.UK "Drivers' hours and tachographs: goods vehicles" (section 1 and annex 2)
 *  and the Road Transport (Working Time) Regulations 2005. Driving time is what the driver reads off the tacho. */

import { TRUCK_MIN, validHeight } from "./shared.ts";
import { type TruckHeight, tidyReg } from "./truck.ts";

/** Driving time read off the tacho when the break or the end of the shift came: since the last break that
 *  counts, or of the whole shift, whichever the tacho shows. */
export type Drove = { ms: number; whole: boolean };
export type Break = { from: number; to: number | null; drove?: Drove; text?: string };
/** A line written by hand. Drive, work and wait go on until the next one; note and trailer are only words. */
export type LineKind = "drive" | "work" | "wait" | "note" | "trailer";
export type Line = { id: string; at: number; what: LineKind; text: string };
/** The truck from this moment on. */
export type UnitUse = { at: number; reg: string; text?: string };
export type Shift = {
  id: string;
  start: number;
  end: number | null;
  plan: number | null;
  breaks: Break[];
  note: string;
  drove?: Drove;
  /** Periods of availability: neither work nor break. */
  poa?: [number, number][];
  lines?: Line[];
  units?: UnitUse[];
  /** Words written beside the start and the end. */
  startText?: string;
  endText?: string;
  /** The driver wants the typed times to count, not the card's. */
  mine?: true;
};
/** A shift as the driver card has it. Read only; kept apart from the log written by hand. */
export type CardShift = Shift & {
  /** The newest day in the file it came from: a newer file knows better. */
  seen: number;
  km?: number;
  /** The distance is shared out by the time driven, not read off the odometer. */
  about?: boolean;
  /** The end can still grow: the driver types the rest in when the next shift starts. */
  waits?: boolean;
  /** Everything the tacho wrote down, as it changed: minutes from the start, and what began there. Not there if the
   *  file was read before the app kept it. */
  acts?: [number, ActKind][];
};
/** As on the card: rest, availability, other work, driving. 4: not recorded. */
export type ActKind = 0 | 1 | 2 | 3 | 4;
export type Act = { from: number; to: number; kind: ActKind };
/** A truck. `checked`: the day of its last 8-week inspection. `due`: the Monday of the week it is due, if set by hand. */
export type Unit = { reg: string; checked: number | null; due: number | null; temp: boolean; /** Height without a trailer. */ h?: TruckHeight };
/** A height that went out with Send. It belongs to the shift it falls in, whatever is corrected later. */
export type SentHeight = { at: number; trailer: string; feet: number; inches: number };
export type Log = {
  /** Written by hand. */
  shifts: Shift[];
  sends: SentHeight[];
  card: CardShift[];
  /** Distance from the card, km by day number (days since 1970, UTC). */
  km: Record<string, number>;
  /** Every truck so far; `unit` is the one in use. */
  units: Unit[];
  unit: string;
};

export const LOG_KEY = "cab-log-v2";
/** The log before the card was kept apart. Read once, then left as it is. */
export const OLD_LOG_KEY = "cab-shifts-v1";
export const EMPTY_LOG: Log = { shifts: [], sends: [], card: [], km: {}, units: [], unit: "" };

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

const merged = new WeakMap<Log, Shift[]>();

/** The card's shift whose times count in place of the typed ones. Only a finished shift, and only where the two sides
 *  are clearly the same shift: one of each. */
export function ruling(log: Log, s: Shift): CardShift | null {
  if (s.end === null || s.mine) return null;
  const cards = log.card.filter((c) => meets(c, s));
  return cards.length === 1 && log.shifts.filter((x) => meets(cards[0], x)).length === 1 ? cards[0] : null;
}

/** The shift as it counts: start, breaks, end and driving from the card, everything else as typed. The typed shift
 *  itself is never changed. */
export function byCard(log: Log, s: Shift): Shift {
  const c = ruling(log, s);
  if (!c || s.end === null) return s;
  const read = c.end as number;
  // Taken out of the tacho before the end: what was typed for after that still counts.
  const end = c.waits ? Math.max(read, s.end) : read;
  const typed = driving(s, s.end).total ?? 0;
  const extra = typedOnly(s, c).map((b) => ({ from: Math.max(b.from, c.start), to: Math.min(b.to as number, end), text: b.text })).filter((b) => b.to > b.from);
  const poa = c.poa?.filter(([a, b]) => !extra.some((x) => x.from < b && x.to > a));
  return {
    ...s,
    start: c.start,
    end,
    breaks: [...c.breaks, ...extra].sort((a, b) => a.from - b.from),
    drove: c.waits && c.drove ? { ms: Math.max(c.drove.ms, typed), whole: true } : c.drove,
    poa: poa?.length ? poa : undefined,
    lines: s.lines?.filter((l) => l.what === "note" || l.what === "trailer" || (end > read && l.at >= read)),
  };
}

/** Each typed break with the card's break that lies nearest, an hour away at most. */
export function pairBreaks(s: Shift, card: CardShift | null): Map<Break, Break> {
  const out = new Map<Break, Break>();
  const all = s.breaks.flatMap((b) => (card?.breaks ?? []).map((c) => ({ b, c, d: Math.abs(b.from - c.from) }))).sort((x, y) => x.d - y.d);
  for (const { b, c, d } of all) if (d <= HOUR && !out.has(b) && ![...out.values()].includes(c)) out.set(b, c);
  return out;
}

/** Typed breaks the card knows nothing of. */
export function typedOnly(s: Shift, c: CardShift): Break[] {
  const pairs = pairBreaks(s, c);
  return s.breaks.filter((b) => b.to !== null && !pairs.has(b) && !c.breaks.some((x) => x.from < (b.to as number) && (x.to as number) > b.from));
}

/** The shifts to count: what was written by hand, with the card's times where it has the shift, and the card's alone
 *  where nothing was written. */
export function allShifts(log: Log): Shift[] {
  let all = merged.get(log);
  if (!all) {
    const free = log.card.filter((c) => !log.shifts.some((s) => s.start < (c.end as number) && (s.end ?? Infinity) > c.start));
    const own = log.card.length ? log.shifts.map((s) => byCard(log, s)) : log.shifts;
    all = free.length || own.some((s, i) => s !== log.shifts[i]) ? sorted([...own, ...free]) : log.shifts;
    merged.set(log, all);
  }
  return all;
}

type Stretch = { from: number; to: number; what: LineKind | "break" | "" };

/** The shift cut up by its breaks and lines. "": nothing written yet. */
function stretches(s: Shift, now: number): Stretch[] {
  const end = s.end ?? Math.max(s.start, now);
  const marks: { at: number; what: Stretch["what"] }[] = [{ at: s.start, what: "" }];
  for (const l of s.lines ?? []) if (l.what === "drive" || l.what === "work" || l.what === "wait") marks.push({ at: l.at, what: l.what });
  for (const b of s.breaks) {
    marks.push({ at: b.from, what: "break" });
    // A line written at the end of a break goes on from there.
    if (b.to !== null && !marks.some((m) => m.at === b.to && m.what !== "break")) marks.push({ at: b.to, what: "" });
  }
  marks.sort((a, b) => a.at - b.at);
  return marks.flatMap((m, i) => {
    const to = Math.min(end, marks[i + 1]?.at ?? end);
    return to > m.at ? [{ from: m.at, to, what: m.what }] : [];
  });
}

export const hasDriveLines = (s: Shift) => !!s.lines?.some((l) => l.what === "drive");

function waits(s: Shift, now: number): [number, number][] {
  return s.lines?.some((l) => l.what === "wait") ? stretches(s, now).flatMap((x) => (x.what === "wait" ? [[x.from, x.to] as [number, number]] : [])) : [];
}

const overlap = (a: number, b: number, from: number, to: number) => Math.max(0, Math.min(b, to) - Math.max(a, from));

/** Breaks that count: 15 minutes or more. */
export function goodBreaks(s: Shift, now: number): { from: number; to: number }[] {
  return s.breaks.map((b) => ({ from: b.from, to: b.to ?? s.end ?? Math.max(b.from, now) })).filter((b) => b.to - b.from >= MIN_BREAK);
}

export function breakTime(s: Shift, now: number): number {
  return goodBreaks(s, now).reduce((sum, b) => sum + b.to - b.from, 0);
}

/** Working time between two moments. Everything in the shift counts except breaks of 15 minutes or more
 *  and waiting (periods of availability). */
export function worked(s: Shift, now: number, from = -Infinity, to = Infinity): number {
  const end = s.end ?? Math.max(s.start, now);
  const off = [...goodBreaks(s, now).map((b) => [b.from, b.to]), ...(s.poa ?? []), ...waits(s, now)];
  return overlap(s.start, end, from, to) - off.reduce((sum, [a, b]) => sum + overlap(a, b, from, to), 0);
}

export function weekWorked(log: Log, monday: number, now: number): number {
  const next = weekStart(monday, 1);
  return allShifts(log).reduce((sum, s) => sum + worked(s, now, monday, next), 0);
}

/** Average over the last full weeks in the log, 17 at most. A week without a shift is left out (it may be
 *  leave, which counts as 48 h), and so is the first week if the log began after its Monday. */
export function average(log: Log, now: number): { ms: number; weeks: number } | null {
  const all = allShifts(log);
  if (!all.length) return null;
  const first = all[0].start;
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
export function shortRests(all: Shift[], now: number): number {
  let n = 0;
  all.forEach((s, i) => {
    const next = all[i + 1];
    const end = s.end ?? now;
    const rest = (next ? next.start : now) - end;
    if (s.end !== null && rest >= DAY) n = 0;
    else if (end - s.start > 13 * HOUR || (next && rest < 11 * HOUR)) n++;
  });
  return n;
}

export function restAfter(log: Log, s: Shift): number | null {
  const all = allShifts(log);
  const next = all[all.findIndex((x) => x.id === s.id) + 1];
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

/** Driving from the lines, for a shift without a reading off the tacho. */
function lineDriving(s: Shift, now: number): Driving {
  const out: Driving = { total: 0, at: s.end ?? now, gap: false, limit: null, need: 45 * MIN, parts: [], problem: "" };
  let total = 0;
  let since = 0;
  let part = 0;
  let split = false;
  for (const x of stretches(s, now)) {
    const len = x.to - x.from;
    if (x.what === "drive") {
      total += len;
      since += len;
      part += len;
    } else if (x.what === "break") {
      out.parts.push({ at: x.from, ms: part });
      part = 0;
      out.need = split ? 30 * MIN : 45 * MIN;
      if (len >= out.need) {
        since = 0;
        split = false;
      } else if (len >= MIN_BREAK) split = true;
    }
  }
  if (s.end !== null) out.parts.push({ at: s.end, ms: part });
  else out.limit = now + DRIVE_MAX - since;
  out.total = total;
  return out;
}

/** Adds up the readings. 4.5 h starts again after a 45 min break, or one of 15 and then one of 30. */
export function driving(s: Shift, now: number): Driving {
  if (hasDriveLines(s) && !s.drove && !s.breaks.some((b) => b.drove)) return lineDriving(s, now);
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
  const shifts = allShifts(log).filter((s) => s.start < next && (s.end ?? now) > monday);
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
  const long = allShifts(log).filter((x) => x.id !== s.id && weekStart(x.start) === monday && (driving(x, now).total ?? 0) > DAY_DRIVE).length;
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

/** What the big line says: always the working time break, never anything else in its place. */
export function nextUp(s: Shift, now: number): Next {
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
  const due = breakDue(s, now);
  if (due.at <= now) return { label: `${due.need / MIN} min break was due`, at: due.at, tone: "hot" };
  if (breakTime(s, now) >= 45 * MIN && due.at - now > HOUR) return { label: "No break needed until", at: due.at, tone: "ok" };
  return { label: `${due.need / MIN} min break by`, at: due.at, tone: "" };
}

export type BreakRow = { label: string; value: string; tone: "" | "hot" | "ok" | "next" };

/** The sums behind the big line: what was taken, what is still missing and by when. */
export function breakRows(s: Shift, now: number): { rows: BreakRow[]; tacho: boolean } {
  const had = breakTime(s, now);
  const rows: BreakRow[] = [{ label: "Breaks so far", value: `${had / MIN} min`, tone: "" }];
  // The parts still to take: 30 min in all before 6 h of work, 45 min before 9 h.
  const first = had < 30 * MIN ? Math.max(MIN_BREAK, 30 * MIN - had) : 0;
  const second = had + first < 45 * MIN ? Math.max(MIN_BREAK, 45 * MIN - had - first) : 0;
  const by9 = s.start + 9 * HOUR + had + first;
  const tone = (at: number, still: BreakRow["tone"]) => (at <= now ? "hot" : still);
  if (first) rows.push({ label: "Over 6 h of work", value: `${first / MIN} min more`, tone: tone(s.start + 6 * HOUR + had, "") });
  if (second) rows.push({ label: "Over 9 h of work", value: `${first ? "then " : ""}${second / MIN} more by ${clock(by9)}`, tone: tone(by9, "") });
  if (!first && !second) {
    rows.push({ label: "Total needed", value: "done \u2713", tone: "ok" });
    const due = breakDue(s, now);
    if (due.at - now > HOUR) rows.push({ label: "Next break", value: `${due.need / MIN} min by ${clock(due.at)}`, tone: "" });
    else rows.push({ label: "6 h in a row ends", value: clock(due.at), tone: tone(due.at, "next") });
  }
  const drive = driving(s, now).limit;
  if (drive !== null) rows.push(drive <= now ? { label: "4\u00bd h driving, full since", value: clock(drive), tone: "hot" } : { label: "4\u00bd h driving, earliest", value: clock(drive), tone: "" });
  // Drivers say the tacho starts its own count again only after 45 min of breaks.
  let part = 0;
  for (const b of [...goodBreaks(s, now)].sort((x, y) => x.from - y.from)) part = part + b.to - b.from >= 45 * MIN ? 0 : part + b.to - b.from;
  return { rows, tacho: !first && !second && part > 0 };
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
  // The truck goes on from the last shift by itself.
  const s = newShift(start);
  const plan = before?.plan ? nextClock(start + MIN, clock(before.plan)) : null;
  if (log.unit) s.units = [{ at: start, reg: log.unit }];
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
  const written = Math.max(s.start, ...(s.lines ?? []).map((l) => l.at), ...(s.units ?? []).map((u) => u.at));
  const end = Math.max(ceilMin(now), s.start + MIN, written);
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
  const out = [...(s.lines ?? []), ...(s.units ?? [])].find((l) => l.at < s.start || l.at > end + MIN);
  if (out) return `The line at ${clock(out.at)} is outside the shift.`;
  const inside = (s.lines ?? []).find((l) => l.what !== "note" && l.what !== "trailer" && breaks.some((b) => l.at >= b.from && (b.to === null || l.at < b.to)));
  if (inside) return `There is a break at ${clock(inside.at)}. Change the break first.`;
  const drive = driving({ ...s, breaks }, now).problem;
  if (drive) return drive;
  const other = log.shifts.find((x) => x.id !== s.id && x.start < end && (x.end ?? now) > s.start);
  if (other) return `It overlaps the shift that started at ${clock(other.start)}.`;
  if (s.end === null && log.shifts.some((x) => x.id !== s.id && x.start > s.start)) return "A later shift has already started. Set the end.";
  return "";
}

/* ---------- the card, beside the log ---------- */

export type CardPlan = { fresh: CardShift[]; better: CardShift[]; same: number };

const meets = (a: Shift, b: Shift) => a.start < (b.end ?? Infinity) && (a.end ?? Infinity) > b.start;
const plain = (c: CardShift) => JSON.stringify([c.start, c.end, c.km, c.waits, c.about, c.breaks, c.units, c.poa, c.acts]);

/** The card's lines, each with its end. */
export const actsOf = (c: CardShift): Act[] =>
  (c.acts ?? []).map(([m, kind], i, all) => ({ from: c.start + m * MIN, to: i + 1 < all.length ? c.start + all[i + 1][0] * MIN : (c.end as number), kind }));

/** The older file has the single lines of a shift that was kept without them. */
const fuller = (c: CardShift, x: CardShift) => !!c.acts && !x.acts && c.start === x.start && c.end === x.end && c.drove?.ms === x.drove?.ms;

/** What a card file would add to the card side. A newer file corrects an older one, never the other way round. */
export function planCard(log: Log, card: CardShift[], now: number): CardPlan {
  const out: CardPlan = { fresh: [], better: [], same: 0 };
  for (const c of card) {
    const had = log.card.filter((x) => meets(x, c));
    if ((c.end as number) > now + MIN) continue;
    if (!had.length) out.fresh.push(c);
    else if (had.some((x) => (x.seen > c.seen && !fuller(c, x)) || (x.seen === c.seen && x.acts && !c.acts)) || (had.length === 1 && plain(had[0]) === plain(c))) out.same++;
    else out.better.push(c);
  }
  return out;
}

/** Puts the file on the card side. What was typed is not touched; see `byCard` for what counts. */
export function applyCard(log: Log, card: CardShift[], km: Record<string, number>): Log {
  let next = log.card;
  for (const c of card) {
    const had = next.filter((x) => meets(x, c));
    const note = had.map((x) => x.note).filter(Boolean).join(" ");
    next = [...next.filter((x) => !had.includes(x)), { ...c, id: had[0]?.id ?? c.id, note, seen: Math.max(c.seen, ...had.map((x) => x.seen)) }];
  }
  const days = { ...log.km };
  // The day the card was read on can still grow.
  for (const [day, n] of Object.entries(km)) days[day] = Math.max(days[day] ?? 0, n);
  return { ...log, card: next.sort((a, b) => a.start - b.start), km: days };
}

/** The card's shift that goes with one written by hand: the one they share the most time with. */
export function cardFor(log: Log, s: Shift, now: number): CardShift | null {
  const shared = (c: CardShift) => overlap(s.start, s.end ?? now, c.start, c.end as number);
  const best = log.card.filter((c) => shared(c) > 0).sort((a, b) => shared(b) - shared(a))[0];
  return best ?? null;
}

const MILE = 1.609344;
export const miles = (km: number) => Math.round(km / MILE);

/** Distance on the card between two moments, by whole days. null: the card has no day there. */
export function kmBetween(log: Log, from: number, to: number): number | null {
  let sum: number | null = null;
  for (const [day, km] of Object.entries(log.km)) {
    const noon = (Number(day) + 0.5) * DAY;
    if (noon >= from && noon < to) sum = (sum ?? 0) + km;
  }
  return sum;
}

/* ---------- the truck ---------- */

export { tidyReg };

/** AB12CDE is shown as AB12 CDE. */
export const showReg = (reg: string) => (/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(reg) ? `${reg.slice(0, 4)} ${reg.slice(4)}` : reg);

export const unitOf = (log: Log, reg: string): Unit | null => log.units.find((u) => u.reg === reg) ?? null;

/** The Monday of the week the 8-week inspection is due: the week of the last one, plus eight. */
export function serviceWeek(u: Unit): number | null {
  if (u.temp) return null;
  return u.due ?? (u.checked === null ? null : weekStart(u.checked, 8));
}

/** "now" in the week the truck in use is due and after it, "soon" in the week before. */
export function serviceSign(log: Log, now: number): "" | "soon" | "now" {
  const u = unitOf(log, log.unit);
  const week = u && serviceWeek(u);
  if (!week) return "";
  return now >= week ? "now" : now >= weekStart(week, -1) ? "soon" : "";
}

export function putUnit(log: Log, u: Unit): Log {
  // The service form does not know the height: it stays.
  const h = u.h ?? unitOf(log, u.reg)?.h;
  return { ...log, units: [...log.units.filter((x) => x.reg !== u.reg), h ? { ...u, h } : u] };
}

/** The height of a truck without a trailer. The order of the trucks stays. */
export function setTruckHeight(log: Log, reg: string, h: TruckHeight): Log {
  return { ...log, units: log.units.map((u) => (u.reg === reg ? { ...u, h } : u)) };
}

function cleanHeight(raw: Partial<TruckHeight> | null | undefined): { h?: TruckHeight } {
  const h = raw && typeof raw === "object" ? validHeight(raw.feet, raw.inches, TRUCK_MIN) : null;
  return h ? { h: { ...h, at: Number(raw!.at) || 0, ...(raw!.hot === true ? { hot: true as const } : {}) } } : {};
}

/** Takes over a truck from `at` on. In a running shift the time before keeps the old one. */
export function takeUnit(log: Log, u: Unit, at: number, text = ""): Log {
  const next = { ...putUnit(log, u), unit: u.reg };
  const s = currentShift(next);
  if (!s) return next;
  const uses = s.units ?? [];
  if (uses[uses.length - 1]?.reg === u.reg) return next;
  const first = !uses.length;
  return putShift(next, { ...s, units: tidyUses([...uses.filter((x) => x.at !== at), { at: first ? s.start : Math.max(s.start, at), reg: u.reg, ...(text ? { text } : {}) }]) });
}

/** In order of time, without a change to the truck that is there already. */
export function tidyUses(uses: UnitUse[]): UnitUse[] {
  return [...uses].sort((a, b) => a.at - b.at).filter((u, i, all) => !i || all[i - 1].reg !== u.reg);
}

/** After a correction in the newest shift, its last truck is the one in use. */
export function followUnit(log: Log, s: Shift): Log {
  const last = s.units?.[s.units.length - 1];
  return last && log.shifts[log.shifts.length - 1]?.id === s.id ? { ...log, unit: last.reg } : log;
}

/* ---------- lines ---------- */

export const newLine = (at: number, what: LineKind, text: string): Line => ({ id: `l${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`, at, what, text });

/** Writes a drive, work, wait, note or trailer line, new or changed. Drive, work and wait end the break they fall in. */
export function putLine(s: Shift, l: Line): Shift {
  const old = s.lines?.find((x) => x.id === l.id);
  const goesOn = l.what !== "note" && l.what !== "trailer";
  const breaks = s.breaks.map((b) => {
    const wasEnd = !!old && b.to === old.at;
    return goesOn && l.at > b.from && (b.to === null || l.at < b.to || wasEnd) ? { ...b, to: l.at } : b;
  });
  return { ...s, breaks, lines: [...(s.lines ?? []).filter((x) => x.id !== l.id), l].sort((a, b) => a.at - b.at) };
}

/** A height went out. The same one again right after is not a new line. */
export function addSend(log: Log, sent: SentHeight): Log {
  const last = log.sends[log.sends.length - 1];
  if (last && last.trailer === sent.trailer && last.feet === sent.feet && last.inches === sent.inches && sent.at - last.at < 10 * MIN) return log;
  return { ...log, sends: [...log.sends, sent].slice(-MAX_SENDS) };
}

/** The heights sent in a shift, and the one the shift began with if it went out shortly before the start. The card knows
 *  the hours of a shift that was started late or not at all, but comes out of the tacho a little before the end. */
export function sendsIn(log: Log, s: Shift, now: number, card: CardShift | null): SentHeight[] {
  const all = allShifts(log);
  const index = all.findIndex((x) => x.id === s.id);
  const free = index > 0 ? (all[index - 1].end ?? 0) : 0;
  const next = all[index + 1]?.start ?? Infinity;
  const start = Math.max(free, Math.min(s.start, card?.start ?? Infinity));
  const end = s.end === null ? now + MIN : Math.min(next - 1, Math.max(s.end + MIN, card ? (card.end as number) + 30 * MIN : 0));
  const inside = log.sends.filter((x) => x.at >= start && x.at <= end);
  const before = log.sends.filter((x) => x.at >= Math.max(start - 2 * HOUR, free) && x.at < start).slice(-1);
  return [...before, ...inside];
}

/* ---------- saving ---------- */

const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 1e12 && v < 1e13 ? v : null);

function cleanDrove(v: unknown): { drove?: Drove } {
  const d = v as Partial<Drove> | null | undefined;
  return d && typeof d.ms === "number" && d.ms >= 0 && d.ms < DAY ? { drove: { ms: d.ms, whole: d.whole === true } } : {};
}

const words = <K extends string>(key: K, v: unknown) => (typeof v === "string" && v ? { [key]: v.slice(0, 200) } : {}) as { [k in K]?: string };

function cleanCard(v: unknown): CardShift | null {
  const s = cleanShift(v);
  const c = v as Partial<CardShift>;
  if (!s || s.end === null) return null;
  const length = (s.end - s.start) / MIN;
  const acts = (Array.isArray(c.acts) ? c.acts : []).filter((a: unknown): a is [number, ActKind] => Array.isArray(a) && a[0] >= 0 && a[0] < length && [0, 1, 2, 3, 4].includes(a[1]));
  return {
    ...s,
    seen: typeof c.seen === "number" ? c.seen : 0,
    ...(typeof c.km === "number" && c.km >= 0 ? { km: c.km } : {}),
    ...(c.about === true ? { about: true } : {}),
    ...(c.waits === true ? { waits: true } : {}),
    ...(acts.length ? { acts } : {}),
  };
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
    return [{ from, to, ...cleanDrove(b?.drove), ...words("text", b?.text) }];
  });
  const lines = (Array.isArray(s.lines) ? s.lines : []).flatMap((l: Partial<Line> | null): Line[] => {
    const at = time(l?.at);
    if (!l || at === null || !["drive", "work", "wait", "note", "trailer"].includes(l.what as string)) return [];
    return [{ id: String(l.id ?? "") || newLine(at, "note", "").id, at, what: l.what as LineKind, text: String(l.text ?? "").slice(0, 200) }];
  });
  const units = (Array.isArray(s.units) ? s.units : []).flatMap((u: Partial<UnitUse> | null): UnitUse[] => {
    const at = time(u?.at);
    const reg = tidyReg(String(u?.reg ?? ""));
    return at !== null && reg ? [{ at, reg, ...words("text", u?.text) }] : [];
  });
  return {
    id: typeof s.id === "string" && s.id ? s.id.slice(0, 40) : newShift(start).id,
    start,
    end,
    plan: time(s.plan),
    breaks: breaks.sort((a, b) => a.from - b.from),
    note: typeof s.note === "string" ? s.note.slice(0, 300) : "",
    ...cleanDrove(s.drove),
    ...cleanPoa(s.poa),
    ...(lines.length ? { lines: lines.sort((a, b) => a.at - b.at) } : {}),
    ...(units.length ? { units: tidyUses(units) } : {}),
    ...words("startText", s.startText),
    ...words("endText", s.endText),
    ...(s.mine === true ? { mine: true as const } : {}),
  };
}

export function cleanLog(v: unknown): Log {
  const raw = v as { [k in keyof Log]?: unknown } | null;
  const list = Array.isArray(raw?.shifts) ? raw.shifts : [];
  // Before the card was kept apart, its shifts were in the same list with a mark.
  const old = (s: unknown) => (s as { card?: unknown } | null)?.card === true;
  const shifts = list.filter((s) => !old(s)).flatMap((s) => cleanShift(s) ?? []);
  const card = [...(Array.isArray(raw?.card) ? raw.card : []), ...list.filter(old)].flatMap((s) => cleanCard(s) ?? []);
  const km: Record<string, number> = {};
  for (const [day, n] of Object.entries((raw?.km as object | null) ?? {})) if (/^\d{4,6}$/.test(day) && typeof n === "number" && n >= 0) km[day] = n;
  const units = (Array.isArray(raw?.units) ? raw.units : []).flatMap((u: Partial<Unit> | null): Unit[] => {
    const reg = tidyReg(String(u?.reg ?? ""));
    return u && reg ? [{ reg, checked: time(u.checked), due: time(u.due), temp: u.temp === true, ...cleanHeight(u.h) }] : [];
  });
  const sends = (Array.isArray(raw?.sends) ? raw.sends : []).flatMap((x: Partial<SentHeight> | null) => {
    const at = time(x?.at);
    if (!x || at === null || !Number.isInteger(x.feet) || !Number.isInteger(x.inches)) return [];
    return [{ at, trailer: String(x.trailer ?? "").slice(0, 10), feet: x.feet as number, inches: x.inches as number }];
  });
  const unit = tidyReg(String(raw?.unit ?? ""));
  return { shifts: sorted(shifts), sends: sends.sort((a, b) => a.at - b.at), card: card.sort((a, b) => a.start - b.start), km, units, unit };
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
  const plan = planCard(next, file.card, now);
  next = applyCard(next, [...plan.fresh, ...plan.better], file.km);
  const units = [...next.units, ...file.units.filter((u) => !unitOf(next, u.reg))];
  return { log: { ...next, sends, units, unit: next.unit || file.unit }, added: added + plan.fresh.length, skipped };
}
