import { locale } from "@/i18n/lang";
import { useEffect, useRef, useState } from "react";
import { TimeField } from "@/components/cab/keypad";
import {
  AVERAGE_MAX,
  type CardShift,
  EMPTY_LOG,
  HOUR,
  LOG_KEY,
  type Log,
  MIN,
  OLD_LOG_KEY,
  SHORT_RESTS_MAX,
  type Shift,
  TWO_WEEKS_DRIVE,
  WEEK_DRIVE,
  WEEK_MAX,
  addSend,
  allShifts,
  applyCard,
  average,
  breakDue,
  breakRows,
  breakTime,
  byCard,
  cleanLog,
  clock,
  currentShift,
  dayStart,
  driving,
  endShift,
  floorMin,
  goodBreaks,
  hasDriveLines,
  kmBetween,
  mergeLog,
  miles,
  newLine,
  newShift,
  nextClock,
  nextUp,
  openBreak,
  planCard,
  problem,
  putLine,
  putShift,
  ruling,
  shortRests,
  span,
  startShift,
  toggleBreak,
  weekDriven,
  weekStart,
  weekWorked,
  worked,
} from "@/lib/cab/shift-log";
import { DriveCard, DriveFacts, Fact, Sure, dayName } from "@/components/cab/time-parts";
import { CardPage, ShiftPage } from "@/components/cab/time-page";
import { UnitBox, UnitView } from "@/components/cab/time-unit";
import { type CardRead, readCardFiles } from "@/lib/cab/card-file";

type Change = (change: (log: Log) => Log) => void;
export type ShiftLog = { log: Log; change: Change; failed: boolean; sent: (h: { trailer: string; feet: number; inches: number }) => void };

/** The log on this phone. It has its own key, so nothing else in the app can overwrite it. */
export function useShiftLog(): ShiftLog {
  const [log, setLog] = useState<Log>(EMPTY_LOG);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const load = (raw: string | null) => {
      if (!raw) return setLog(EMPTY_LOG);
      try {
        setLog(cleanLog(JSON.parse(raw)));
      } catch {
        // Never throw an unreadable log away: keep it beside the new one.
        localStorage.setItem(`${LOG_KEY}-unreadable`, raw);
      }
    };
    try {
      // The older log is read once and left as it is, so nothing is lost if an older version has to come back.
      load(localStorage.getItem(LOG_KEY) ?? localStorage.getItem(OLD_LOG_KEY));
    } catch {
      setFailed(true);
    }
    setReady(true);
    // The app open in two tabs: take over what the other one saved.
    const other = (e: StorageEvent) => {
      if (e.key === LOG_KEY && e.newValue) load(e.newValue);
    };
    window.addEventListener("storage", other);
    return () => window.removeEventListener("storage", other);
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      const text = JSON.stringify(log);
      if (localStorage.getItem(LOG_KEY) !== text && (text !== JSON.stringify(EMPTY_LOG) || localStorage.getItem(LOG_KEY))) localStorage.setItem(LOG_KEY, text);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [log, ready]);

  return { log, change: setLog, failed, sent: (h) => setLog((l) => addSend(l, { at: Date.now(), ...h })) };
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 5000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return now;
}



