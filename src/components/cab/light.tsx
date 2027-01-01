import { TimeField } from "@/components/cab/keypad";
import { LIGHT_COLOURS, type Light } from "@/lib/cab/model";
import { type LampTimer, type Place, nextSwitches, timerSet } from "@/lib/cab/lamp-timer";

const colourOf = (l: Light) => LIGHT_COLOURS.find(({ rgb: [r, g, b] }) => l.r === r && l.g === g && l.b === b);
const shade = (l: Light) => colourOf(l)?.show ?? `rgb(${l.r} ${l.g} ${l.b})`;
const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
type Change = (part: Partial<Light>) => void;

export function LightSwitch({ lamp, change }: { lamp: Light; change: Change }) {
  return (
    <button type="button" className={lamp.on ? "ghost switch on" : "ghost switch"} aria-label="Light" aria-pressed={lamp.on} onClick={() => change({ on: !lamp.on })}>
      {lamp.on ? "On" : "Off"}
    </button>
  );
}

/** Colour and brightness. Touching either also switches the light on. */
export function LightKeys({ lamp, change }: { lamp: Light; change: Change }) {
  return (
    <div className={lamp.on ? "light-keys" : "light-keys dark"}>
      <div className="dots">
        {LIGHT_COLOURS.map((c) => (
          <button key={c.name} type="button" className={colourOf(lamp) === c ? "dot on" : "dot"} style={{ background: c.show }} aria-label={c.name} aria-pressed={colourOf(lamp) === c} onClick={() => change({ r: c.rgb[0], g: c.rgb[1], b: c.rgb[2], on: true })} />
        ))}
      </div>
      <label className="bright">
        <input
          type="range"
          min={5}
          max={100}
          step={5}
          value={lamp.br}
          aria-label="Brightness"
          style={{ background: `linear-gradient(90deg, ${shade(lamp)} ${((lamp.br - 5) / 95) * 100}%, #3a342a 0)` }}
          onChange={(e) => change({ br: Number(e.target.value), on: true })}
        />
        <b>{lamp.br}%</b>
      </label>
    </div>
  );
}

/** At the bottom of the main page. Lying flat there is no room for the keys: a card like the others opens the light's page. */
export function LightCard({ lamp, why, timer, change, onOpen }: { lamp: Light | null; why: string; timer: string; change: Change; onOpen: () => void }) {
  return (
    <>
      <button type="button" className={`now-card light-short ${lamp ? "" : "idle always"}`} onClick={onOpen}>
        <span className="now-card-text">
          <small>Light</small>
          <b>
            {lamp ? <i className="spot" style={{ background: lamp.on ? shade(lamp) : "transparent" }} /> : null}
            {lamp ? (lamp.on ? `${lamp.br}%` : "Off") : "Not available"}
          </b>
          <span className="now-card-sub">{lamp ? timer : why}</span>
        </span>
        <i aria-hidden="true">{"\u203a"}</i>
      </button>
      {lamp ? (
        <div className="light-card">
          <div className="light-top">
            <button type="button" onClick={onOpen}>
              <small>Light</small>
              <span>{timer} {"\u203a"}</span>
            </button>
            <LightSwitch lamp={lamp} change={change} />
          </div>
          <LightKeys lamp={lamp} change={change} />
        </div>
      ) : null}
    </>
  );
}

/** "18:00 to 06:00", "sunset to sunrise", "no timer". */
export function timerText(t: LampTimer) {
  if (!timerSet(t)) return "no timer";
  const on = t.on === "sun" ? "sunset" : t.onAt;
  const off = t.off === "sun" ? "sunrise" : t.offAt;
  return t.off === "never" ? `on at ${on}` : t.on === "never" ? `off at ${off}` : `${on} to ${off}`;
}

export function TimerPage({ timer, place, now, status, change, onPlace }: { timer: LampTimer; place: Place | null; now: number; status: string; change: (part: Partial<LampTimer>) => void; onPlace: () => void }) {
  const next = nextSwitches(timer, place, now);
  const row = (title: string, key: "on" | "off", at: "onAt" | "offAt", sun: string) => (
    <>
      <p className="step">{title}</p>
      <div className="chips timer-row">
        {(["never", "time", "sun"] as const).map((k) => (
          <button key={k} type="button" className={timer[key] === k ? "chip on" : "chip"} aria-pressed={timer[key] === k} onClick={() => change({ [key]: k })}>
            {k === "never" ? "Never" : k === "time" ? "At a time" : sun}
          </button>
        ))}
        {timer[key] === "time" ? <TimeField label={`${title} at`} value={timer[at]} onChange={(t) => (t ? change({ [at]: t }) : undefined)} /> : null}
      </div>
    </>
  );
  const noPlace = !place && (timer.on === "sun" || timer.off === "sun");
  const same = next.on !== undefined && next.on === next.off;
  const order = [next.on !== undefined ? { at: next.on, text: `on ${hhmm(next.on)}` } : null, next.off !== undefined ? { at: next.off, text: `off ${hhmm(next.off)}` } : null].filter((x) => x !== null).sort((a, b) => a.at - b.at);
  return (
    <>
      {row("Switch on", "on", "onAt", "Sunset")}
      {row("Switch off", "off", "offAt", "Sunrise")}
      {noPlace ? (
        <>
          <p className="link-msg warn">Sunset and sunrise need your location.</p>
          <button type="button" className="ghost wide-key" onClick={onPlace}>
            Find my location
          </button>
        </>
      ) : null}
      {same ? <p className="link-msg warn">On and off are at the same time, so the light stays off.</p> : null}
      {timerSet(timer) ? (
        <>
          {order.length ? <p className="timer-next">Next: {order.map((x) => x.text).join(", ")}</p> : null}
          <p className="fine">Every day, with the app closed too. Open the app near the panel once a week, and after the panel lost its power. {status}</p>
        </>
      ) : null}
    </>
  );
}
