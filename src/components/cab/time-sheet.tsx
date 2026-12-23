import { useEffect, useRef, useState } from "react";
import {
  AVERAGE_MAX,
  type Break,
  EMPTY_LOG,
  HOUR,
  LOG_KEY,
  type Log,
  MIN,
  SHORT_RESTS_MAX,
  type Shift,
  WEEK_MAX,
  addSend,
  average,
  breakDue,
  breakTime,
  cleanLog,
  clock,
  currentShift,
  dayStart,
  dropShift,
  endShift,
  goodBreaks,
  mergeLog,
  nearClock,
  newShift,
  nextClock,
  nextUp,
  openBreak,
  problem,
  putShift,
  restAfter,
  sendsIn,
  shortRests,
  span,
  startShift,
  toggleBreak,
  weekStart,
  weekWorked,
  worked,
} from "@/lib/cab/shift-log";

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
      load(localStorage.getItem(LOG_KEY));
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
      if (localStorage.getItem(LOG_KEY) !== text && (log.shifts.length || log.sends.length || localStorage.getItem(LOG_KEY))) localStorage.setItem(LOG_KEY, text);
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

/** A button that asks for a second tap. */
function Sure({ label, ask, className, onYes }: { label: string; ask: string; className: string; onYes: () => void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const id = window.setTimeout(() => setSure(false), 4000);
    return () => window.clearTimeout(id);
  }, [sure]);
  return (
    <button type="button" className={sure ? `${className} sure` : className} onClick={() => (sure ? (setSure(false), onYes()) : setSure(true))}>
      {sure ? ask : label}
    </button>
  );
}

function Fact({ label, value, hot }: { label: string; value: string; hot?: boolean }) {
  return (
    <div className={hot ? "time-card hot" : "time-card"}>
      <span className="fine">{label}</span>
      <b>{value}</b>
    </div>
  );
}

const dayName = (t: number) => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

export function TimeSheet({ data }: { data: ShiftLog }) {
  const now = useNow();
  const [view, setView] = useState<"now" | "calendar" | "rules">("now");
  const [day, setDay] = useState<number | null>(null);
  const { log, change, failed } = data;
  const show = (next: typeof view) => {
    setDay(null);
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
      {day !== null ? (
        <DayView log={log} change={change} now={now} day={day} onBack={() => setDay(null)} />
      ) : view === "now" ? (
        <NowView log={log} change={change} now={now} onTimes={(s) => setDay(dayStart(s.start))} />
      ) : view === "calendar" ? (
        <CalendarView log={log} change={change} now={now} onDay={setDay} />
      ) : (
        <Rules />
      )}
    </div>
  );
}

/* ---------- Now ---------- */

function NowView({ log, change, now, onTimes }: { log: Log; change: Change; now: number; onTimes: (s: Shift) => void }) {
  const s = currentShift(log);
  const last = log.shifts[log.shifts.length - 1];
  const start = () => {
    // Asks the browser not to clear the log when the phone runs low on space.
    void navigator.storage?.persist?.().catch(() => undefined);
    change((l) => startShift(l, Date.now()));
  };
  if (!s) {
    const full = last?.end ? last.end + 11 * HOUR : 0;
    const short = last?.end ? last.end + 9 * HOUR : 0;
    return (
      <>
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
          <div className="facts">
            <Fact label="Last worked" value={span(worked(last, now))} />
            <Fact label="9 h rest until" value={clock(short)} />
            <Fact label="Short rests" value={`${shortRests(log, now)} / ${SHORT_RESTS_MAX}`} hot={shortRests(log, now) > SHORT_RESTS_MAX} />
          </div>
        ) : null}
        <div className="time-buttons">
          <button type="button" className="solid" onClick={start}>
            Start shift
          </button>
          {last?.end && now - last.start < 24 * HOUR ? (
            <div>
              <button type="button" className="ghost" onClick={() => onTimes(last)}>
                Change times
              </button>
              <Sure label="Undo end" ask="Tap again: undo" className="ghost" onYes={() => change((l) => putShift(l, { ...last, end: null }))} />
            </div>
          ) : null}
        </div>
      </>
    );
  }
  const shortLeft = shortRests({ ...log, shifts: log.shifts.filter((x) => x !== s) }, s.start) < SHORT_RESTS_MAX;
  const next = nextUp(s, now, shortLeft);
  const on = openBreak(s);
  const limit = s.start + 13 * HOUR;
  const tap = () => change((l) => (currentShift(l) ? putShift(l, toggleBreak(currentShift(l)!, Date.now())) : l));
  return (
    <>
      <div className="next-up">
        <span>{next.label}</span>
        <b className={next.tone}>{clock(next.at)}</b>
      </div>
      <Bar s={s} now={now} />
      <div className="facts">
        <Fact label="Worked" value={span(worked(s, now))} />
        {s.plan ? <Fact label="Planned end" value={clock(s.plan)} /> : <Fact label="Breaks" value={span(breakTime(s, now))} />}
        {now < limit ? <Fact label="13 h ends" value={clock(limit)} /> : <Fact label="15 h ends" value={clock(limit + 2 * HOUR)} hot />}
      </div>
      <div className="time-buttons">
        <button type="button" className={on ? "solid stop" : "solid"} onClick={tap}>
          {on ? "End break" : "Start break"}
        </button>
        <div>
          <button type="button" className="ghost" onClick={() => onTimes(s)}>
            Change times
          </button>
          <Sure
            label="End shift"
            ask="Tap again: end"
            className="ghost"
            onYes={() => change((l) => (currentShift(l) ? putShift(l, endShift(currentShift(l)!, Date.now())) : l))}
          />
        </div>
      </div>
    </>
  );
}

