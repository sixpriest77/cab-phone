import { useEffect, useMemo, useRef, useState } from "react";
import { type Hit, type Incident, type TripWindow, daysOf, forTrip, fromNh, fromTfl, inLondon, onRoute } from "@/lib/cab/closures";
import type { RouteAnswer } from "@/lib/cab/truck-map";

const LIVE_MS = 5 * 60_000;
const PLANNED_MS = 60 * 60_000;
/** After a failure. */
const AGAIN_MS = 2 * 60_000;
const MOST_PAGES = 12;

type Kept = { at: number; made: number; items: Incident[] };
const kept = new Map<string, Kept>();

async function read(name: string, maxAge: number, load: () => Promise<Omit<Kept, "at">>): Promise<Kept> {
  const old = kept.get(name);
  if (old && Date.now() - old.at < maxAge) return old;
  const next = { at: Date.now(), ...(await load()) };
  kept.set(name, next);
  return next;
}

/** Every page, or an error: half a list must not look like a whole one. */
async function nationalHighways(path: string, team: string) {
  const items: Incident[] = [];
  let made = Date.now();
  let page = "";
  for (let n = 0; n < MOST_PAGES; n++) {
    const res = await fetch(`/api/nh/${path}${page ? `?page=${page}` : ""}`, { headers: { "X-Team-Code": team }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error("nh");
    items.push(...fromNh(await res.json(), path === "unplanned"));
    made = Math.min(made, Number(res.headers.get("X-Checked-At")) || made);
    const next = res.headers.get("X-Next-Page") ?? "";
    if (!next || next === page) return { made, items };
    page = next;
  }
  throw new Error("too long");
}

async function london() {
  const res = await fetch("https://api.tfl.gov.uk/Road/all/Disruption", { signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error("tfl");
  return { made: Date.now(), items: fromTfl(await res.json()) };
}

/** All notices for these days. What was read a moment ago is not asked again. */
export async function readAll(team: string, days: string[], town: boolean) {
  const jobs = [
    read("live", LIVE_MS, () => nationalHighways("unplanned", team)),
    town ? read("london", LIVE_MS, london) : Promise.resolve(null),
    ...days.map((d) => read(d, PLANNED_MS, () => nationalHighways(`planned/${d}`, team))),
  ];
  const [live, tfl, ...planned] = await Promise.allSettled(jobs);
  const missing: Missing = { live: live.status === "rejected", london: tfl.status === "rejected", planned: planned.some((p) => p.status === "rejected") };
  const got = [live, tfl, ...planned].flatMap((p) => (p.status === "fulfilled" && p.value ? [p.value] : []));
  return { missing, at: Math.min(Date.now(), ...got.map((g) => g.made)), items: got.flatMap((g) => g.items) };
}

/** What could not be read. Without it an empty list means nothing. */
export type Missing = { planned: boolean; live: boolean; london: boolean };
const ALL: Missing = { planned: true, live: true, london: true };

export type Closures = { checking: boolean; missing: Missing; at: number; hits: Record<string, Hit[]> };

/** Watches the saved lines. TomTom has no part in it: it only draws. */
export function useClosures(team: string, lines: { id: string; drawn: RouteAnswer }[], window: TripWindow, nowMs: number): Closures & { again: () => void } {
  const [raw, setRaw] = useState<{ key: string; missing: Missing; at: number; items: Incident[] }>({ key: "", missing: ALL, at: 0, items: [] });
  const [tick, setTick] = useState(0);
  const days = daysOf(window).join(" ");
  const inTown = useMemo(() => lines.some((l) => l.drawn.line.some(inLondon)), [lines]);
  const key = lines.length ? `${days}|${inTown}` : "";
  const turn = useRef(0);

  useEffect(() => {
    if (!key || !team) return;
    const mine = ++turn.current;
    let wait: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      const got = await readAll(team, days.split(" "), inTown);
      if (mine !== turn.current) return;
      const { missing } = got;
      setRaw({ key, ...got });
      wait = setTimeout(() => void check(), missing.live || missing.london || missing.planned ? AGAIN_MS : 60_000);
    };
    void check();
    const back = () => {
      clearTimeout(wait);
      void check();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      turn.current++;
      clearTimeout(wait);
      document.removeEventListener("visibilitychange", back);
    };
  }, [key, days, inTown, team, tick]);

  const ready = raw.key === key;
  const placed = useMemo(() => lines.map((l) => ({ id: l.id, hits: ready ? onRoute(l.drawn.line, raw.items) : [] })), [lines, raw, ready]);
  const hits = useMemo(
    () => Object.fromEntries(placed.map((p) => [p.id, forTrip(p.hits, window, nowMs)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placed, window.startMs, window.endMs, nowMs],
  );
  return { checking: !ready, missing: ready ? raw.missing : ALL, at: raw.at, hits, again: () => setTick((n) => n + 1) };
}
