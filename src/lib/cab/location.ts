/** Where the weather is for: the phone's position plus a short place name. */

export type Loc = { lat: number; lon: number; name: string; at: number };

export function round3(n: number) {
  return Math.round(n * 1000) / 1000;
}

/** Below this the phone has not really moved: the saved place stays. */
export const SAME_PLACE_M = 500;

export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const M_PER_DEG = 111_320;
  const dy = (a.lat - b.lat) * M_PER_DEG;
  const dx = (a.lon - b.lon) * M_PER_DEG * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/** Short upper-case place name from postcodes.io (no key): the nearest postcode within 2 km, its largest radius
 * (the default is 100 m, too little on a motorway or in a big yard). Empty when it cannot be found. */
export async function placeName(lat: number, lon: number): Promise<string> {
  try {
    const res = await fetch(`https://api.postcodes.io/postcodes?lon=${lon}&lat=${lat}&radius=2000&limit=1`, { signal: AbortSignal.timeout(8000) });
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
  if (!navigator.geolocation) return Promise.reject(new Error("This phone gives no location."));
  const ask = (options: PositionOptions) =>
    new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, options));
  // Quick position from the network first. Without one, GPS: slower, but it needs no signal.
  return ask({ enableHighAccuracy: false, timeout: 10000, maximumAge: 5 * 60000 })
    .catch((e: GeolocationPositionError) => {
      if (e.code === 1) throw e;
      return ask({ enableHighAccuracy: true, timeout: 30000, maximumAge: 5 * 60000 });
    })
    .then(
      (p) => ({ lat: round3(p.coords.latitude), lon: round3(p.coords.longitude) }),
      (e: GeolocationPositionError) => {
        throw new Error(
          e.code === 1
            ? "Location is blocked. In Chrome tap the icon left of the address, then Permissions, and allow Location. Location must also be on in the phone."
            : "No position from the phone. Check that Location is on, then try again.",
        );
      },
    );
}

/** The driver has allowed the location already, so looking again asks nothing. */
export async function mayLocate(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "geolocation" })).state === "granted";
  } catch {
    return false;
  }
}

export function cleanLoc(v: unknown): Loc | null {
  const l = v as Partial<Loc> | null;
  if (!l || typeof l !== "object") return null;
  const lat = Number(l.lat);
  const lon = Number(l.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: round3(lat), lon: round3(lon), name: String(l.name ?? "").slice(0, 16), at: Number(l.at) || 0 };
}
