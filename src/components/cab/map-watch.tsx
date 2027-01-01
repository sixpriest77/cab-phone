import { useEffect, useMemo, useRef, useState } from "react";
import { useClosures } from "./use-closures";
import { isSerious, nextTime, tripFrom } from "@/lib/cab/closures";
import { type Height, type SavedRoute, feetText, inchesOf, tooLowFor } from "@/lib/cab/truck-map";
import { MAP_ID, roadNames, watchLines, watchReport, watchVerdict } from "@/lib/cab/watch";

const clockNow = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** An unchanged list goes to the panel again only after this: the panel repaints for it. */
const SAME_MS = 30 * 60_000;

/** Watches the saved route that is picked on the Roads page. Null when a typed one is. */
export function useMapWatch(o: { routes: SavedRoute[]; journeyId: string; team: string; now: Height | null; /** When the driver leaves; null for now. */ leaveMs: number | null; onlySerious: boolean; nowMs: number }) {
  const route = o.journeyId.startsWith(MAP_ID) ? o.routes.find((r) => MAP_ID + r.id === o.journeyId) : undefined;
  const chosen = route && (route.choices.find((c) => c.id === route.pick) ?? route.choices[0]);
  // Fresh accidents only for the way that is driven: that allowance grows with every mile.
  const lines = useMemo(() => route?.choices.map((c) => ({ id: c.id, drawn: c.drawn, live: c === chosen })) ?? [], [route, chosen]);
  const when = tripFrom(o.leaveMs, chosen?.drawn.seconds ?? 0, o.nowMs);
  const closures = useClosures(o.team, lines, when, o.nowMs);
  const old = !!chosen && !!o.now && tooLowFor(chosen.drawn, o.now);
  const report = useMemo(() => (route ? watchReport(route, closures.hits, o.now, o.onlySerious, o.nowMs) : null), [route, closures.hits, o.now, o.onlySerious, o.nowMs]);
  const state = { state: o.team ? closures.state : ("failed" as const), liveFailed: closures.liveFailed, at: closures.at, old };
  const panel = report ? watchLines(report, state) : [];

  const sig = route && state.state !== "checking" ? JSON.stringify([route.id, chosen?.id, panel]) : "";
  const last = useRef({ sig: "", at: 0 });
  const [updated, setUpdated] = useState("--");
  useEffect(() => {
    if (!sig) return setUpdated("--");
    if (sig === last.current.sig && Date.now() - last.current.at < SAME_MS) return;
    last.current = { sig, at: Date.now() };
    setUpdated(clockNow());
  }, [sig, o.nowMs]);

  if (!route || !report) return null;
  return { route, chosen: chosen!, when, report, lines: panel, updated, state, closures, verdict: watchVerdict(route, report, state, o.now), feed: { live: true, closures: state.state === "ok", tfl: false } };
}
export type MapWatch = NonNullable<ReturnType<typeof useMapWatch>>;

const two = (n: number) => String(n).padStart(2, "0");

/** When the driver leaves. Watching starts from then. */
export function LeaveAt({ leaveMs, planned, endMs, onChange }: { leaveMs: number | null; planned: boolean; endMs: number; onChange: (ms: number | null) => void }) {
  const d = planned && leaveMs !== null ? new Date(leaveMs) : null;
  const end = new Date(endMs);
  return (
    <>
      <p className="step">When do you leave?</p>
      <div className="chips trip-time">
        <button type="button" className={d ? "chip" : "chip on"} onClick={() => onChange(null)}>
          Now
        </button>
        <input
          type="time"
          aria-label="Leaving at"
          className={d ? "on" : ""}
          value={d ? `${two(d.getHours())}:${two(d.getMinutes())}` : ""}
          onChange={(e) => onChange(e.target.value ? nextTime(e.target.value, Date.now()) : null)}
        />
        {d ? (
          <input
            type="date"
            aria-label="Day"
            value={`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`}
            onChange={(e) => {
              const [y, m, day] = e.target.value.split("-").map(Number);
              if (y && m && day) onChange(new Date(y, m - 1, day, d.getHours(), d.getMinutes()).getTime());
            }}
          />
        ) : null}
      </div>
      <p className="fine">
        Watching the route until {two(end.getHours())}:{two(end.getMinutes())}.
      </p>
    </>
  );
}

/** The picked route: its roads, what is shut, and the spares. */
export function MapWatchSheet({ watch: w, now, onPick, onMap }: { watch: MapWatch; now: Height | null; onPick: (choice: string) => void; onMap: () => void }) {
  const names = roadNames(w.chosen.drawn.roads, w.chosen.drawn.metres);
  const ready = w.state.state === "ok";
  const shown = w.report.variants[0];
  return (
    <>
      <div className={`verdict ${w.verdict.tone}`}>
        <strong>{w.verdict.head}</strong>
        <p>{w.verdict.sub}</p>
      </div>
      <div className="shift-row">
        <span className="leg-line">{names.join(" \u2192 ") || `${Math.round(w.chosen.drawn.metres / 1609.344)} miles`}</span>
        <button type="button" className="ghost" onClick={onMap}>
          Map
        </button>
      </div>
      {w.route.choices.length > 1 ? (
        <div className="route-list">
          {w.route.choices.map((c, i) => {
            const low = !!now && tooLowFor(c.drawn, now);
            const hits = w.closures.hits[c.id] ?? [];
            const shut = hits.filter(isSerious).length;
            const on = c === w.chosen;
            return (
              <button type="button" key={c.id} aria-pressed={on} className={on ? "route-row on" : "route-row"} onClick={() => onPick(c.id)}>
                <b>ROUTE {i + 1}</b>
                <span>{low ? `drawn for ${feetText(inchesOf(c.drawn))}` : !ready ? "not checked" : shut ? `${shut} closed` : "no known closure"}</span>
                {on ? <i>USING</i> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {shown.hits.map((h, i) => (
        <article key={`${h.event.id}-${i}`} className={h.serious ? "event serious" : "event"}>
          <strong>
            {h.event.road} {"\u00b7"} {h.event.where}
          </strong>
          <p>{h.event.detail}</p>
        </article>
      ))}
      <p className="fine">Not every closure is listed. The road sign decides.</p>
    </>
  );
}