/** The shift as a line: 15 hours, longer if the shift is. */
function Bar({ s, now }: { s: Shift; now: number }) {
  const W = 340;
  const end = Math.max(s.start + 15 * HOUR, now);
  const x = (t: number) => 4 + (Math.min(Math.max(t, s.start), end) - s.start) * ((W - 8) / (end - s.start));
  const due = openBreak(s) ? null : breakDue(s, now).at;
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

function CalendarView({ log, change, now, onDay }: { log: Log; change: Change; now: number; onDay: (day: number) => void }) {
  const [month, setMonth] = useState(() => {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  });
  const [msg, setMsg] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const m = new Date(month);
  const go = (by: number) => setMonth(new Date(m.getFullYear(), m.getMonth() + by, 1).getTime());
  const nextMonth = new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime();
  const today = dayStart(now);
  const weeks: number[] = [];
  for (let w = weekStart(month); w < nextMonth; w = weekStart(w, 1)) weeks.push(w);
  const avg = average(log, now);
  const rests = shortRests(log, now);
  const thisWeek = weekWorked(log, weekStart(now), now);

  function save() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ cabCardShifts: 1, ...log }, null, 1)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cab-card-shifts-${new Date(now).toLocaleDateString("sv")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg(`${log.shifts.length} shift${log.shifts.length === 1 ? "" : "s"} saved to a file.`);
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
        <b>{m.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</b>
        <button type="button" className="ghost" aria-label="Next month" disabled={nextMonth > now} onClick={() => go(1)}>
          {"\u203a"}
        </button>
      </div>
      <div className="calendar">
        {["M", "T", "W", "T", "F", "S", "S", "Week"].map((d, i) => (
          <span key={i} className="fine">
            {d}
          </span>
        ))}
        {weeks.map((w) => {
          const sum = weekWorked(log, w, now);
          return [
            ...[0, 1, 2, 3, 4, 5, 6].map((i) => {
              const d = dayStart(w, i);
              const next = dayStart(w, i + 1);
              const own = log.shifts.filter((s) => s.start >= d && s.start < next);
              const cls = ["day", own.length ? "has" : "", d === today ? "today" : "", d < month || d >= nextMonth ? "out" : ""].join(" ");
              return (
                <button key={d} type="button" className={cls} disabled={d > today} aria-label={dayName(d)} onClick={() => onDay(d)}>
                  <i>{new Date(d).getDate()}</i>
                  <b>{own.length ? span(own.reduce((a, s) => a + worked(s, now), 0)) : ""}</b>
                </button>
              );
            }),
            <b key={`w${w}`} className={sum > WEEK_MAX ? "week hot" : "week"}>
              {sum ? span(sum) : ""}
            </b>,
          ];
        })}
      </div>
      <div className="facts">
        <Fact label="Week, max 60" value={span(thisWeek)} hot={thisWeek > WEEK_MAX} />
        <Fact label={avg ? `Avg ${avg.weeks} wk, max 48` : "Avg, max 48"} value={avg ? span(avg.ms) : "--"} hot={!!avg && avg.ms > AVERAGE_MAX} />
        <Fact label="Short rests" value={`${rests} / ${SHORT_RESTS_MAX}`} hot={rests > SHORT_RESTS_MAX} />
      </div>
      <div className="time-buttons small">
        <div>
          <button type="button" className="ghost" disabled={!log.shifts.length} onClick={save}>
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
      {msg ? <p className="fine">{msg}</p> : null}
    </>
  );
}

