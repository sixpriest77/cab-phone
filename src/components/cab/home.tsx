import { type ReactNode, useEffect, useRef, useState } from "react";
import type { MapWatch } from "@/components/cab/map-watch";
import { type Kind, type Shown, Face38, type Turn } from "@/components/cab/face38";
import { type Log, type Shift, HOUR, allShifts, breakTime, clock, currentShift, nextUp, serviceSign, worked } from "@/lib/cab/shift-log";
import { type Wx, type WxIcon, type WxWindow, HOT_MPH, wxWindows } from "@/lib/cab/weather";

/** The main page: the big picture (the panel's, the roads, the weather or the working time) and the buttons that turn it. */

/** What takes turns on the picture, and how long each stays, in seconds (0: the height page only). */
export type Pic = { every: number; roads: boolean; weather: boolean; time: boolean };
export const PIC_TIMES = [0, 10, 20, 30, 60];
export const PIC_DEFAULT: Pic = { every: 20, roads: true, weather: true, time: true };

export function cleanPic(value: unknown): Pic {
  const p = (value ?? {}) as Partial<Pic>;
  return {
    every: PIC_TIMES.find((t) => t === p.every) ?? PIC_DEFAULT.every,
    roads: p.roads !== false,
    weather: p.weather !== false,
    time: p.time !== false,
  };
}

/** An older forecast is not weather any more: it leaves the picture, and its card says how old it is. */
const WX_OLD_MS = HOUR;
const fresh = (wx: Wx | null, now: number): wx is Wx => !!wx && now - wx.at < WX_OLD_MS;

const span = (ms: number) => `${Math.floor(ms / HOUR)}:${String(Math.floor((ms % HOUR) / 60_000)).padStart(2, "0")}`;
const shiftFacts = (s: Shift, now: number): [string, string][] => {
  const limit = s.start + 13 * HOUR;
  return [
    ["Started", clock(s.start)],
    ["Worked", span(worked(s, now))],
    ["Breaks", span(breakTime(s, now))],
    now < limit ? ["13 h ends", clock(limit)] : ["15 h ends", clock(limit + 2 * HOUR)],
  ];
};

type Facts = { watch: MapWatch | null; /** How many routes are saved. */ saved: number; wx: Wx | null; /** Looking for the place. */ busy: boolean; log: Log; now: number };

/** What the picture shows for a button. There is always something: with nothing to tell, what a tap on it does. */
function turnFor(kind: Kind, { watch, saved, wx, busy, log, now }: Facts): Turn {
  if (kind === "roads") {
    if (!watch) return { kind, title: saved ? "NO ROUTE PICKED" : "NO ROUTE YET", sub: saved ? "Tap here to pick one" : "Tap here to draw one" };
    if (watch.state.checking) return { kind, title: "CHECKING", sub: watch.route.name };
    return { kind, rows: watch.rows, updated: watch.updated };
  }
  if (kind === "weather") {
    if (busy && !wx) return { kind, title: "FINDING YOU", sub: "" };
    return wx ? { kind, wx, busy, old: !fresh(wx, now) } : { kind, title: "NO WEATHER YET", sub: "Tap here to get it" };
  }
  if (kind === "time") {
    const shift = currentShift(log);
    if (shift) return { kind, next: nextUp(shift, now), facts: shiftFacts(shift, now) };
    const last = allShifts(log).at(-1);
    const full = (last?.end ?? 0) + 11 * HOUR;
    return { kind, title: last?.end ? (now < full ? `11 H REST UNTIL ${clock(full)}` : "RESTED 11 H") : "NO SHIFT YET", sub: "Tap here for the working time" };
  }
  return { kind: "height" };
}

/** A page picked by hand stays this long, then the picture is on the height again. */
const HOLD_MS = 60_000;
/** The same when the pages do not change by themselves. */
const HOLD_STILL_MS = 5 * 60_000;

/** Which page the picture is on. A tap on a button turns it at once; left alone the pages take turns. */
export function useTurns(pic: Pic, /** The main page is in front. */ active: boolean, facts: Facts): [Kind, (k: Kind) => void] {
  const [at, setAt] = useState<{ kind: Kind; /** Counts the taps; 0: turned by itself. */ tap: number }>({ kind: "height", tap: 0 });
  const auto: Kind[] = ["height"];
  if (pic.roads && facts.watch && !facts.watch.state.checking) auto.push("roads");
  if (pic.weather && fresh(facts.wx, facts.now)) auto.push("weather");
  if (pic.time && currentShift(facts.log)) auto.push("time");
  const list = useRef(auto);
  list.current = auto;
  const turning = pic.every > 0;
  useEffect(() => {
    if (!active) return;
    if (at.tap) {
      const id = window.setTimeout(() => setAt({ kind: "height", tap: 0 }), turning ? HOLD_MS : HOLD_STILL_MS);
      return () => window.clearTimeout(id);
    }
    if (!turning) {
      if (at.kind !== "height") setAt({ kind: "height", tap: 0 });
      return;
    }
    const id = window.setTimeout(() => setAt({ kind: list.current[(list.current.indexOf(at.kind) + 1) % list.current.length], tap: 0 }), pic.every * 1000);
    return () => window.clearTimeout(id);
  }, [active, at, turning, pic.every]);
  return [at.kind, (kind) => setAt((a) => ({ kind, tap: a.tap + 1 }))];
}