export function TimeSheet({ data, shared, onSharedDone }: { data: ShiftLog; shared: Blob[] | null; onSharedDone: () => void }) {
  const now = useNow();
  const [view, setView] = useState<"now" | "calendar" | "rules">(shared ? "calendar" : "now");
  const [day, setDay] = useState<number | null>(null);
  const [card, setCard] = useState<CardRead | "reading" | null>(null);
  /** The card side as it was before the file, until the page is left. */
  const [undo, setUndo] = useState<Pick<Log, "card" | "km"> | null>(null);
  /** The truck page: the registration to open, "" for a new one. */
  const [unit, setUnit] = useState<string | null>(null);
  const [cardMsg, setCardMsg] = useState("");
  const { log, change, failed } = data;
  const openCard = async (files: Blob[]) => {
    setView("calendar");
    setDay(null);
    setUnit(null);
    setCardMsg("");
    setUndo(null);
    setCard("reading");
    setCard(await readCardFiles(files));
  };
  useEffect(() => {
    if (!shared) return;
    onSharedDone();
    void openCard(shared);
  }, [shared]);
  const show = (next: typeof view) => {
    setDay(null);
    setUnit(null);
    setCard(null);
    setUndo(null);
    setCardMsg("");
    setView(next);
  };
  return (
    <div className="sheet time">
      <div className="tabs time-tabs">
        {(["now", "calendar", "rules"] as const).map((key) => (
          <button key={key} type="button" className={view === key ? "tab on" : "tab"} onClick={() => show(key)}>
            {key}
          </button>
        ))}
      </div>
      {failed ? (
        <p className="link-msg warn" role="alert">
          The phone could not save the log. Free up some space.
        </p>
      ) : null}
      {unit !== null ? (
        <UnitView key={unit} log={log} change={change} now={now} start={unit} onDone={() => setUnit(null)} />
      ) : day !== null ? (
        <DayView key={day} log={log} change={change} now={now} day={day} onDay={setDay} onNow={() => show("now")} />
      ) : view === "now" ? (
        <NowView log={log} change={change} now={now} onDay={setDay} onUnit={setUnit} />
      ) : view === "calendar" ? (
        card ? (
          <CardView
            log={log}
            read={card}
            now={now}
            onCancel={() => setCard(null)}
            onAdd={(shifts, km) => {
              void navigator.storage?.persist?.().catch(() => undefined);
              setUndo({ card: log.card, km: log.km });
              change((l) => applyCard(l, shifts, km));
              setCardMsg(`${shifts.length} shift${shifts.length === 1 ? "" : "s"} put in from the card.`);
              setCard(null);
            }}
          />
        ) : (
          <>
            <CalendarView log={log} change={change} now={now} onDay={setDay} onCard={(files) => void openCard(files)} />
            {cardMsg ? <p className="fine">{cardMsg}</p> : null}
            {undo ? (
              <div className="time-buttons small">
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    change((l) => ({ ...l, ...undo }));
                    setUndo(null);
                    setCardMsg("Taken out again.");
                  }}
                >
                  Undo
                </button>
              </div>
            ) : null}
          </>
        )
      ) : (
        <Rules />
      )}
    </div>
  );
}

/* ---------- Now ---------- */

/** Saves a changed shift, or says what is wrong with it. */
function saveIn(log: Log, change: Change, next: Shift, now: number): string {
  const wrong = problem(log, next, now);
  if (!wrong) change((l) => putShift(l, next));
  return wrong;
}

/** Turns the pages of the log. */
function PageHead({ log, day, until = day, onDay, onNow }: { log: Log; day: number; /** The page before is the last one that starts before this. */ until?: number; onDay: (day: number) => void; onNow?: () => void }) {
  const days = allShifts(log).map((s) => dayStart(s.start));
  const before = days.filter((d) => d < until).pop();
  const after = days.find((d) => d > day);
  return (
    <div className="month">
      <button type="button" className="ghost" aria-label="Page before" disabled={before === undefined} onClick={() => before !== undefined && onDay(before)}>
        {"\u2039"}
      </button>
      <b>{dayName(day)}</b>
      <button type="button" className="ghost" aria-label="Page after" disabled={!onNow} onClick={() => (after !== undefined ? onDay(after) : onNow?.())}>
        {"\u203a"}
      </button>
    </div>
  );
}

