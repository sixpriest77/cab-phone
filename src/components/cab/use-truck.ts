import { useCallback, useEffect, useRef, useState } from "react";
import { TRUCK_MIN, validHeight } from "@/lib/cab/shared";
import { type Log, setTruckHeight, unitOf } from "@/lib/cab/shift-log";
import { type TruckRow, settle } from "@/lib/cab/truck";

const EVERY_MS = 5 * 60 * 1000;

async function ask(code: string, body: object): Promise<TruckRow | null> {
  const res = await fetch("/api/truck", { method: "POST", headers: { "X-Team-Code": code, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(String(res.status));
  const { row } = (await res.json()) as { row: TruckRow | null };
  const h = row && validHeight(row.feet, row.inches, TRUCK_MIN);
  return h ? { ...h, at: Number(row.at) || 0 } : null;
}

/** Keeps the heights of the trucks in step with the server: changed ones go up, the one in use is looked up.
 *  Returns the registration being looked up while its height is not known. */
export function useTruckHeights(log: Log, change: (c: (log: Log) => Log) => void, code: string): string {
  const [looking, setLooking] = useState("");
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn((n) => n + 1), []);
  const now = useRef(log);
  now.current = log;
  const hot = log.units.filter((u) => u.h?.hot).map((u) => `${u.reg} ${u.h!.at}`).join();

  useEffect(() => {
    if (!code) return;
    const show = () => document.visibilityState === "visible" && again();
    document.addEventListener("visibilitychange", show);
    window.addEventListener("online", again);
    const id = window.setInterval(again, EVERY_MS);
    return () => {
      document.removeEventListener("visibilitychange", show);
      window.removeEventListener("online", again);
      window.clearInterval(id);
    };
  }, [code, again]);

  useEffect(() => {
    if (!code) return;
    let over = false;
    const send = async (reg: string) => {
      const h = unitOf(now.current, reg)?.h;
      if (!h) return;
      const row = await ask(code, { reg, feet: h.feet, inches: h.inches });
      // Changed once more meanwhile: that one goes up by itself.
      if (row) change((l) => (unitOf(l, reg)?.h?.at === h.at ? setTruckHeight(l, reg, row) : l));
    };
    void (async () => {
      const reg = log.unit;
      const mine = unitOf(now.current, reg)?.h;
      if (reg && !mine) setLooking(reg);
      try {
        for (const u of now.current.units) if (u.h?.hot && !over) await send(u.reg);
        if (reg && !mine?.hot && !over) {
          const row = await ask(code, { reg });
          const todo = settle(unitOf(now.current, reg)?.h, row, Date.now());
          if (todo === "send") await send(reg);
          else if (row && todo === "take") change((l) => (settle(unitOf(l, reg)?.h, row, 0) === "take" ? setTruckHeight(l, reg, row) : l));
        }
      } catch {
        // No signal or no answer: the next turn tries again, the phone's own height stays.
      }
      if (!over) setLooking("");
    })();
    return () => {
      over = true;
    };
  }, [code, log.unit, hot, turn, change]);

  return code ? looking : "";
}
