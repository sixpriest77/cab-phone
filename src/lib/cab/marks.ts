import { locale } from "../../i18n/lang.ts";
import { type Pt, type RoadPart, flat, metresToSegment } from "./truck-map.ts";

/** Warnings the drivers put on the map: an overhanging tree, a low cable. Shared by all who have the team code. Never part of the route planning. */

export const KINDS = ["Tree", "Low cable", "Tight turn", "Parked cars", "Bad road", "Other"] as const;
export type Mark = {
  id: string;
  at: Pt;
  kind: (typeof KINDS)[number];
  text: string;
  /** The road it is on, by number or name. */
  road: string;
  /** Server time of the last change, in ms. 0: not sent yet. */
  t: number;
  /** When it was first put there. */
  made: number;
  gone?: boolean;
};
export type MarkList = Record<string, Mark>;

export const MAX_MARKS = 2000;
export const MARK_TEXT = 80;
/** A deleted one is remembered this long, so that no phone brings it back. */
const GONE_MS = 90 * 86_400_000;
/** Both carriageways of a wide road. */
const ON_WAY_M = 30;

const clean = (v: unknown, most: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, most);

/** A mark as a phone sent it, or null when it makes no sense. */
export function goodMark(v: unknown): Mark | null {
  const m = v as Partial<Mark> | null;
  if (!m || typeof m !== "object" || !/^[a-z0-9]{6,16}$/.test(String(m.id ?? ""))) return null;
  const at = Array.isArray(m.at) ? m.at.map(Number) : [];
  const [lat, lon] = at;
  if (at.length !== 2 || !(lat > 49 && lat < 61 && lon > -9 && lon < 2.5)) return null;
  const kind = KINDS.find((k) => k === m.kind);
  if (!kind) return null;
  const made = Number(m.made);
  return { id: m.id!, at: [Math.round(lat * 1e6) / 1e6, Math.round(lon * 1e6) / 1e6], kind, text: clean(m.text, MARK_TEXT), road: clean(m.road, 40), t: 0, made: Number.isFinite(made) && made > 0 ? made : 0, ...(m.gone ? { gone: true } : {}) };
}

/** Puts the changes in the list. Gives the ones taken; `full`: there was no room for a new one. */
export function applyMarks(list: MarkList, changes: unknown[], now: number): { taken: number; full: boolean } {
  for (const m of Object.values(list)) if (m.gone && now - m.t > GONE_MS) delete list[m.id];
  let taken = 0;
  let full = false;
  for (const c of changes.slice(0, 50)) {
    const m = goodMark(c);
    if (!m) continue;
    if (!list[m.id] && Object.keys(list).length >= MAX_MARKS) {
      full = true;
      continue;
    }
    // One that is deleted stays so.
    if (list[m.id]?.gone && !m.gone) continue;
    list[m.id] = { ...m, t: now, made: list[m.id]?.made || Math.min(m.made || now, now) };
    taken++;
  }
  return { taken, full };
}

/** What this phone changed and the shared list does not show yet: not sent, or lost when two phones wrote at once. */
export const unsent = (mine: MarkList, list: MarkList) => Object.values(mine).filter((m) => !list[m.id] || (!list[m.id].gone && list[m.id].t < m.t) || (!m.t && !(list[m.id].gone ?? false)));

/** The shared list with this phone's own changes on top, without the deleted ones. */
export function allMarks(list: MarkList, mine: MarkList): Mark[] {
  const all = { ...list };
  for (const m of unsent(mine, list)) all[m.id] = m;
  return Object.values(all).filter((m) => !m.gone);
}

export type MarkHit = Mark & { from: number };

/** The marks on a way, in the order the truck comes to them. `from`: metres along it. */
export function marksOn(line: Pt[], marks: Mark[]): MarkHit[] {
  if (!marks.length || line.length < 2) return [];
  const run = [0];
  for (let i = 1; i < line.length; i++) run.push(run[i - 1] + Math.hypot(...flat(line[i - 1])(line[i])));
  return marks
    .flatMap((m) => {
      let best = ON_WAY_M;
      let from = -1;
      for (let i = 0; i + 1 < line.length; i++) {
        const [a, b] = [line[i], line[i + 1]];
        if (Math.min(a[0], b[0]) > m.at[0] + 0.001 || Math.max(a[0], b[0]) < m.at[0] - 0.001 || Math.min(a[1], b[1]) > m.at[1] + 0.001 || Math.max(a[1], b[1]) < m.at[1] - 0.001) continue;
        const d = metresToSegment(m.at, a, b);
        if (d < best) [best, from] = [d, run[i] + Math.min(run[i + 1] - run[i], Math.hypot(...flat(a)(m.at)))];
      }
      return from < 0 ? [] : [{ ...m, from }];
    })
    .sort((a, b) => a.from - b.from);
}

/** "Tree: bal oldal. A414, after 36 mi." */
export function markText(m: Mark | MarkHit, roads?: RoadPart[]): string {
  const road = m.road || ("from" in m ? roads?.filter((r) => r.from <= m.from).at(-1)?.road : "") || "";
  const where = [road, "from" in m ? `after ${Math.round(m.from / 1609.344)} mi` : ""].filter(Boolean).join(", ");
  return `${m.kind}${m.text ? `: ${m.text}` : ""}${/[.!?]$/.test(m.text) ? "" : "."}${where ? ` ${where}.` : ""}`;
}
export const markDay = (m: Mark) => (m.made ? `Added ${new Date(m.made).toLocaleDateString(locale(), { day: "numeric", month: "short" })}.` : "");
