import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { DateField, TimeField } from "@/components/cab/keypad";
import { DeleteButton, Notice } from "./notice";
import { useClosures } from "./use-closures";
import { useMarks } from "./use-marks";
import { type MarkHit, markDay, markText, marksOn } from "@/lib/cab/marks";
import { isSerious, nextTime, tripFrom } from "@/lib/cab/closures";
import { type Height, type RouteAnswer, type SavedRoute, feetText, heightFault, inchesOf } from "@/lib/cab/truck-map";
import { MAP_ID, roadNames, roadRows, watchLines, watchReport, watchVerdict } from "@/lib/cab/watch";

const clockNow = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** An unchanged list goes to the panel again only after this: the panel repaints for it. */
const SAME_MS = 30 * 60_000;

/** Watches the saved route that is picked on the Roads page. Null when none is. */
export function useMapWatch(o: { routes: SavedRoute[]; journeyId: string; team: string; now: Height | null; /** When the driver leaves; null for now. */ leaveMs: number | null; onlySerious: boolean; nowMs: number; /** A saved way with its heights looked up. */ onChecked: (route: string, choice: string, drawn: RouteAnswer, was: RouteAnswer) => void }) {
  const route = o.journeyId.startsWith(MAP_ID) ? o.routes.find((r) => MAP_ID + r.id === o.journeyId) : undefined;
  const chosen = route && (route.choices.find((c) => c.id === route.pick) ?? route.choices[0]);
  const lines = useMemo(() => route?.choices.map((c) => ({ id: c.id, drawn: c.drawn })) ?? [], [route]);
  const when = tripFrom(o.leaveMs, chosen?.drawn.seconds ?? 0, o.nowMs);
  const closures = useClosures(o.team, lines, when, o.nowMs);
  const { marks } = useMarks(o.team);
  const ownMarks = useMemo(() => Object.fromEntries(lines.map((l): [string, MarkHit[]] => [l.id, marksOn(l.drawn.line, marks)])), [lines, marks]);
  const fault = chosen && o.now ? heightFault(chosen.drawn, o.now) : "";

  // Ways saved before every sign was looked up, or for a lower trailer: looked up now, the chosen one first.
  const todo = route && o.now && o.team ? [chosen!, ...route.choices].find((c) => heightFault(c.drawn, o.now!) === "unchecked") : undefined;
  const [tries, setTries] = useState(0);
  const onChecked = useRef(o.onChecked);
  onChecked.current = o.onChecked;
  const [feet, inches] = [o.now?.feet, o.now?.inches];
  useEffect(() => {
    if (!route || !todo || feet === undefined || inches === undefined) return;
    let gone = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    import("@/lib/cab/draw-way")
      .then((d) => d.recheck(todo.drawn, { feet, inches }, o.team))
      .then((drawn) => !gone && onChecked.current(route.id, todo.id, drawn, todo.drawn))
      .catch(() => {
        if (!gone) again = setTimeout(() => setTries((n) => n + 1), 30_000);
      });
    return () => {
      gone = true;
      clearTimeout(again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route?.id, todo?.drawn, feet, inches, o.team, tries]);
  const report = useMemo(() => (route ? watchReport(route, closures.hits, o.now, o.onlySerious, o.nowMs) : null), [route, closures.hits, o.now, o.onlySerious, o.nowMs]);
  const state = { checking: !!o.team && closures.checking, missing: closures.missing, at: closures.at, fault, low: chosen?.drawn.low };
  const panel = report ? watchLines(report, state) : [];

  const sig = route && !state.checking ? JSON.stringify([route.id, chosen?.id, panel]) : "";
  const last = useRef({ sig: "", at: 0 });
  const [updated, setUpdated] = useState("--");
  useEffect(() => {
    if (!sig) return setUpdated("--");
    if (sig === last.current.sig && Date.now() - last.current.at < SAME_MS) return;
    last.current = { sig, at: Date.now() };
    setUpdated(clockNow());
  }, [sig, o.nowMs]);

  if (!route || !report) return null;
  return { route, chosen: chosen!, when, report, rows: roadRows(report, state), lines: panel, updated, state, closures, marks: ownMarks, verdict: watchVerdict(route, report, state, o.now), feed: { live: !state.missing.live, closures: !state.missing.planned, tfl: !state.missing.london } };
}
export type MapWatch = NonNullable<ReturnType<typeof useMapWatch>>;

const two = (n: number) => String(n).padStart(2, "0");

/** When the driver leaves. Watching starts from then. */
export function LeaveAt({ leaveMs, planned, endMs, onChange }: { leaveMs: number | null; planned: boolean; endMs: number; onChange: (ms: number | null) => void }) {
  const d = planned && leaveMs !== null ? new Date(leaveMs) : null;
  const end = new Date(endMs);
  return (
    <>
      <div className="chips trip-time">
        <span className="fine">Leaving</span>
        <button type="button" className={d ? "chip" : "chip on"} onClick={() => onChange(null)}>
          Now
        </button>
        <TimeField
          whole
          label="Leaving at"
          className={d ? "on" : ""}
          value={d ? `${two(d.getHours())}:${two(d.getMinutes())}` : ""}
          onChange={(t) => onChange(t ? nextTime(t, Date.now()) : null)}
        />
        {d ? (
          <DateField
            whole
            label="Day"
            value={`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`}
            onChange={(iso) => {
              const [y, m, day] = iso.split("-").map(Number);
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
export function MapWatchSheet({ watch: w, now, onPick, onMap, onAlt, onDelete, children }: { watch: MapWatch; now: Height | null; onPick: (choice: string) => void; onMap: () => void; /** Other ways, closure or not. */ onAlt: () => void; onDelete: () => void; /** When the driver leaves. */ children?: ReactNode }) {
  const names = roadNames(w.chosen.drawn.roads, w.chosen.drawn.metres);
  const ready = !w.state.checking && !w.state.missing.planned;
  const shown = w.report.variants[0];
  const spare = ready && w.report.pick > 0 && !w.report.allBlocked ? w.report.variants[w.report.pick].variant : null;
  const told = (
    <>
      <strong>{w.verdict.head}</strong>
      {shown.serious.length && !w.state.fault
        ? w.rows
            .filter((r) => r.hot && r.when)
            .slice(0, 3)
            .map((r, i, all) => (
              <p key={i} className="where">
                {all.length > 1 ? `${r.road} ${r.what} ${r.when} \u00b7 ` : ""}
                {r.where}
              </p>
            ))
        : null}
      <p>{w.verdict.sub}</p>
    </>
  );
  const id = JSON.stringify([w.route.id, w.chosen.id, w.verdict.head, ready && shown.serious.map((h) => [h.event.id, h.event.where])]);
  return (
    <>
      {/* A fault with the heights stays told until it is drawn again. */}
      {w.verdict.tone === "hot" && !w.state.fault ? (
        <Notice key={id} id={id} head={w.verdict.head} className="verdict hot">
          {told}
          {shown.serious.length ? (
            <div className="verdict-keys">
              {spare ? (
                <button type="button" className="solid" onClick={() => onPick(spare.id)}>
                  Use {spare.name.toLowerCase()}
                </button>
              ) : null}
              <button type="button" className={spare ? "ghost" : "solid"} onClick={onAlt}>
                Find a way round
              </button>
            </div>
          ) : null}
        </Notice>
      ) : (
        <div className={`verdict ${w.verdict.tone}`}>{told}</div>
      )}
      {children}
      {(w.marks[w.chosen.id] ?? []).map((m) => (
        <article key={m.id} className="event own">
          <strong>{markText(m, w.chosen.drawn.roads)}</strong>
          <p>A driver's warning. {markDay(m)}</p>
        </article>
      ))}
      <p className="leg-line">{names.join(" \u2192 ") || `${Math.round(w.chosen.drawn.metres / 1609.344)} miles`}</p>
      <div className="route-keys">
        <button type="button" className="ghost" onClick={onMap}>
          Map
        </button>
        <button type="button" className="ghost" onClick={onAlt}>
          Other ways
        </button>
        <DeleteButton key={w.route.id} onDelete={onDelete} />
      </div>
      {w.route.choices.length > 1 ? (
        <div className="route-list">
          {w.route.choices.map((c, i) => {
            const low = now ? heightFault(c.drawn, now) : "";
            const hits = w.closures.hits[c.id] ?? [];
            const shut = hits.filter(isSerious).length;
            const on = c === w.chosen;
            return (
              <button type="button" key={c.id} aria-pressed={on} className={on ? "route-row on" : "route-row"} onClick={() => onPick(c.id)}>
                <b>ROUTE {i + 1}</b>
                <span>{low === "low" ? `low bridge ${feetText(c.drawn.low!.low)}` : low === "unchecked" ? "heights not checked" : low ? `drawn for ${feetText(inchesOf(c.drawn))}` : !ready ? "not checked" : shut ? `${shut} closed` : "no known closure"}{w.marks[c.id]?.length ? `, ${w.marks[c.id].length} ${w.marks[c.id].length === 1 ? "warning" : "warnings"}` : ""}</span>
                {on ? <i>USING</i> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {shown.hits.map((h, i) => {
        const head = `${h.event.road} \u00b7 ${h.event.where}`;
        const text = (
          <>
            <strong>{head}</strong>
            <p>{h.event.detail}</p>
          </>
        );
        const key = `${h.event.id}-${h.event.where}-${i}`;
        return h.serious ? (
          <Notice key={key} id={`${w.chosen.id}-${h.event.id}-${h.event.where}`} head={`${h.event.kind} ${head}`} className="event serious">
            {text}
          </Notice>
        ) : (
          <article key={key} className="event">
            {text}
          </article>
        );
      })}
      <p className="fine">National Highways and TfL. Other roads are not watched. The road sign decides.</p>
    </>
  );
}
