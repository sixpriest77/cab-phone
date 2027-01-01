import { type ReactNode, useEffect, useState } from "react";
import type { MapWatch } from "@/components/cab/map-watch";
import { type Shown, Face38, type Turn } from "@/components/cab/face38";
import { type Log, type Shift, HOUR, allShifts, breakTime, clock, currentShift, nextUp, serviceSign, worked } from "@/lib/cab/shift-log";
import { type Wx, type WxIcon, type WxWindow, HOT_MPH, wxHours, wxWindows } from "@/lib/cab/weather";
import { WxGlyph } from "@/components/cab/wx-icons";

/** The main page: the panel's picture, which takes turns with the road, the weather and the next break, and the three cards. */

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

/** The height and the trailer number stand on every turn. Nothing to say, no turn. */
export function Picture({ p, pic, turning, watch, wx, log, now, onQuick }: { p: Shown; pic: Pic; /** Only on the main page; elsewhere the height page stays. */ turning: boolean; watch: MapWatch | null; wx: Wx | null; log: Log; now: number; onQuick: () => void }) {
  const [tick, setTick] = useState(0);
  const on = turning && pic.every > 0;
  useEffect(() => {
    setTick(0);
    if (!on) return;
    const id = window.setInterval(() => setTick((n) => n + 1), pic.every * 1000);
    return () => window.clearInterval(id);
  }, [on, pic.every]);
  const shift = currentShift(log);
  const turns: Turn[] = [{ kind: "height" }];
  if (pic.roads && watch && !watch.state.checking) turns.push({ kind: "roads", rows: watch.rows, updated: watch.updated });
  if (pic.weather && fresh(wx, now)) turns.push({ kind: "weather", wx });
  if (pic.time && shift) turns.push({ kind: "time", next: nextUp(shift, now), facts: shiftFacts(shift, now) });
  return (
    <div className="pic">
      <Face38 p={p} turn={on ? turns[tick % turns.length] : turns[0]} onQuick={onQuick} />
    </div>
  );
}

function Card({ name, head, sub, tone, sign, mark, onTap }: { name: string; head: ReactNode; sub: string; tone: string; sign?: ReactNode; mark: string; onTap: () => void }) {
  return (
    <button type="button" className={`now-card ${tone}`} onClick={onTap}>
      <span className="now-card-text">
        <small>
          {name}
          {sign}
        </small>
        <b>{head}</b>
        <span className="now-card-sub">{sub}</span>
      </span>
      <i aria-hidden="true">{mark}</i>
    </button>
  );
}

const sentence = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

export function RoadsCard({ watch, saved, onTap }: { watch: MapWatch | null; /** How many routes are saved. */ saved: number; onTap: () => void }) {
  if (!watch) return <Card name="Roads" head={saved ? "No route picked" : "No route yet"} sub={saved ? "Tap to pick one to watch" : "Tap to draw one on the map"} tone="idle" mark={"\u203a"} onTap={onTap} />;
  const { verdict, state, route } = watch;
  const gap = state.missing.planned || state.missing.live || state.missing.london;
  const when = state.checking ? "" : gap ? " \u00b7 not everything checked" : ` \u00b7 checked ${clock(state.at)}`;
  const own = watch.marks[watch.chosen.id]?.length ?? 0;
  const warned = own ? ` \u00b7 ${own} driver ${own === 1 ? "warning" : "warnings"}` : "";
  return <Card name="Roads" head={verdict.tone === "hot" ? verdict.head : sentence(verdict.head)} sub={`${route.name}${when}${warned}`} tone={verdict.tone} mark={"\u203a"} onTap={onTap} />;
}

export function TimeCard({ log, now, onTap }: { log: Log; now: number; onTap: () => void }) {
  const service = serviceSign(log, now);
  const sign = service ? (
    <em className={service === "soon" ? "service-sign soon" : "service-sign"} role="img" aria-label="Unit service due">
      !
    </em>
  ) : null;
  const s = currentShift(log);
  const card = (head: string, sub: string, tone: string) => <Card name="Time" head={head} sub={sub} tone={tone} sign={sign} mark={"\u203a"} onTap={onTap} />;
  if (s) {
    const next = nextUp(s, now);
    return card(`${next.label} ${clock(next.at)}`, `Shift from ${clock(s.start)}`, next.tone || "due");
  }
  const last = allShifts(log).at(-1);
  if (!last?.end) return card("No shift yet", "Tap to start one", "idle");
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

export function WeatherCard({ wx, place, busy, trouble, now, onTap }: { wx: Wx | null; place: string; busy: boolean; /** Why there is no position. */ trouble: string; now: number; onTap: () => void }) {
  const name = place ? `Weather \u00b7 ${place}` : "Weather";
  const mark = "\u203a";
  if (!wx) return <Card name={name} head={busy ? "Finding you" : "No weather yet"} sub={trouble || "Tap to get it for where you are"} tone="idle" mark={mark} onTap={onTap} />;
  const { now: w, next } = wxWindows(wx);
  const old = now - wx.at >= WX_OLD_MS;
  const later = next ? `${next.time}: ${next.temp ?? "-"}\u00b0 ${SKY[next.icon]} \u00b7 gusts ${next.gust ?? "-"} mph` : "";
  const sub = trouble || (old ? `Old, from ${Math.round((now - wx.at) / HOUR) || 1} h ago. Tap to get it again` : later);
  return <Card name={name} head={<Sky w={w} />} sub={sub} tone={old ? "idle" : (w.gust ?? 0) >= HOT_MPH ? "due" : ""} mark={mark} onTap={onTap} />;
}

/** The weather's own page, to read from the dashboard: now and the next hours, strong gusts in amber. */
export function WeatherPage({ wx, place, busy, trouble, now, onRefresh }: { wx: Wx | null; place: string; busy: boolean; trouble: string; now: number; onRefresh: () => void }) {
  const old = !!wx && now - wx.at >= WX_OLD_MS;
  return (
    <>
      <div className="wx-head">
        <strong>{place || "Weather"}</strong>
        <span className={old ? "old" : ""}>{wx ? `${old ? "Old, " : ""}updated ${clock(wx.at)}` : ""}</span>
        <button type="button" className="ghost" disabled={busy} onClick={onRefresh}>
          {busy ? "Finding you" : "Refresh"}
        </button>
      </div>
      {trouble ? <p className="link-msg warn">{trouble}</p> : null}
      {wx ? (
        <div className={old ? "wx-hours old" : "wx-hours"}>
          {wxHours(wx).map((h) => (
            <div key={h.time} className="wx-hour">
              <small>{h.time}</small>
              <svg viewBox="0 0 100 100" role="img" aria-label={SKY[h.icon]}>
                <WxGlyph icon={h.icon} box={{ x: 10, y: 10, size: 80 }} />
              </svg>
              <b>{h.temp ?? "-"}{"\u00b0"}</b>
              <span>{h.chance === null ? "-" : `${h.chance}%`} rain</span>
              <span className={(h.gust ?? 0) >= HOT_MPH ? "gust hot" : "gust"}>
                <em>{h.gust ?? "-"}</em> mph
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="step">{busy ? "Finding you" : "No weather yet"}</p>
      )}
    </>
  );
}
