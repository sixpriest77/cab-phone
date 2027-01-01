import { useState } from "react";
import { DateField, TimeField, pad } from "@/components/cab/keypad";
import { type Log, type Unit, clock, currentShift, dayStart, nextClock, serviceSign, serviceWeek, showReg, takeUnit, tidyReg, unitOf, putUnit, weekStart } from "@/lib/cab/shift-log";
import { Sure, dayName } from "@/components/cab/time-parts";

type Change = (change: (log: Log) => Log) => void;

/** The truck in use, with its service when that comes near. */
export function UnitBox({ log, now, onOpen }: { log: Log; now: number; onOpen: (reg: string) => void }) {
  const u = unitOf(log, log.unit);
  if (!u)
    return (
      <div className="unit-box">
        <span className="fine">No unit yet</span>
        <button type="button" className="ghost" onClick={() => onOpen("")}>
          Add unit
        </button>
      </div>
    );
  const week = serviceWeek(u);
  const sign = serviceSign(log, now);
  const last = week ? dayName(dayStart(week, 6)) : "";
  return (
    <div className={sign ? `unit-box ${sign}` : "unit-box"}>
      <button type="button" className="unit-reg" aria-label={`Unit ${showReg(u.reg)}`} onClick={() => onOpen(u.reg)}>
        <b>{showReg(u.reg)}</b>
        <span className="fine">{u.temp ? "Temporary" : week ? (sign ? "" : `Service week of ${dayName(week)}`) : "No service date"}</span>
      </button>
      <button type="button" className="ghost" onClick={() => onOpen("")}>
        Change unit
      </button>
      {sign && week ? (
        <p>
          <b>{sign === "soon" ? "Service next week" : now >= weekStart(week, 1) ? "Service overdue" : "Service this week"}</b>
          Empty the cab. Due by {last}
          {u.checked ? `, last done ${dayName(u.checked)}` : ""}.
        </p>
      ) : null}
    </div>
  );
}

const isoDay = (t: number) => new Date(t).toLocaleDateString("sv");
const fromIso = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`).getTime() : null);

/** The due week as an entry for the phone's own calendar, which can ring while this app is closed. */
function calendarFile(reg: string, week: number): string {
  const day = (t: number) => isoDay(t).replace(/-/g, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Cab Card//Service//EN",
    "BEGIN:VEVENT",
    `UID:service-${reg}-${day(week)}@cab-card`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`,
    `DTSTART;VALUE=DATE:${day(week)}`,
    `DTEND;VALUE=DATE:${day(dayStart(week, 7))}`,
    `SUMMARY:Service this week: ${showReg(reg)}`,
    "DESCRIPTION:Empty the cab before the unit goes in.",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Unit service",
    "TRIGGER:-P2D",
    "END:VALARM",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Unit service",
    "TRIGGER:PT12H",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/** Takes over a truck, or changes what is known about one. */