/* ---------- One day ---------- */

function DayView({ log, change, now, day, onBack }: { log: Log; change: Change; now: number; day: number; onBack: () => void }) {
  const next = dayStart(day, 1);
  const own = log.shifts.filter((s) => s.start >= day && s.start < next);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="month left">
        <button type="button" className="ghost" aria-label="Back" onClick={onBack}>
          {"\u2039"}
        </button>
        <b>{dayName(day)}</b>
      </div>
      {own.map((s) => (
        <ShiftLines key={s.id} log={log} change={change} now={now} s={s} />
      ))}
      {!own.length && !adding ? <p className="fine">No shift on this day.</p> : null}
      {adding ? (
        <Times
          fields={["Start", "End"]}
          values={["", ""]}
          onCancel={() => setAdding(false)}
          onSave={([a, b]) => {
            const start = nextClock(day, a);
            const end = start === null ? null : nextClock(start + MIN, b);
            if (start === null || end === null) return "Set both times.";
            const s = newShift(start, end);
            const wrong = problem(log, s, now);
            if (wrong) return wrong;
            change((l) => putShift(l, s));
            setAdding(false);
            return "";
          }}
        />
      ) : own.length ? null : (
        <div className="time-buttons small">
          <button type="button" className="ghost" onClick={() => setAdding(true)}>
            Add shift
          </button>
        </div>
      )}
    </>
  );
}

