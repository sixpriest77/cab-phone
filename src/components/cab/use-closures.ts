import { useEffect, useMemo, useRef, useState } from "react";
import { SOON_MS, type Hit, type Incident, type TripWindow, boxesFor, forTrip, fromDetails, fromTile, onRoute, tilesFor } from "@/lib/cab/closures";
import type { RouteAnswer } from "@/lib/cab/truck-map";

/** How often this phone asks. The Worker has one answer for all drivers and asks TomTom itself only twice a day. */
const PLANNED_MS = 2 * 60 * 60_000;
const LIVE_MS = 20 * 60_000;
/** After a failure. */
const AGAIN_MS = 2 * 60_000;
const MOST_TILES = 160;

/** `at`: when this phone asked. `made`: when TomTom was asked. */
type Kept = { at: number; made: number; items: Incident[] };
const kept = new Map<string, Kept>();

async function get(path: string, team: string, maxAge: number, read: (r: Response) => Promise<Incident[]>): Promise<Kept> {
  const old = kept.get(path);
  if (old && Date.now() - old.at < maxAge) return old;
  const res = await fetch(`/api/map/${path}`, { headers: { "X-Team-Code": team }, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(res.status === 429 ? "limit" : "failed");
  const next = { at: Date.now(), made: Number(res.headers.get("X-Checked-At")) || Date.now(), items: await read(res) };
  kept.set(path, next);
  return next;
}

export type Closures = {
  /** Whether the planned closures of every part of every line are known. Without that an empty list means nothing. */
  state: "checking" | "ok" | "failed" | "limit";
  /** Fresh accidents could not be read. */
  liveFailed: boolean;
  at: number;
  hits: Record<string, Hit[]>;
};

export function useClosures(team: string, lines: { id: string; drawn: RouteAnswer; live: boolean }[], window: TripWindow, nowMs: number): Closures & { again: () => void } {
  const [raw, setRaw] = useState<{ state: Closures["state"]; liveFailed: boolean; at: number; key: string; items: Incident[] }>({ state: "checking", liveFailed: false, at: 0, key: "", items: [] });
  const [tick, setTick] = useState(0);
  const boxes = useMemo(() => [...new Set(lines.flatMap((l) => boxesFor(l.drawn.line)))].sort(), [lines]);
  const tiles = useMemo(() => [...new Set(lines.flatMap((l) => (l.live ? tilesFor(l.drawn.line) : [])))].sort(), [lines]);
  // Accidents of now say nothing about a trip that starts later.
  const soon = window.startMs - nowMs < SOON_MS;
  const key = boxes.join(" ") + tiles.join(" ");
  const turn = useRef(0);

  useEffect(() => {
    if (!boxes.length || !team) return;
    const mine = ++turn.current;
    let wait: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      let state: Closures["state"] = "ok";
      const planned = await Promise.allSettled(boxes.map((b) => get(`closures/${b}`, team, PLANNED_MS, async (r) => fromDetails(await r.json()))));
      const items: Incident[] = [];
      let at = Date.now();
      for (const p of planned) {
        if (p.status === "fulfilled") {
          items.push(...p.value.items);
          at = Math.min(at, p.value.made);
        } else state = (p.reason as Error).message === "limit" ? "limit" : "failed";
      }
      if (mine !== turn.current) return;
      setRaw({ state, liveFailed: false, at, key, items });
      if (!soon) {
        wait = setTimeout(() => void check(), state === "ok" ? 60_000 : AGAIN_MS);
        return;
      }
      let liveFailed = tiles.length > MOST_TILES;
      const queue = liveFailed ? [] : [...tiles];
      const fresh: Incident[] = [];
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let t = queue.shift(); t; t = queue.shift()) {
            const name = t;
            try {
              fresh.push(...(await get(`live/${name}`, team, LIVE_MS, async (r) => fromTile(await r.arrayBuffer(), name))).items);
            } catch {
              liveFailed = true;
            }
          }
        }),
      );
      if (mine !== turn.current) return;
      setRaw({ state, liveFailed, at, key, items: [...items, ...fresh] });
      wait = setTimeout(() => void check(), state === "ok" && !liveFailed ? 60_000 : AGAIN_MS);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, team, tick, soon]);

  const placed = useMemo(() => lines.map((l) => ({ id: l.id, hits: raw.key === key ? onRoute(l.drawn.line, raw.items) : [] })), [lines, raw, key]);
  const hits = useMemo(
    () => Object.fromEntries(placed.map((p) => [p.id, forTrip(p.hits, window, nowMs)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placed, window.startMs, window.endMs, nowMs],
  );
  return { state: raw.key === key ? raw.state : "checking", liveFailed: raw.liveFailed, at: raw.at, hits, again: () => setTick((n) => n + 1) };
}
