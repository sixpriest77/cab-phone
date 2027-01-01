/** Weather for the app. */

export type WxIcon = "sun" | "moon" | "part" | "partn" | "cloud" | "fog" | "snow" | "storm" | "rain";

export type Wx = {
  temp: number;
  gust: number;
  wind: number;
  precip: string;
  /** When the phone got it, HH:MM London time. */
  upd: string;
  at: number;
  /** The Open-Meteo answer, trimmed. */
  raw?: { current: Record<string, number | string>; hourly: Record<string, unknown[]> };
};

/** Gusts from here on stand out. */
export const HOT_MPH = 40;

/** Rain, snow and storm show from this chance on; below it the icon is a plain cloud. */
export const WET_PERCENT = 60;

/** The panel's icon rule. chance: null when the forecast has none, then the weather code decides. */
export function wxIcon(code: number, isDay: boolean, chance: number | null, wetNow = false): WxIcon {
  if (code === 45 || code === 48) return "fog";
  const wetCode = code >= 51;
  if (wetNow || (chance == null ? wetCode : chance >= WET_PERCENT)) {
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
    if (code >= 95) return "storm";
    return "rain";
  }
  if (code <= 1) return isDay ? "sun" : "moon";
  if (code === 2) return isDay ? "part" : "partn";
  return "cloud";
}

export type WxWindow = { time: string; icon: WxIcon; temp: number | null; gust: number | null };

/** The panel's two weather windows: now, and the full hour closest to one hour from now. */
export function wxWindows(wx: Wx): { now: WxWindow; next: WxWindow | null } {
  const c = wx.raw?.current;
  const h = wx.raw?.hourly;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const round = (v: unknown) => (typeof v === "number" ? Math.round(v) : null);
  const code = num(c?.weather_code) ?? 3;
  const day = c?.is_day !== 0;
  const now: WxWindow = {
    time: wx.upd,
    icon: wxIcon(code, day, num(h?.precipitation_probability?.[0]), code >= 51 || (num(c?.precipitation) ?? 0) > 0),
    temp: wx.temp,
    gust: wx.gust,
  };
  // hourly[0] is the hour that has already begun: from half past, the hour after next is the closer one.
  const i = Number(wx.upd.slice(3, 5)) >= 30 ? 2 : 1;
  const time = h?.time?.[i];
  if (typeof time !== "string") return { now, next: null };
  const nextDay = num(h?.is_day?.[i]);
  return {
    now,
    next: {
      time: time.slice(11, 16),
      icon: wxIcon(num(h?.weather_code?.[i]) ?? 3, nextDay == null ? day : nextDay !== 0, num(h?.precipitation_probability?.[i])),
      temp: round(h?.temperature_2m?.[i]),
      gust: round(h?.wind_gusts_10m?.[i]),
    },
  };
}

/** The phone's own picture has room for more: now, and the hours 1, 2 and 4 from now. */
export function wxHours(wx: Wx): (WxWindow & { chance: number | null })[] {
  const { now } = wxWindows(wx);
  const h = wx.raw?.hourly;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const first = Number(wx.upd.slice(3, 5)) >= 30 ? 2 : 1;
  const later = [first, first + 1, first + 3].flatMap((i) => {
    const time = h?.time?.[i];
    if (typeof time !== "string") return [];
    const chance = num(h?.precipitation_probability?.[i]);
    const [temp, gust] = [num(h?.temperature_2m?.[i]), num(h?.wind_gusts_10m?.[i])];
    return [{ time: time.slice(11, 16), icon: wxIcon(num(h?.weather_code?.[i]) ?? 3, h?.is_day?.[i] !== 0, chance), temp: temp === null ? null : Math.round(temp), gust: gust === null ? null : Math.round(gust), chance }];
  });
  return [{ ...now, time: "NOW", chance: num(h?.precipitation_probability?.[0]) }, ...later];
}

export async function fetchWx(lat: number, lon: number): Promise<Wx> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    "&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,is_day" +
    "&hourly=temperature_2m,weather_code,wind_gusts_10m,precipitation,precipitation_probability,is_day" +
    "&forecast_hours=13&wind_speed_unit=mph&timezone=Europe/London";
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(String(res.status));
  const b = (await res.json()) as {
    current: { temperature_2m: number; precipitation: number; weather_code: number; wind_speed_10m: number; wind_gusts_10m: number; is_day: number };
    hourly: { time: string[]; temperature_2m: number[]; weather_code: number[]; wind_gusts_10m: number[]; precipitation: number[]; precipitation_probability: (number | null)[]; is_day: number[] };
  };
  const c = b.current;
  const now = new Date();
  return {
    temp: Math.round(c.temperature_2m),
    gust: Math.round(c.wind_gusts_10m),
    wind: Math.round(c.wind_speed_10m),
    precip: (Math.round(c.precipitation * 10) / 10).toFixed(1),
    upd: new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false }).format(now),
    at: now.getTime(),
    raw: {
      current: c,
      hourly: {
        time: b.hourly.time,
        temperature_2m: b.hourly.temperature_2m,
        weather_code: b.hourly.weather_code,
        wind_gusts_10m: b.hourly.wind_gusts_10m,
        precipitation: b.hourly.precipitation,
        precipitation_probability: b.hourly.precipitation_probability,
        is_day: b.hourly.is_day,
      },
    },
  };
}