function ShiftLines({ log, change, now, s }: { log: Log; change: Change; now: number; s: Shift }) {
  /** What is being changed: "start", "plan", "end", "new" break, or the break's number. */
  const [edit, setEdit] = useState<string | number | null>(null);
  const [note, setNote] = useState(s.note);
  const rest = restAfter(log, s);
  const save = (next: Shift): string => {
    const wrong = problem(log, next, now);
    if (wrong) return wrong;
    change((l) => putShift(l, next));
    setEdit(null);
    return "";
  };
  const cancel = () => setEdit(null);
  /** Unchanged text keeps its exact moment. */
  const at = (hhmm: string, old: number | null, find: () => number | null) => (old !== null && clock(old) === hhmm ? old : find());
  const setBreak = (index: number | null, [a, b]: string[]): string => {
    const old: Break | null = index === null ? null : s.breaks[index];
    const from = at(a, old?.from ?? null, () => nextClock(s.start, a));
    if (from === null) return "Set the start of the break.";
    const to = !b && old && old.to === null ? null : b ? at(b, old?.to ?? null, () => nextClock(from + MIN, b)) : undefined;
    if (to === undefined) return "Set both times.";
    const breaks = s.breaks.filter((_, i) => i !== index);
    return save({ ...s, breaks: [...breaks, { from, to }] });
  };

  type Line = { t: number; key: string; text: string; quiet?: string; edit?: string | number };
  const lines: Line[] = [
    { t: s.start, key: "start", text: "Start", edit: "start" },
    ...s.breaks.map((b, i) => {
      const len = (b.to ?? Math.max(now, b.from)) - b.from;
      const short = b.to !== null && len < 15 * MIN;
      return { t: b.from, key: `b${b.from}`, text: b.to === null ? "Break, running" : `Break ${Math.floor(len / MIN)} min`, quiet: short ? "under 15" : undefined, edit: i };
    }),
    ...sendsIn(log, s, now).map((x) => ({ t: x.at, key: `h${x.at}`, text: `${x.trailer ? `Trailer ${x.trailer}` : "No trailer"} \u00b7 ${x.feet}'${x.inches}"`, quiet: "sent" })),
  ].sort((a, b) => a.t - b.t);
  if (s.end !== null) lines.push({ t: s.end, key: "end", text: "End", edit: "end" });

  return (
    <>
      <div className="facts">
        <Fact label="Worked" value={span(worked(s, now))} />
        <Fact label="Breaks" value={span(breakTime(s, now))} />
        {rest !== null ? (
          <Fact label="Rest after" value={rest > 99 * HOUR ? "99+ h" : span(rest)} hot={rest < 9 * HOUR} />
        ) : (
          <Fact label={s.end === null ? "Shift" : "Length"} value={span((s.end ?? now) - s.start)} />
        )}
      </div>
      <div className="lines">
        {lines.map((l) =>
          l.edit !== undefined && l.edit === edit ? (
            typeof l.edit === "number" ? (
              <Times
                key={l.key}
                fields={["Break from", "To"]}
                values={[clock(s.breaks[l.edit].from), s.breaks[l.edit].to === null ? "" : clock(s.breaks[l.edit].to!)]}
                onCancel={cancel}
                onSave={(v) => setBreak(l.edit as number, v)}
                onDelete={() => save({ ...s, breaks: s.breaks.filter((_, i) => i !== l.edit) })}
              />
            ) : (
              <Times
                key={l.key}
                fields={[l.text]}
                values={[clock(l.t)]}
                onCancel={cancel}
                onSave={([v]) => {
                  const t = at(v, l.t, () => (l.edit === "start" ? nearClock(s.start, v) : nextClock(s.start + MIN, v)));
                  return t === null ? "Set the time." : save(l.edit === "start" ? { ...s, start: t } : { ...s, end: t });
                }}
              />
            )
          ) : (
            <button key={l.key} type="button" className="line" disabled={l.edit === undefined} onClick={() => setEdit(l.edit ?? null)}>
              <b>{clock(l.t)}</b>
              <span>{l.text}</span>
              <i>{l.quiet ?? ""}</i>
              {l.edit !== undefined ? <em aria-hidden="true">{"\u270e"}</em> : null}
            </button>
          ),
        )}
        {s.end === null ? (
          edit === "plan" ? (
            <Times
              fields={["Planned end"]}
              values={[s.plan ? clock(s.plan) : ""]}
              onCancel={cancel}
              onSave={([v]) => (v ? save({ ...s, plan: nextClock(s.start + MIN, v) }) : "Set the time.")}
              onDelete={s.plan ? () => save({ ...s, plan: null }) : undefined}
            />
          ) : (
            <button type="button" className="line" onClick={() => setEdit("plan")}>
              <b>{s.plan ? clock(s.plan) : "--:--"}</b>
              <span>Planned end</span>
              <i />
              <em aria-hidden="true">{"\u270e"}</em>
            </button>
          )
        ) : null}
        {s.end === null && edit === "end" ? (
          <Times
            fields={["Shift ended at"]}
            values={[""]}
            onCancel={cancel}
            onSave={([v]) => {
              const t = nextClock(s.start + MIN, v);
              if (t === null) return "Set the time.";
              return save({ ...endShift({ ...s, breaks: s.breaks.filter((b) => b.from < t) }, t) });
            }}
          />
        ) : null}
        {edit === "new" ? <Times fields={["Break from", "To"]} values={["", ""]} onCancel={cancel} onSave={(v) => setBreak(null, v)} /> : null}
      </div>
      <textarea
        className="note"
        rows={2}
        maxLength={300}
        placeholder="Note"
        aria-label="Note"
        value={note}
        onChange={(e) => {
          const text = e.target.value;
          setNote(text);
          change((l) => ({ ...l, shifts: l.shifts.map((x) => (x.id === s.id ? { ...x, note: text } : x)) }));
        }}
      />
      <div className="time-buttons small">
        <div>
          <button type="button" className="ghost" onClick={() => setEdit("new")}>
            Add break
          </button>
          {s.end === null ? (
            <button type="button" className="ghost" onClick={() => setEdit("end")}>
              Ended earlier
            </button>
          ) : (
            <Sure label="Delete shift" ask="Tap again: delete" className="ghost" onYes={() => change((l) => dropShift(l, s.id))} />
          )}
        </div>
      </div>
    </>
  );
}

function Times({
  fields,
  values,
  onSave,
  onCancel,
  onDelete,
}: {
  fields: string[];
  values: string[];
  /** Gives back what is wrong, or "". */
  onSave: (values: string[]) => string;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [v, setV] = useState(values);
  const [msg, setMsg] = useState("");
  return (
    <div className="edit-times">
      <div className="time-inputs">
        {fields.map((f, i) => (
          <label key={f}>
            <span className="fine">{f}</span>
            <input
              type="time"
              value={v[i]}
              onChange={(e) => {
                setMsg("");
                setV(v.map((old, k) => (k === i ? e.target.value : old)));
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
        {onDelete ? (
          <button type="button" className="ghost" onClick={onDelete}>
            Delete
          </button>
        ) : null}
        <button type="button" className="solid" onClick={() => setMsg(onSave(v))}>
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
  ["4\u00bd h", "Driving, then a 45 min break, or 15 + 30. Watch the tachograph"],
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
