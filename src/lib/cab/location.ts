/** Weather location for the panel (firmware 3.5+): the phone's position plus a short place name. */

export type Loc = { lat: number; lon: number; name: string; at: number };

export function round3(n: number) {
  return Math.round(n * 1000) / 1000;
}

/** Short upper-case place name from postcodes.io (no key). Empty when it cannot be found. */
export async function placeName(lat: number, lon: number): Promise<string> {
  try {
    const res = await fetch(`https://api.postcodes.io/postcodes?lon=${lon}&lat=${lat}&limit=1`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return "";
    const body = (await res.json()) as { result?: { admin_ward?: string; parish?: string; admin_district?: string }[] | null };
    const r = body.result?.[0];
    if (!r) return "";
    const clean = (s?: string) => (s || "").replace(/,?\s*unparished area$/i, "").trim();
    const name = clean(r.admin_ward) || clean(r.parish) || clean(r.admin_district);
    return name
      .toUpperCase()
      .replace(/[^\x20-\x7e]/g, "")
      .slice(0, 16)
      .trim();
  } catch {
    return "";
  }
}

export function currentPosition(): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("This phone gives no location."));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: round3(p.coords.latitude), lon: round3(p.coords.longitude) }),
      (e) => reject(new Error(e.code === 1 ? "Location is not allowed for this app." : "No location fix. Try again outside.")),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 },
    );
  });
}

export function locMessage(loc: Loc) {
  return JSON.stringify({ loc: { lat: loc.lat, lon: loc.lon, name: loc.name } });
}

export function cleanLoc(v: unknown): Loc | null {
  const l = v as Partial<Loc> | null;
  if (!l || typeof l !== "object") return null;
  const lat = Number(l.lat);
  const lon = Number(l.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: round3(lat), lon: round3(lon), name: String(l.name ?? "").slice(0, 16), at: Number(l.at) || 0 };
}
