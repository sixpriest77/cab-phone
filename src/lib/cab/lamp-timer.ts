/**
 * The daily timer of the light in the panel's case. The panel has no clock, so the app works out the coming
 * switches and sends them as seconds from now. The panel counts them down by itself, with the app closed too.
 */
type When = "never" | "time" | "sun";
export type LampTimer = {
  on: When;
  /** "HH:MM" */
  onAt: string;
  off: When;
  offAt: string;
  /** Switched off while no panel was listening: the panel still has to drop its list. */
  clear: boolean;
};
export type Place = { lat: number; lon: number };
export type Switch = { at: number; on: boolean };

export const TIMER_OFF: LampTimer = { on: "never", onAt: "18:00", off: "never", offAt: "06:00", clear: false };
/** From this firmware on, the panel can keep a list of switches. */
export const FW_TIMER = "3.12.0";
const DAYS = 7;
const MOST = 14;
/** A switch this fresh still goes along, in case the panel was just about to do it. */
const LATE_MS = 5_000;

const clock = (v: unknown, or: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : or);
const when = (v: unknown): When => (v === "time" || v === "sun" ? v : "never");
export function cleanTimer(value: unknown): LampTimer {
  const t = (value && typeof value === "object" ? value : {}) as Partial<LampTimer>;
  return { on: when(t.on), onAt: clock(t.onAt, TIMER_OFF.onAt), off: when(t.off), offAt: clock(t.offAt, TIMER_OFF.offAt), clear: t.clear === true };
}
export const timerSet = (t: LampTimer) => t.on !== "never" || t.off !== "never";

/** Sunrise and sunset of a calendar day (NOAA's short formula, good to a few minutes). Null when the sun does not rise or set. */
export function sunOn(y: number, m: number, d: number, { lat, lon }: Place): { rise: number; set: number } | null {
  const rad = Math.PI / 180;
  const midnight = Date.UTC(y, m, d);
  const g = ((2 * Math.PI) / 365) * ((midnight - Date.UTC(y, 0, 1)) / 86_400_000);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const c = Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(dec)) - Math.tan(lat * rad) * Math.tan(dec);
  if (c < -1 || c > 1) return null;
  const half = Math.acos(c) / rad;
  const at = (min: number) => midnight + Math.round(min) * 60_000;
  return { rise: at(720 - 4 * (lon + half) - eq), set: at(720 - 4 * (lon - half) - eq) };
}

/** Every switch from the day before until a week ahead. A sun time without a known place is left out, never guessed. */
function switches(t: LampTimer, place: Place | null, now: number): Switch[] {
  const today = new Date(now);
  const out: Switch[] = [];
  for (let i = -1; i <= DAYS; i++) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const sun = place ? sunOn(day.getFullYear(), day.getMonth(), day.getDate(), place) : null;
    const add = (kind: When, hhmm: string, sunAt: number | undefined, on: boolean) => {
      if (kind === "time") {
        const [h, m] = hhmm.split(":").map(Number);
        out.push({ at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime(), on });
      } else if (kind === "sun" && sunAt !== undefined) out.push({ at: sunAt, on });
    };
    add(t.on, t.onAt, sun?.set, true);
    add(t.off, t.offAt, sun?.rise, false);
  }
  return out.sort((a, b) => a.at - b.at || Number(b.on) - Number(a.on));
}

/** The next switch on and the next switch off. */
export function nextSwitches(t: LampTimer, place: Place | null, now: number): { on?: number; off?: number } {
  const ahead = switches(t, place, now).filter((s) => s.at > now);
  return { on: ahead.find((s) => s.on)?.at, off: ahead.find((s) => !s.on)?.at };
}

/** The message with the coming week, or "" when there is nothing to send. */
export function planBody(t: LampTimer, place: Place | null, now: number): string {
  const all = switches(t, place, now);
  const ahead = all.filter((s) => s.at > now - LATE_MS && s.at <= now + DAYS * 86_400_000).slice(0, MOST);
  // Without the app the last switch stays for good, so that must not be an "on".
  if (ahead.some((s) => !s.on)) while (ahead.at(-1)?.on) ahead.pop();
  if (!ahead.length) return "";
  const last = all.filter((s) => s.at <= now).at(-1);
  return JSON.stringify({ ledPlan: ahead.map((s) => [Math.max(1, Math.round((s.at - now) / 1000)), s.on ? 1 : 0]), now: last?.on ? 1 : 0 });
}
/** Only when the driver switches the timer off: a phone without a timer leaves the panel's list alone. */
export const NO_PLAN = JSON.stringify({ ledPlan: [] });
