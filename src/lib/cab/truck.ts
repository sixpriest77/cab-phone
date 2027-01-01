/** The height of a truck without a trailer, kept with its registration. Used by the phone app and the Worker. */

/** What the server keeps for one truck. */
export type TruckRow = { feet: number; inches: number; /** Server time of the change, ms. */ at: number };

/** The height as the phone keeps it, with the truck. */
export type TruckHeight = { feet: number; inches: number; /** Time of the change. */ at: number; /** Not on the server yet. */ hot?: true };

/** A row the server does not have may only be a lagging copy; after this long it is sent again. */
const LOST_MS = 3 * 60 * 1000;

export const tidyReg = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);

/** What to do with the server's answer: take its height, send ours, or nothing. The newer change holds. */
export function settle(mine: TruckHeight | undefined, row: TruckRow | null, now: number): "take" | "send" | "" {
  if (!row) return mine && now - mine.at > LOST_MS ? "send" : "";
  if (!mine) return "take";
  return row.at > mine.at && (row.feet !== mine.feet || row.inches !== mine.inches) ? "take" : "";
}
