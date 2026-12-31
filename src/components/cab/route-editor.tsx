/** The roads of a trip as a list: pick the road, tap where you join, tap where you leave. No typing. */
import { useEffect, useRef, useState } from "react";
import { COMMON_ROADS, cleanRoadName, dirBetween, dirName, flipDir, legText, parseLegs, placeLabel, wayBack, type Dir, type Leg, type TripTime } from "@/lib/cab/route";
import { meetsOf, nodeMeeting, roadInfo } from "@/lib/cab/road-nodes";

type Row = { line: string; leg: Leg | null };

function rowsOf(text: string): Row[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const { legs, errors } = parseLegs(line);
      return { line, leg: errors.length ? null : (legs[0] ?? null) };
    });
}

function legWords(leg: Leg): string {
  if (leg.from !== null && leg.to !== null) return `${placeLabel(leg.from)} → ${placeLabel(leg.to)}`;
  return leg.words.length ? `near ${leg.words.join(", ")}` : "Whole road";
}

/** Roads the driver can turn onto where the leg before this one ends, with the place where the two meet. */
function nextRoads(leg: Leg | null): { road: string; from: string | null }[] {
  if (!leg?.to) return [];
  const label = placeLabel(leg.to);
  return meetsOf(leg.road, label).filter((road) => cleanRoadName(road)).map((road) => ({ road, from: nodeMeeting(road, leg.road, label) }));
}

export function RouteEditor({ text, onChange, onEditing }: { text: string; onChange: (text: string) => void; onEditing?: (on: boolean) => void }) {
  /** The row being picked: its index, or the length of the list for a new one. */
  const [open, setOpen] = useState<number | null>(null);
  const [start, setStart] = useState<{ road: string; from: string | null } | null>(null);
  const rows = rowsOf(text);
  const show = (index: number | null, first: { road: string; from: string | null } | null = null) => {
    setStart(first);
    setOpen(index);
    onEditing?.(index !== null);
  };
  const write = (next: Row[]) => onChange(next.map((r) => r.line).join("\n"));

  if (open !== null) {
    const row = rows[open];
    const before = rows[open - 1]?.leg ?? null;
    return (
      <LegPicker
        key={`${open}-${start?.road ?? ""}`}
        leg={row?.leg ?? null}
        start={start}
        near={nextRoads(before)}
        used={rows.map((r) => r.leg?.road).filter((r): r is string => !!r)}
        onCancel={() => show(null)}
        onRemove={
          row
            ? () => {
                write(rows.filter((_, i) => i !== open));
                show(null);
              }
            : undefined
        }
        onSave={(leg, next) => {
          const list = [...rows];
          list[open] = { line: legText(leg), leg };
          write(list);
          show(next ? open + 1 : null, next);
        }}
        last={open >= rows.length - 1}
      />
    );
  }

  return (
    <div className="legs">
      {rows.map((r, i) => (
        <button type="button" key={`${i}-${r.line}`} className={r.leg ? "leg" : "leg bad"} onClick={() => show(i)}>
          <b>{r.leg?.road ?? "?"}</b>
          <span>
            {r.leg ? legWords(r.leg) : r.line}
            <small>
              {!r.leg ? "Not readable. Tap to pick it again." : r.leg.from === null && !r.leg.words.length ? "Tap to pick where you join and leave" : r.leg.dir ? dirName(r.leg.dir) : "both ways"}
            </small>
          </span>
          <i>›</i>
        </button>
      ))}
      <button type="button" className="leg-add" disabled={rows.length >= 20} onClick={() => show(rows.length)}>
        {rows.length ? "+ Add next road" : "+ Add first road"}
      </button>
      {rows.length ? (
        <button type="button" className="ghost" onClick={() => onChange(wayBack(text))}>
          ⇅ Way back
        </button>
      ) : null}
    </div>
  );
}

