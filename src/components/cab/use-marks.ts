import { useEffect, useMemo, useSyncExternalStore } from "react";
import { type Mark, type MarkList, allMarks, unsent } from "@/lib/cab/marks";

/** The shared warnings, kept on the phone too, so that they are there without a signal. One copy for the whole app. */

const STORE = "cab-marks-v1";
const EVERY_MS = 15 * 60_000;
/** A change that was taken is watched this long, in case another phone wrote over it. */
const WATCH_MS = 86_400_000;

type Kept = { list: MarkList; mine: MarkList; at: number; state: "" | "sending" | "failed" | "full" };
let kept: Kept = { list: {}, mine: {}, at: 0, state: "" };
try {
  const old = JSON.parse(localStorage.getItem(STORE) ?? "null") as Partial<Kept> | null;
  if (old && typeof old.list === "object" && typeof old.mine === "object") kept = { list: old.list ?? {}, mine: old.mine ?? {}, at: 0, state: "" };
} catch {
  // A damaged copy: the shared list is read again.
}
const ears = new Set<() => void>();
function set(next: Partial<Kept>) {
  kept = { ...kept, ...next };
  try {
    localStorage.setItem(STORE, JSON.stringify({ list: kept.list, mine: kept.mine }));
  } catch {
    // No room: still good for this visit.
  }
  for (const f of ears) f();
}
const listen = (f: () => void) => (ears.add(f), () => void ears.delete(f));

let busy: Promise<void> = Promise.resolve();
function sync(team: string): Promise<void> {
  busy = busy.then(async () => {
    try {
      const call = async (changes?: Mark[]) => {
        const res = await fetch("/api/marks", { method: changes ? "POST" : "GET", headers: { "X-Team-Code": team, ...(changes ? { "Content-Type": "application/json" } : {}) }, body: changes ? JSON.stringify({ changes }) : undefined, signal: AbortSignal.timeout(12_000) });
        if (!res.ok) throw new Error(String(res.status));
        return (await res.json()) as { list: MarkList; full?: boolean };
      };
      let { list } = await call();
      const todo = unsent(kept.mine, list);
      let full = false;
      if (todo.length) {
        set({ state: "sending" });
        const r = await call(todo);
        list = r.list;
        full = !!r.full;
      }
      const sent = new Map(todo.map((m) => [m.id, JSON.stringify(m)]));
      const mine: MarkList = {};
      for (const m of Object.values(kept.mine)) {
        // Deleted by another driver: an edit from here does not bring it back.
        if (list[m.id]?.gone) continue;
        // Changed again while it was sent: stays to be sent.
        if (sent.get(m.id) === JSON.stringify(m) && list[m.id]) mine[m.id] = { ...m, t: list[m.id].t };
        else if (!m.t || Date.now() - m.t < WATCH_MS) mine[m.id] = m;
      }
      set({ list, mine, at: Date.now(), state: full ? "full" : "" });
    } catch {
      set({ state: unsent(kept.mine, kept.list).length ? "failed" : "" });
    }
  });
  return busy;
}

export function useMarks(team: string) {
  const now = useSyncExternalStore(listen, () => kept);
  useEffect(() => {
    if (!team) return;
    const look = () => document.visibilityState === "visible" && (Date.now() - kept.at > EVERY_MS - 5000 || kept.state === "failed") && void sync(team);
    look();
    const t = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
  }, [team]);
  const marks = useMemo(() => allMarks(now.list, now.mine), [now.list, now.mine]);
  return {
    marks,
    state: now.state,
    /** Adds, changes or, with `gone`, deletes one. It is on this phone at once, and goes to the others with a signal. */
    put: (m: Mark) => {
      set({ mine: { ...kept.mine, [m.id]: { ...m, t: 0 } } });
      if (team) void sync(team);
    },
  };
}