function NowView({ log, change, now, onDay, onUnit }: { log: Log; change: Change; now: number; onDay: (day: number) => void; onUnit: (reg: string) => void }) {
  const [writing, setWriting] = useState(false);
  const s = currentShift(log);
  const start = () => {
    // Asks the browser not to clear the log when the phone runs low on space.
    void navigator.storage?.persist?.().catch(() => undefined);
    change((l) => startShift(l, Date.now()));
  };
  if (!s) {
    const all = allShifts(log);
    const last = all[all.length - 1];
    /** The newest shift as it was typed; the card may give it other times. */
    const typed = log.shifts.find((x) => x.id === last?.id && x === log.shifts[log.shifts.length - 1]);
    const lastDriven = last ? driving(last, now) : { total: null, gap: false };
    const full = last?.end ? last.end + 11 * HOUR : 0;
    const short = last?.end ? last.end + 9 * HOUR : 0;
    const rests = shortRests(all, now);
    return (
      <>
        <PageHead log={log} day={dayStart(now)} until={now} onDay={onDay} />
        <UnitBox log={log} now={now} onOpen={onUnit} />
        {last?.end ? (
          <div className="next-up">
            <span>{now < full ? "11 h rest until" : "Rested 11 h"}</span>
            <b className={now < full ? "" : "ok"}>{clock(full)}</b>
          </div>
        ) : (
          <div className="next-up">
            <span>No shift yet</span>
          </div>
        )}
        {last?.end ? (
          <div className="facts two">
            <Fact label="Last shift, worked" value={span(worked(last, now))} />
            <Fact label="Last shift, driven" value={lastDriven.total === null ? "--" : `${span(lastDriven.total)}${lastDriven.gap ? "+" : ""}`} />
            <Fact label="9 h rest until" value={clock(short)} />
            <Fact label="Short rests" value={`${rests} / ${SHORT_RESTS_MAX}`} hot={rests > SHORT_RESTS_MAX} />
          </div>
        ) : null}
        {typed && last?.end && !last.drove && !hasDriveLines(last) && now - last.end < 9 * HOUR ? <DriveCard key={last.id} onSave={(d) => saveIn(log, change, { ...typed, drove: d }, now)} /> : null}
        <div className="time-buttons">
          <button type="button" className="solid" onClick={start}>
            Start shift
          </button>
          {typed && last?.end && now - last.start < 24 * HOUR ? (
            <div>
              <button type="button" className="ghost" onClick={() => onDay(dayStart(last.start))}>
                Last page
              </button>
              <Sure label="Undo end" ask="Tap again: undo" className="ghost" onYes={() => change((l) => putShift(l, { ...typed, end: null }))} />
            </div>
          ) : null}
        </div>
      </>
    );
  }
  const next = nextUp(s, now);
  const on = openBreak(s);
  const byLines = hasDriveLines(s);
  const driven = driving(s, now).total !== null;
  const limit = s.start + 13 * HOUR;
  const onShift = (f: (s: Shift) => Shift) => change((l) => (currentShift(l) ? putShift(l, f(currentShift(l)!)) : l));
  const goOn = (what: "drive" | "work") => onShift((x) => putLine(x, newLine(Math.max(floorMin(Date.now()), (openBreak(x)?.from ?? x.start) + MIN), what, "")));
  return (
    <>
      <PageHead log={log} day={dayStart(s.start)} onDay={onDay} />
      <div className="next-up">
        <span>{next.label}</span>
        <b className={next.tone}>{clock(next.at)}</b>
      </div>
      {on ? null : <BreakBox s={s} now={now} />}
      <UnitBox log={log} now={now} onOpen={onUnit} />
      <Bar s={s} now={now} />
      {on && !on.drove && !byLines ? (
        <DriveCard key={on.from} onSave={(d) => saveIn(log, change, { ...s, breaks: s.breaks.map((b) => (b === on ? { ...b, drove: d } : b)) }, now)} />
      ) : null}
      {driven && (!on || on.drove || byLines) ? (
        <div className="facts two">
          <DriveFacts log={log} s={s} now={now} />
        </div>
      ) : null}
      {!on || on.drove || byLines ? (
        <div className="facts">
          <Fact label="Worked" value={span(worked(s, now))} />
          <Fact label="Breaks" value={span(breakTime(s, now))} />
          {now < limit ? <Fact label="13 h ends" value={clock(limit)} /> : <Fact label="15 h ends" value={clock(limit + 2 * HOUR)} hot />}
        </div>
      ) : null}
      <ShiftPage key={s.id} log={log} change={change} now={now} s={s} writing={writing} onWrite={setWriting} />
      {writing ? null : (
        <div className="time-buttons stay">
          {on ? (
            byLines ? (
              <div>
                <button type="button" className="solid stop" onClick={() => goOn("drive")}>
                  Drive
                </button>
                <button type="button" className="solid stop" onClick={() => goOn("work")}>
                  Work
                </button>
              </div>
            ) : (
              <button type="button" className="solid stop" onClick={() => onShift((x) => toggleBreak(x, Date.now()))}>
                End break
              </button>
            )
          ) : (
            <button type="button" className="solid" onClick={() => setWriting(true)}>
              Write a line
            </button>
          )}
          <div>
            {on ? (
              <button type="button" className="ghost" onClick={() => setWriting(true)}>
                Write a line
              </button>
            ) : (
              <button type="button" className="ghost" onClick={() => onShift((x) => toggleBreak(x, Date.now()))}>
                Start break
              </button>
            )}
            <Sure label="End shift" ask="Tap again: end" className="ghost" onYes={() => onShift((x) => endShift(x, Date.now()))} />
          </div>
        </div>
      )}
    </>
  );
}

