/** Weather for the app's panel preview: the same request and numbers as panel firmware 3.5.2. */

export type WxIcon = "sun" | "moon" | "part" | "cloud" | "fog" | "snow" | "storm" | "rain";

export type WxHour = { time: string; gust: number; prob: number | null; icon: WxIcon };

export type Wx = {
  temp: number;
  gust: number;
  wind: number;
  precip: string;
  icon: WxIcon;
  hours: WxHour[];
  /** When the phone got it, HH:MM London time. */
  upd: string;
  at: number;
  /** The Open-Meteo answer, trimmed: the panel (firmware 3.7+) gets it over Bluetooth and reads it
   *  with the same parser it used for its own Wi-Fi download. */
  raw?: { current: Record<string, number | string>; hourly: Record<string, unknown[]> };
};

export function wxIcon(code: number, isDay = true): WxIcon {
  if (code <= 1) return isDay ? "sun" : "moon";
  if (code === 2) return "part";
  if (code === 3) return "cloud";
  if (code === 45 || code === 48) return "fog";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95) return "storm";
  if (code >= 51) return "rain";
  return "cloud";
}

export async function fetchWx(lat: number, lon: number): Promise<Wx> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    "&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,is_day" +
    "&hourly=temperature_2m,weather_code,wind_gusts_10m,precipitation,precipitation_probability" +
    "&forecast_hours=13&wind_speed_unit=mph&timezone=Europe/London";
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(String(res.status));
  const b = (await res.json()) as {
    current: { temperature_2m: number; precipitation: number; weather_code: number; wind_speed_10m: number; wind_gusts_10m: number; is_day: number };
    hourly: { time: string[]; temperature_2m: number[]; weather_code: number[]; wind_gusts_10m: number[]; precipitation: number[]; precipitation_probability: (number | null)[] };
  };
  const c = b.current;
  const hours: WxHour[] = [1, 2, 3]
    .filter((i) => b.hourly.time[i])
    .map((i) => ({
      time: b.hourly.time[i].slice(11, 16),
      gust: Math.round(b.hourly.wind_gusts_10m[i]),
      prob: b.hourly.precipitation_probability[i] ?? null,
      icon: wxIcon(b.hourly.weather_code[i], true),
    }));
  const now = new Date();
  return {
    temp: Math.round(c.temperature_2m),
    gust: Math.round(c.wind_gusts_10m),
    wind: Math.round(c.wind_speed_10m),
    precip: (Math.round(c.precipitation * 10) / 10).toFixed(1),
    icon: wxIcon(c.weather_code, c.is_day !== 0),
    hours,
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
      },
    },
  };
}