export function UnitView({ log, change, now, start, onDone }: { log: Log; change: Change; now: number; start: string; onDone: () => void }) {
  const shift = currentShift(log);
  const [reg, setReg] = useState(showReg(start));
  const known = unitOf(log, start);
  const [checked, setChecked] = useState(known?.checked ? isoDay(known.checked) : "");
  const [due, setDue] = useState<number | null>(known?.due ?? null);
  const [temp, setTemp] = useState(known?.temp ?? false);
  const [from, setFrom] = useState(clock(now));
  const [words, setWords] = useState("");
  const [msg, setMsg] = useState("");
  const id = tidyReg(reg);
  const same = id !== "" && id === log.unit;
  const midShift = !!shift?.units?.length && !same;
  const unit: Unit = { reg: id, checked: temp ? null : fromIso(checked), due: temp ? null : due, temp };
  const week = serviceWeek(unit);

  const fill = (u: Unit) => {
    setReg(showReg(u.reg));
    setChecked(u.checked ? isoDay(u.checked) : "");
    setDue(u.due);
    setTemp(u.temp);
    setMsg("");
  };
  const type = (v: string) => {
    setReg(v.toUpperCase());
    setMsg("");
    // A truck that comes back brings its dates along.
    const back = unitOf(log, tidyReg(v));
    if (back) fill(back);
  };

  function save(): string {
    if (!id) return "Type the registration.";
    if (unit.checked && unit.checked > now) return "The last inspection is in the future.";
    if (same) change((l) => putUnit(l, unit));
    else {
      const at = midShift && shift ? nextClock(shift.start, from) : now;
      if (at === null) return "Set the time of the change.";
      if (at > now + 60_000) return "The change is in the future.";
      const uses = shift?.units ?? [];
      if (midShift && uses.length && at <= uses[uses.length - 1].at) return `The change has to be after ${clock(uses[uses.length - 1].at)}.`;
      change((l) => takeUnit(l, unit, at, words.trim()));
    }
    onDone();
    return "";
  }

  function toCalendar() {
    if (!week) return;
    const url = URL.createObjectURL(new Blob([calendarFile(id, week)], { type: "text/calendar" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `service-${id}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg("Open the downloaded file to put it in your calendar.");
  }

  const others = [...log.units].reverse().filter((u) => u.reg !== id);
  return (
    <>
      <div className="month left">
        <button type="button" className="ghost" aria-label="Back" onClick={onDone}>
          {"\u2039"}
        </button>
        <b>{start ? "Unit" : log.unit ? "Change unit" : "Add unit"}</b>
      </div>
      <div className="unit-form">
        <label>
          <span className="fine">Registration</span>
          <input {...pad("text")} className="reg-input" aria-label="Registration" autoCapitalize="characters" autoComplete="off" value={reg} readOnly={!!start} onChange={(e) => type(e.target.value)} />
        </label>
        <div className="drive-kind">
          <button type="button" className={temp ? "chip" : "chip on"} onClick={() => setTemp(false)}>
            Mine until service
          </button>
          <button type="button" className={temp ? "chip on" : "chip"} onClick={() => setTemp(true)}>
            Temporary
          </button>
        </div>
        {temp ? null : (
          <label>
            <span className="fine">Last 8-week inspection</span>
            <DateField
              label="Last inspection"
              max={isoDay(now)}
              value={checked}
              onChange={(day) => {
                setChecked(day);
                setDue(null);
                setMsg("");
              }}
            />
          </label>
        )}
        {week ? (
          <div className="due-week">
            <button type="button" className="ghost" aria-label="One week earlier" onClick={() => setDue(weekStart(week, -1))}>
              {"\u2039"}
            </button>
            <p>
              <span className="fine">Next service, week of</span>
              <b>{dayName(week)}</b>
            </p>
            <button type="button" className="ghost" aria-label="One week later" onClick={() => setDue(weekStart(week, 1))}>
              {"\u203a"}
            </button>
          </div>
        ) : null}
        {midShift ? (
          <div className="unit-from">
            <label>
              <span className="fine">Changed at</span>
              <TimeField label="Changed at" value={from} onChange={(t) => (setMsg(""), setFrom(t))} />
            </label>
            <label>
              <span className="fine">Why</span>
              <input {...pad("text")} aria-label="Why" maxLength={200} autoComplete="off" placeholder="e.g. breakdown" value={words} onChange={(e) => setWords(e.target.value)} />
            </label>
          </div>
        ) : null}
      </div>
      {msg ? <p className="link-msg">{msg}</p> : null}
      <div className="time-buttons">
        <button type="button" className="solid" disabled={!id} onClick={() => setMsg(save())}>
          {same ? "Save" : "Use this unit"}
        </button>
        {week && id ? (
          <button type="button" className="ghost" onClick={toCalendar}>
            Add to phone calendar
          </button>
        ) : null}
        {start && !same ? <Sure label="Delete unit" ask="Tap again: delete" className="ghost" onYes={() => (change((l) => ({ ...l, units: l.units.filter((u) => u.reg !== start) })), onDone())} /> : null}
      </div>
      {!start && others.length ? (
        <>
          <p className="fine unit-list">Units so far</p>
          <div className="lines">
            {others.map((u) => (
              <button key={u.reg} type="button" className="line" onClick={() => fill(u)}>
                <b className="wide">{showReg(u.reg)}</b>
                <span />
                <i>{u.reg === log.unit ? "in use" : u.temp ? "temporary" : ""}</i>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}