function LegPicker(props: {
  leg: Leg | null;
  start: { road: string; from: string | null } | null;
  near: { road: string; from: string | null }[];
  used: string[];
  last: boolean;
  onSave: (leg: Leg, next: { road: string; from: string | null } | null) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const { leg, start, near, used, last } = props;
  const label = (id: string | null | undefined) => (id ? placeLabel(id) : null);
  const [road, setRoad] = useState<string | null>(leg?.road ?? start?.road ?? null);
  const [from, setFrom] = useState<string | null>(label(leg?.from) ?? start?.from ?? null);
  const [to, setTo] = useState<string | null>(label(leg?.to));
  const [dir, setDir] = useState<Dir | null>(leg?.dir ?? null);
  const [other, setOther] = useState(false);
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState(leg?.words.join(", ") ?? "");
  const top = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const info = road ? roadInfo(road) : undefined;

  useEffect(() => {
    top.current?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(() => {
    // A join already known may be far down the list, so bring it into view.
    if (road && from && !to) grid.current?.querySelector(".on")?.scrollIntoView({ block: "center" });
  }, [road]); // eslint-disable-line react-hooks/exhaustive-deps

  function pickRoad(name: string, at: string | null = null) {
    setRoad(name);
    setFrom(at);
    setTo(null);
    setDir(null);
    setWords("");
    setOther(false);
  }
  function tap(id: string) {
    if (!road) return;
    if (!from || to) {
      setFrom(id);
      setTo(null);
      setDir(null);
    } else if (id === from) {
      setFrom(null);
    } else {
      setTo(id);
      setDir(dirBetween(road, from, id));
    }
  }

  const bare = (id: string) => id.replace(/^J(?=\d)/, "");
  const placed = !!(road && from && to);
  const done: Leg | null = !road
    ? null
    : placed
      ? { road, from: bare(from as string), to: bare(to as string), dir, words: [] }
      : { road, from: null, to: null, dir, words: words.split(",").map((w) => w.replace(/[>@#\n]/g, " ").trim().toLowerCase()).filter(Boolean) };
  const next = placed && last ? nextRoads(done) : [];
  const roads = [...new Set([...near.map((n) => n.road), ...used, ...COMMON_ROADS])].filter((r) => r !== road);
  const typedRoad = cleanRoadName(typed);
  const nodes = info?.nodes ?? [];
  const at = (id: string | null) => nodes.findIndex((n) => n.id === id);
  const between = (i: number) => {
    if (!placed || !info) return false;
    const [a, b] = dir === info.up ? [at(from), at(to)] : [at(to), at(from)];
    return a <= b ? i > a && i < b : i > a || i < b;
  };

  return (
    <div className="picker" ref={top}>
      <p className="step">{road ? "Road" : "Which road?"}</p>
      <div className="chips">
        {road && !other ? (
          <>
            <span className="chip on">{road}</span>
            <button type="button" className="chip" onClick={() => setOther(true)}>
              Change
            </button>
            <button type="button" className="chip" onClick={props.onCancel}>
              Cancel
            </button>
          </>
        ) : (
          <>
            {roads.map((r) => (
              <button type="button" key={r} className={near.some((n) => n.road === r) ? "chip near" : "chip"} onClick={() => pickRoad(r, near.find((n) => n.road === r)?.from ?? null)}>
                {r}
              </button>
            ))}
            <span className="shift-row road-type">
              <input aria-label="Another road" value={typed} placeholder="Other, e.g. A46" maxLength={8} autoCapitalize="characters" autoCorrect="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
              <button type="button" className="ghost" disabled={!typedRoad} onClick={() => typedRoad && pickRoad(typedRoad)}>
                OK
              </button>
            </span>
          </>
        )}
      </div>

      {road && !other && nodes.length ? (
        <>
          <p className="step">{!from ? "Tap where you join" : !to ? "Now tap where you leave" : "Your stretch"}</p>
          <div className="nodes" ref={grid}>
            {nodes.map((n, i) => (
              <button type="button" key={n.id} className={n.id === from ? "node on" : n.id === to ? "node end" : between(i) ? "node mid" : "node"} onClick={() => tap(n.id)}>
                {n.id}
                <small>{n.meets}</small>
              </button>
            ))}
          </div>
        </>
      ) : null}
      {road && !other && !nodes.length ? (
        <div className="field">
          <label htmlFor="leg-words">Places on your part of the {road}, if you know them</label>
          <input id="leg-words" value={words} maxLength={120} placeholder="Coventry, M69" onChange={(e) => setWords(e.target.value)} />
        </div>
      ) : null}

      {road && !other ? (
        <div className="picker-foot">
          {placed && done ? (
            <p className="picked">
              <b>{road}</b> {legWords(done)} <span>{dir ? dirName(dir) : ""}</span>
              {info?.ring && dir ? (
                <button type="button" className="ghost small" onClick={() => setDir(flipDir(dir))}>
                  Other way round
                </button>
              ) : null}
            </p>
          ) : null}
          {next.map((n) => (
            <button type="button" key={n.road} className="solid" onClick={() => done && props.onSave(done, n)}>
              Add, then {n.road}
              {n.from ? ` from ${n.from}` : ""}
            </button>
          ))}
          {placed || !nodes.length ? (
            <button type="button" className={next.length ? "ghost" : "solid"} onClick={() => done && props.onSave(done, null)}>
              {props.onRemove ? "Save" : "Add"}
            </button>
          ) : (
            <button type="button" className="ghost" onClick={() => props.onSave({ road, from: null, to: null, dir: null, words: [] }, null)}>
              Use the whole {road}
            </button>
          )}
        </div>
      ) : null}
      <div className="status-line">
        {road && !other ? null : (
          <button type="button" className="ghost" onClick={props.onCancel}>
            Cancel
          </button>
        )}
        {props.onRemove ? (
          <button type="button" className="ghost" onClick={props.onRemove}>
            Remove this road
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function TripHours({ trip, onChange }: { trip: TripTime; onChange: (trip: TripTime) => void }) {
  return (
    <>
      <p className="step">When do you drive?</p>
      <div className="chips trip-time">
        <button type="button" className={trip.on ? "chip" : "chip on"} onClick={() => onChange({ ...trip, on: false })}>
          Now
        </button>
        <button type="button" className={trip.on ? "chip on" : "chip"} onClick={() => onChange({ ...trip, on: true })}>
          {trip.from} – {trip.to}
        </button>
        {trip.on ? (
          <span className="shift-row">
            <input type="time" aria-label="Start" value={trip.from} onChange={(e) => e.target.value && onChange({ ...trip, from: e.target.value })} />
            <input type="time" aria-label="End" value={trip.to} onChange={(e) => e.target.value && onChange({ ...trip, to: e.target.value })} />
          </span>
        ) : null}
      </div>
    </>
  );
}