/** Why the big line says what it says. */
function BreakBox({ s, now }: { s: Shift; now: number }) {
  const { rows, tacho } = breakRows(s, now);
  return (
    <div className="time-card break-box">
      {rows.map((r) => (
        <div key={r.label} className="line">
          <span>{r.label}</span>
          <i className={r.tone}>{r.value}</i>
        </div>
      ))}
      {tacho ? <p className="fine">The tacho may still warn. It seems to want a longer break before it counts again.</p> : null}
    </div>
  );
}

/** The shift as a line: 15 hours, longer if the shift is. */
function Bar({ s, now }: { s: Shift; now: number }) {
  const W = 340;
  const end = Math.max(s.start + 15 * HOUR, now);
  const x = (t: number) => 4 + (Math.min(Math.max(t, s.start), end) - s.start) * ((W - 8) / (end - s.start));
  const drive = driving(s, now).limit;
  const work = breakDue(s, now).at;
  // The first of the two limits that is still to come: work without a break, or 4.5 h of driving.
  const due = openBreak(s) ? null : drive && drive > now && work > now ? Math.min(drive, work) : work;
  const limit = s.start + 13 * HOUR;
  // A label is left out where it would run into its neighbour.
  const dueLabel = due !== null && x(due) > 62 && x(due) < x(limit) - 30;
  return (
    <svg className="shift-bar" viewBox={`0 0 ${W} 72`} role="img" aria-label="The shift so far">
      <rect x="4" y="20" width={W - 8} height="22" className="empty" />
      <rect x="4" y="20" width={x(now) - 4} height="22" className="work" />
      {goodBreaks(s, now).map((b) => (
        <rect key={b.from} x={x(b.from)} y="20" width={Math.max(2, x(b.to) - x(b.from))} height="22" className="rest" />
      ))}
      {s.plan ? <line x1={x(s.plan)} x2={x(s.plan)} y1="20" y2="42" className="plan" /> : null}
      <line x1={x(limit)} x2={x(limit)} y1="14" y2="48" className="mark" />
      {due !== null && due < s.start + 15 * HOUR ? <line x1={x(due)} x2={x(due)} y1="14" y2="48" className={due <= now ? "due hot" : "due"} /> : null}
      <path d={`M${x(now) - 6} 5h12l-6 11z`} className="here" />
      <text x="4" y="66">
        {clock(s.start)}
      </text>
      {dueLabel ? (
        <text x={x(due)} y="66" textAnchor="middle" className="due">
          {clock(due)}
        </text>
      ) : null}
      <text x={x(limit)} y="66" textAnchor="middle">
        13h
      </text>
      {end === s.start + 15 * HOUR ? (
        <text x={W - 4} y="66" textAnchor="end">
          15h
        </text>
      ) : null}
    </svg>
  );
}

/* ---------- Calendar ---------- */