/** Lying flat there is more height for the picture, so its pages are drawn taller and larger. */
function useFlat() {
  const query = "(orientation: landscape) and (max-height: 600px)";
  const [flat, setFlat] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(query);
    const go = () => setFlat(m.matches);
    go();
    m.addEventListener("change", go);
    return () => m.removeEventListener("change", go);
  }, []);
  return flat;
}

const TAP: Record<Kind, string> = { height: "Change trailer and height", roads: "Route settings", weather: "Refresh the place and the weather", time: "Working time" };
export function Picture({ p, kind, facts, onTap }: { p: Shown; kind: Kind; facts: Facts; onTap: () => void }) {
  return (
    <div className="pic">
      <Face38 p={p} turn={turnFor(kind, facts)} tall={useFlat()} label={TAP[kind]} onTap={onTap} />
    </div>
  );
}

type Key = { /** The picture is on this page. */ on: boolean; onTap: () => void };
function Card({ name, head, sub, tone, sign, on, onTap }: Key & { name: string; head: ReactNode; sub: string; tone: string; sign?: ReactNode }) {
  return (
    <button type="button" className={`now-card ${tone} ${on ? "on" : ""}`} aria-pressed={on} onClick={onTap}>
      <span className="now-card-text">
        <small>
          {name}
          {sign}
        </small>
        <b>{head}</b>
        <span className="now-card-sub">{sub}</span>
      </span>
    </button>
  );
}

export function HeightCard({ p, ...key }: Key & { p: Shown }) {
  return <Card name="Height" head={p.heightSet ? p.imperial : "Not set"} sub={p.heightSet ? p.trailer || "SOLO" : "Tap the picture to set it"} tone={p.heightSet ? "" : "idle"} {...key} />;
}

const sentence = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

export function RoadsCard({ watch, saved, ...key }: Key & { watch: MapWatch | null; saved: number }) {
  if (!watch) return <Card name="Roads" head={saved ? "No route picked" : "No route yet"} sub="" tone="idle" {...key} />;
  const { verdict, state, route } = watch;
  const gap = state.missing.planned || state.missing.live || state.missing.london;
  const when = state.checking ? "" : gap ? " \u00b7 not everything checked" : ` \u00b7 checked ${clock(state.at)}`;
  const own = watch.marks[watch.chosen.id]?.length ?? 0;
  const warned = own ? ` \u00b7 ${own} driver ${own === 1 ? "warning" : "warnings"}` : "";
  return <Card name="Roads" head={verdict.tone === "hot" ? verdict.head : sentence(verdict.head)} sub={`${route.name}${when}${warned}`} tone={verdict.tone} {...key} />;
}

export function TimeCard({ log, now, ...key }: Key & { log: Log; now: number }) {
  const service = serviceSign(log, now);
  const sign = service ? (
    <em className={service === "soon" ? "service-sign soon" : "service-sign"} role="img" aria-label="Unit service due">
      !
    </em>
  ) : null;
  const s = currentShift(log);
  const card = (head: string, sub: string, tone: string) => <Card name="Time" head={head} sub={sub} tone={tone} sign={sign} {...key} />;
  if (s) {
    const next = nextUp(s, now);
    return card(`${next.label} ${clock(next.at)}`, `Shift from ${clock(s.start)}`, next.tone || "due");
  }
  const last = allShifts(log).at(-1);
  if (!last?.end) return card("No shift yet", "", "idle");
  const full = last.end + 11 * HOUR;
  return card(now < full ? `11 h rest until ${clock(full)}` : "Rested 11 h", `Last shift ended ${clock(last.end)}`, now < full ? "due" : "ok");
}

const SKY: Record<WxIcon, string> = { sun: "clear", moon: "clear", part: "part cloud", partn: "part cloud", cloud: "cloud", fog: "fog", snow: "snow", storm: "storm", rain: "rain" };

function Sky({ w }: { w: WxWindow }) {
  return (
    <>
      {w.temp ?? "-"}
      {"\u00b0"} {SKY[w.icon]} {"\u00b7"} <span className="wide">gusts </span>
      {w.gust ?? "-"} mph
    </>
  );
}

export function WeatherCard({ wx, place, busy, trouble, now, ...key }: Key & { wx: Wx | null; place: string; busy: boolean; /** Why there is no position. */ trouble: string; now: number }) {
  if (!wx) return <Card name="Weather" head={busy ? "Finding you" : "No weather yet"} sub={trouble ? "No location" : ""} tone="idle" {...key} />;
  const { now: w } = wxWindows(wx);
  const old = now - wx.at >= WX_OLD_MS;
  return <Card name="Weather" head={<Sky w={w} />} sub={old ? `Old, from ${Math.round((now - wx.at) / HOUR) || 1} h ago` : place} tone={old ? "idle" : (w.gust ?? 0) >= HOT_MPH ? "due" : ""} {...key} />;
}
