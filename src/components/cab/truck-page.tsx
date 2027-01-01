import { useState } from "react";
import { HeightChips } from "@/components/cab/sign";
import { UnitView } from "@/components/cab/time-unit";
import { type Log, setTruckHeight, showReg, unitOf } from "@/lib/cab/shift-log";
import type { TruckHeight } from "@/lib/cab/truck";

export const truckText = (h: TruckHeight | undefined) => (h ? `${h.feet}'${h.inches}"` : "not set");

/** Settings: the height of each truck without a trailer. */
export function TruckPage({ log, change, shared, looking }: { log: Log; change: (c: (log: Log) => Log) => void; shared: boolean; looking: string }) {
  const [swap, setSwap] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  if (swap) return <UnitView log={log} change={change} now={Date.now()} start="" onDone={() => setSwap(false)} />;
  const mine = unitOf(log, log.unit);
  const others = [...log.units].reverse().filter((u) => u.reg !== log.unit);
  const row = (reg: string, h: TruckHeight | undefined) => (
    <div key={reg}>
      <div className="trailer-row">
        <b>
          <span translate="no">{showReg(reg)}</span> {"\u2192"} <span>{!h && looking === reg ? "looking\u2026" : truckText(h)}</span>
        </b>
        <div className="status-line">
          <button type="button" className="ghost" onClick={() => setEdit(edit === reg ? null : reg)}>
            {edit === reg ? "Close" : h ? "Change" : "Set"}
          </button>
        </div>
      </div>
      {edit === reg ? <Edit key={`${reg} ${h?.at ?? 0}`} h={h} onSave={(feet, inches) => (change((l) => setTruckHeight(l, reg, { feet, inches, at: Date.now(), hot: true })), setEdit(null))} /> : null}
    </div>
  );
  return (
    <>
      <p className="fine">The height without a trailer, shown as SOLO. Read it on the sign in the cab. It goes to the panel only when you send it.</p>
      <div className="field">
        <label>Truck in use</label>
      </div>
      {mine ? row(mine.reg, mine.h) : <p className="fine">No unit yet</p>}
      <div className="status-line">
        <button type="button" className={mine ? "ghost" : "solid"} onClick={() => setSwap(true)}>
          {mine ? "Change unit" : "Add unit"}
        </button>
      </div>
      {others.length ? (
        <>
          <div className="field">
            <label>Trucks before</label>
          </div>
          {others.map((u) => row(u.reg, u.h))}
        </>
      ) : null}
      <p className="fine">{shared ? "The team shares the heights. Nobody can see the registrations." : "Kept on this phone only. With a team code the team shares the heights."}</p>
    </>
  );
}

function Edit({ h, onSave }: { h: TruckHeight | undefined; onSave: (feet: number, inches: number) => void }) {
  const [feet, setFeet] = useState<number | null>(h?.feet ?? null);
  const [inches, setInches] = useState<number | null>(h?.inches ?? null);
  return (
    <>
      <HeightChips feet={feet} inches={inches} locked={false} truck onFeet={setFeet} onInches={setInches} />
      <div className="status-line">
        <button type="button" className="solid" disabled={feet === null || inches === null} onClick={() => feet !== null && inches !== null && onSave(feet, inches)}>
          Save
        </button>
      </div>
    </>
  );
}