function CalendarView({ log, change, now, onDay, onCard }: { log: Log; change: Change; now: number; onDay: (day: number) => void; onCard: (files: File[]) => void }) {
  const [month, setMonth] = useState(() => {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  });
  const [msg, setMsg] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLInputElement>(null);
  const m = new Date(month);
  const go = (by: number) => setMonth(new Date(m.getFullYear(), m.getMonth() + by, 1).getTime());
  const nextMonth = new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime();
  const today = dayStart(now);
  const weeks: number[] = [];
  for (let w = weekStart(month); w < nextMonth; w = weekStart(w, 1)) weeks.push(w);
  const own = log.shifts.map((s) => byCard(log, s));
  const taken = new Set(log.shifts.map((s) => ruling(log, s)));
  const avg = average(log, now);
  const rests = shortRests(allShifts(log), now);
  const thisWeek = weekWorked(log, weekStart(now), now);
  const driven = weekDriven(log, weekStart(now), now);
  const before = weekDriven(log, weekStart(now, -1), now);
  const both = (driven.ms ?? 0) + (before.ms ?? 0);
  const more = driven.gap || before.gap;

  function save() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ cabCardShifts: 2, ...log }, null, 1)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cab-card-shifts-${new Date(now).toLocaleDateString("sv")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg(`${many(allShifts(log).length, "shift")} saved to a file.`);
  }

  async function open(f: File | undefined) {
    if (!f) return;
    try {
      const raw = JSON.parse(await f.text()) as { cabCardShifts?: unknown };
      if (!raw || !raw.cabCardShifts) return setMsg("That is not a saved shift file.");
      const got = mergeLog(log, cleanLog(raw), Date.now());
      change((l) => mergeLog(l, cleanLog(raw), Date.now()).log);
      setMsg(`${got.added} added.${got.skipped ? ` ${got.skipped} left out: they overlap shifts on this phone.` : ""}`);
    } catch {
      setMsg("That file could not be read.");
    }
  }

  return (
    <>
      <div className="month">
        <button type="button" className="ghost" aria-label="Previous month" onClick={() => go(-1)}>
          {"\u2039"}
        </button>
        <b>{m.toLocaleDateString(locale(), { month: "long", year: "numeric" })}</b>
        <button type="button" className="ghost" aria-label="Next month" disabled={nextMonth > now} onClick={() => go(1)}>
          {"\u203a"}
        </button>
      </div>
      <div className="calendar">
        {[...[0, 1, 2, 3, 4, 5, 6].map((i) => new Date(dayStart(weekStart(now), i)).toLocaleDateString(locale(), { weekday: "narrow" })), "Week"].map((d, i) => (
          <span key={i} className="fine">
            {d}
          </span>
        ))}
        {weeks.map((w) => {
          const sum = weekWorked(log, w, now);
          const weekKm = kmBetween(log, w, weekStart(w, 1));
          return [
            ...[0, 1, 2, 3, 4, 5, 6].map((i) => {
              const d = dayStart(w, i);
              const next = dayStart(w, i + 1);
              const sum = (all: Shift[]) => {
                const own = all.filter((s) => s.start >= d && s.start < next);
                return own.length ? span(own.reduce((a, s) => a + worked(s, now), 0)) : "";
              };
              const mine = sum(own);
              const card = sum(log.card.filter((c) => !taken.has(c)));
              const cls = ["day", mine || card ? "has" : "", d === today ? "today" : "", d < month || d >= nextMonth ? "out" : ""].join(" ");
              return (
                <button key={d} type="button" className={cls} disabled={d > today} aria-label={dayName(d)} onClick={() => onDay(d)}>
                  <i>{new Date(d).getDate()}</i>
                  <b>{mine}</b>
                  {log.card.length ? <b className="card">{card}</b> : null}
                </button>
              );
            }),
            <b key={`w${w}`} className={sum > WEEK_MAX ? "week hot" : "week"}>
              {sum ? span(sum) : ""}
              {weekKm ? <small>{miles(weekKm).toLocaleString("en-GB")} mi</small> : null}
            </b>,
          ];
        })}
      </div>
      {log.card.length ? (
        <p className="fine legend">
          <b>10:05</b> my log <b className="card">10:05</b> card, read only
        </p>
      ) : null}
      <div className="facts">
        <Fact label="Week, max 60" value={span(thisWeek)} hot={thisWeek > WEEK_MAX} />
        <Fact label={avg ? `Avg ${avg.weeks} wk, max 48` : "Avg, max 48"} value={avg ? span(avg.ms) : "--"} hot={!!avg && avg.ms > AVERAGE_MAX} />
        <Fact label="Short rests" value={`${rests} / ${SHORT_RESTS_MAX}`} hot={rests > SHORT_RESTS_MAX} />
      </div>
      {driven.ms !== null || before.ms !== null ? (
        <>
          <div className="facts two">
            <Fact label="Driven this week, max 56" value={`${span(driven.ms ?? 0)}${driven.gap ? "+" : ""}`} hot={(driven.ms ?? 0) > WEEK_DRIVE} />
            <Fact label="Driven in 2 weeks, max 90" value={`${span(both)}${more ? "+" : ""}`} hot={both > TWO_WEEKS_DRIVE} />
          </div>
          {more ? <p className="fine">+ some driving was not typed in.</p> : null}
        </>
      ) : null}
      {Object.keys(log.km).length ? (
        <div className="facts">
          <Fact label="Miles, this week" value={mi(kmBetween(log, weekStart(now), weekStart(now, 1)))} />
          <Fact label={`Miles, ${m.toLocaleDateString(locale(), { month: "long" })}`} value={mi(kmBetween(log, month, nextMonth))} />
          <Fact label="Miles, all" value={mi(kmBetween(log, -Infinity, Infinity))} />
        </div>
      ) : null}
      <div className="time-buttons small">
        <button type="button" className="ghost" onClick={() => card.current?.click()}>
          Open card file
        </button>
        <div>
          <button type="button" className="ghost" disabled={!log.shifts.length && !log.card.length && !log.units.length} onClick={save}>
            Save to file
          </button>
          <button type="button" className="ghost" onClick={() => file.current?.click()}>
            Open file
          </button>
        </div>
      </div>
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          void open(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {/* No file type here: Android greys out files it does not know. */}
      <input
        ref={card}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onCard(files);
        }}
      />
      {msg ? <p className="fine">{msg}</p> : null}
    </>
  );
}

