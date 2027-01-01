/** Shared trailer list: the data shapes used by the phone app and the Worker. */

export type SharedRow = {
  feet: number;
  inches: number;
  /** Driver name that made the last change. */
  by: string;
  /** Server time of the last change, ms. */
  at: number;
  /** Deleted rows stay as markers, so an old phone does not bring them back. */
  del?: boolean;
};

export type SharedList = Record<string, SharedRow>;

/** One change from a phone. A delete has del: true and no height. */
export type SharedChange = {
  id: string;
  feet?: number;
  inches?: number;
  del?: boolean;
  /** Server time of the row the driver was looking at, 0 for none. Older app versions leave it out. */
  base?: number;
};

export const MAX_SHARED = 1000;

export function sharedId(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 10);
}

/** A trailer starts at 13 feet, a truck without one can be lower. */
export const TRUCK_MIN = 10;

/** Feet 13 to 16 (trucks: from TRUCK_MIN), inches 0 to 11; anything else is refused, not clamped, so a typo cannot become a height. */
export function validHeight(feet: unknown, inches: unknown, min = 13): { feet: number; inches: number } | null {
  const f = Number(feet);
  const i = Number(inches);
  if (!Number.isInteger(f) || !Number.isInteger(i)) return null;
  if (f < min || f > 16 || i < 0 || i > 11) return null;
  return { feet: f, inches: i };
}

export function driverName(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f<>]/g, "")
    .trim()
    .slice(0, 24);
}

/** Apply phone changes to the list. Returns how many rows changed. A change made without having seen another
 *  driver's newer height is not applied; its id goes in `conflicts` so the phone can say so. */
export function applyChanges(list: SharedList, changes: SharedChange[], by: string, now: number, conflicts: string[] = []): number {
  let n = 0;
  for (const c of changes.slice(0, 400)) {
    const id = sharedId(c?.id);
    if (!id) continue;
    const old = list[id];
    const unseen = !!old && !old.del && typeof c.base === "number" && old.at > c.base;
    if (c.del) {
      if (unseen) conflicts.push(id);
      else if (old && !old.del) {
        list[id] = { feet: old.feet, inches: old.inches, by, at: now, del: true };
        n++;
      }
      continue;
    }
    const h = validHeight(c.feet, c.inches);
    if (!h) continue;
    if (old && !old.del && old.feet === h.feet && old.inches === h.inches) continue;
    if (unseen) {
      conflicts.push(id);
      continue;
    }
    if (!old && Object.keys(list).length >= MAX_SHARED) continue;
    list[id] = { ...h, by, at: now };
    n++;
  }
  return n;
}
