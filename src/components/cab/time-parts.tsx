import { locale } from "@/i18n/lang";
import { useEffect, useState } from "react";
import { pad } from "@/components/cab/keypad";
import { type Drove, HOUR, type Log, type Shift, clock, dayDriveMax, driving, floorMin, readDrive, span } from "@/lib/cab/shift-log";

/** Small pieces the Time pages share. */

/** A button that asks for a second tap. */
export function Sure({ label, ask, className, onYes }: { label: string; ask: string; className: string; onYes: () => void }) {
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

export function Fact({ label, value, hot }: { label: string; value: string; hot?: boolean }) {
  return (
    <div className={hot ? "time-card hot" : "time-card"}>
      <span className="fine">{label}</span>
      <b>{value}</b>
    </div>
  );
}

/* ---------- Driving time ---------- */

/** What was chosen last time: does the tacho show the time since the last break, or of the whole shift? */
const WHOLE_KEY = "cab-drive-whole";

export function wholeShift(): boolean {
  try {
    return localStorage.getItem(WHOLE_KEY) === "1";
  } catch {
    return false;
  }
}

export function DriveKind({ whole, onChange }: { whole: boolean; onChange: (whole: boolean) => void }) {
  return (
    <div className="drive-kind">
      {[false, true].map((w) => (
        <button
          key={String(w)}
          type="button"
          className={w === whole ? "chip on" : "chip"}
          onClick={() => {
            try {
              localStorage.setItem(WHOLE_KEY, w ? "1" : "0");
            } catch {
              /* only the choice is not remembered */
            }
            onChange(w);
          }}
        >
          {w ? "Whole shift" : "Since break"}
        </button>
      ))}
    </div>
  );
}

/** Puts the colon in while typing: 350 becomes 3:50. */
function driveText(text: string): string {
  const d = text.replace(/\D/g, "").replace(/^0+(?=\d{3})/, "").slice(0, 4);
  return d.length > 2 ? `${d.slice(0, -2)}:${d.slice(-2)}` : d;
}

export function DriveInput({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter?: () => void }) {
  return (
    <input
      className="drive-input"
      {...pad("num")}
      autoComplete="off"
      enterKeyHint="done"
      placeholder="0:00"
      aria-label="Driving time on the tacho"
      value={value}
      onChange={(e) => onChange(driveText(e.target.value))}
      onKeyDown={(e) => {
        if (e.key === "Enter") onEnter?.();
      }}
    />
  );
}

/** One number off the tacho, at a break or after the shift. Leaving it empty is fine. */
export function DriveCard({ onSave }: { onSave: (d: Drove) => string }) {
  const [text, setText] = useState("");
  const [whole, setWhole] = useState(wholeShift);
  const [msg, setMsg] = useState("");
  const save = () => {
    const ms = readDrive(text);
    setMsg(ms === null ? "Type it like 3:50." : onSave({ ms, whole }));
  };
  return (
    <div className="drive-card">
      <div>
        <span>Driving on the tacho</span>
        <DriveInput
          value={text}
          onChange={(v) => {
            setMsg("");
            setText(v);
          }}
          onEnter={save}
        />
        <button type="button" className="solid" disabled={!text} onClick={save}>
          OK
        </button>
      </div>
      <DriveKind whole={whole} onChange={setWhole} />
      {msg ? <p className="link-msg warn">{msg}</p> : null}
    </div>
  );
}

/** Driven so far and what is left of the day. */
export function DriveFacts({ log, s, now }: { log: Log; s: Shift; now: number }) {
  const d = driving(s, now);
  if (d.total === null) return null;
  const { max, hot } = dayDriveMax(log, s, now);
  return (
    <>
      <Fact label={`Driven, at ${clock(d.at)}`} value={`${span(d.total)}${d.gap ? "+" : ""}`} hot={hot} />
      <Fact label={`Left of ${max / HOUR} h`} value={d.gap ? "--" : span(max - floorMin(d.total))} hot={hot} />
    </>
  );
}

export const dayName = (t: number) => new Date(t).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