/* ---------- Card file ---------- */

const mi = (km: number | null) => (km === null ? "--" : miles(km).toLocaleString("en-GB"));
const shortDay = (t: number) => new Date(t).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "2-digit" });
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What is in the card file, before anything is saved. */
function CardView({ log, read, now, onCancel, onAdd }: { log: Log; read: CardRead | "reading"; now: number; onCancel: () => void; onAdd: (shifts: CardShift[], km: Record<string, number>) => void }) {
  if (read === "reading")
    return (
      <div className="next-up">
        <span>Reading the card file</span>
      </div>
    );
  const { shifts, km, bad, cut, gaps } = read;
  const plan = planCard(log, shifts, now);
  const add = [...plan.fresh, ...plan.better];
  const newKm = Object.entries(km).some(([day, n]) => n > (log.km[day] ?? -1));
  return (
    <>
      <div className="next-up">
        <span>{shifts.length ? `${shortDay(shifts[0].start)} \u2013 ${shortDay(shifts[shifts.length - 1].start)}` : "No shifts found"}</span>
        {shifts.length ? <b>{many(shifts.length, "shift")}</b> : null}
      </div>
      {shifts.length ? (
        <div className="facts">
          <Fact label="New" value={String(plan.fresh.length)} />
          <Fact label="Corrected" value={String(plan.better.length)} />
          <Fact label="Already here" value={String(plan.same)} />
        </div>
      ) : null}
      <p className="fine">The card's times count from now on. Your own are kept beside them.</p>
      {bad ? <p className="fine">{many(bad, "file")} left out: not a driver card file.</p> : null}
      {cut ? <p className="fine">{many(cut, "shift")} left out: only partly in the file.</p> : null}
      {gaps ? <p className="fine">Card out inside a shift {gaps === 1 ? "once" : `${gaps} times`}: counted as work.</p> : null}
      <div className="time-buttons">
        <button type="button" className="solid" disabled={!add.length && !newKm} onClick={() => onAdd(add, km)}>
          {add.length ? `Add ${many(add.length, "shift")}` : newKm ? "Add miles" : "Nothing to add"}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          {add.length || newKm ? "Cancel" : "Back"}
        </button>
      </div>
    </>
  );
}

/* ---------- One day ---------- */

function DayView({ log, change, now, day, onDay, onNow }: { log: Log; change: Change; now: number; day: number; onDay: (day: number) => void; onNow: () => void }) {
  const next = dayStart(day, 1);
  const own = log.shifts.filter((s) => ((t) => t >= day && t < next)(byCard(log, s).start));
  // The card alone, where nothing was written by hand.
  const alone = log.card.filter((c) => c.start >= day && c.start < next && allShifts(log).includes(c));
  const [adding, setAdding] = useState(false);
  const [writing, setWriting] = useState<string | null>(null);
  return (
    <>
      <PageHead log={log} day={day} onDay={onDay} onNow={onNow} />
      {own.map((s) => (
        <ShiftPage key={s.id} log={log} change={change} now={now} s={s} writing={writing === s.id} onWrite={(on) => setWriting(on ? s.id : null)} />
      ))}
      {own.some((s) => s.end === null) ? (
        <div className="time-buttons small">
          <button type="button" className="solid" onClick={() => setWriting(own.find((s) => s.end === null)!.id)}>
            Write a line
          </button>
        </div>
      ) : null}
      {adding ? null : alone.map((c) => <CardPage key={c.id} log={log} c={c} onWrite={() => setAdding(true)} />)}
      {!own.length && !alone.length && !adding ? <p className="fine">No shift on this day.</p> : null}
      {adding ? (
        <NewShift
          onCancel={() => setAdding(false)}
          onSave={(a, b) => {
            const start = nextClock(day, a);
            const end = start === null ? null : nextClock(start + MIN, b);
            if (start === null || end === null) return "Set both times.";
            // Written over a card that is there already: these times are meant to count.
            const s: Shift = { ...newShift(start, end), ...(alone.length ? { mine: true as const } : {}) };
            const wrong = problem(log, s, now);
            if (wrong) return wrong;
            change((l) => putShift(l, s));
            setAdding(false);
            return "";
          }}
        />
      ) : own.length || alone.length ? null : (
        <div className="time-buttons small">
          <button type="button" className="ghost" onClick={() => setAdding(true)}>
            Add shift
          </button>
        </div>
      )}
    </>
  );
}

/** Start and end of a shift written afterwards. */
function NewShift({ onSave, onCancel }: { onSave: (start: string, end: string) => string; onCancel: () => void }) {
  const [v, setV] = useState(["", ""]);
  const [msg, setMsg] = useState("");
  return (
    <div className="edit-times">
      <div className="time-inputs">
        {["Start", "End"].map((f, i) => (
          <label key={f}>
            <span className="fine">{f}</span>
            <TimeField
              label={f}
              value={v[i]}
              onChange={(t) => {
                setMsg("");
                setV(v.map((old, k) => (k === i ? t : old)));
              }}
            />
          </label>
        ))}
      </div>
      {msg ? <p className="link-msg warn">{msg}</p> : null}
      <div className="time-inputs">
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="solid" onClick={() => setMsg(onSave(v[0], v[1]))}>
          Save
        </button>
      </div>
    </div>
  );
}

/* ---------- Rules ---------- */

const RULES: [string, string][] = [
  ["6 h", "Longest work without a break"],
  ["30 min", "Breaks in all, for 6 to 9 h of work"],
  ["45 min", "Breaks in all, over 9 h of work. Each at least 15 min"],
  ["4\u00bd h", "Driving, then a 45 min break, or 15 + 30"],
  ["9 h", "Driving in a day. 10 h twice a week"],
  ["56 h", "Driving in one week. 90 h in two"],
  ["11 h", "Daily rest. 9 h up to 3 times between weekly rests"],
  ["45 h", "Weekly rest. Can be 24 h, the rest is made up later"],
  ["60 h", "Most work in one week. 48 h on average"],
];

function Rules() {
  return (
    <>
      <div className="lines">
        {RULES.map(([a, b]) => (
          <div key={a} className="line rule">
            <b>{a}</b>
            <span>{b}</span>
          </div>
        ))}
      </div>
      <div className="time-buttons small">
        <a className="ghost" href="https://www.gov.uk/guidance/drivers-hours-goods-vehicles" target="_blank" rel="noreferrer">
          Full rules on GOV.UK
        </a>
      </div>
    </>
  );
}
