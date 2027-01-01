import { type Hit as OnRoute, type Incident, hoursText, isSerious } from "./closures.ts";
import type { PanelLine, RoadEvent } from "./model.ts";
import { fitWhere } from "./panel-feed.ts";
import { type Hit, type Leg, type Report, type VariantReport, panelLines } from "./route.ts";
import { type Choice, type Height, type RoadPart, type SavedRoute, feetText, heightFault, inchesOf, type RouteAnswer } from "./truck-map.ts";

/** A route saved on the map, watched on the Roads page and on the panel without opening the map. */

export const MAP_ID = "map:";

/** The roads worth naming, in order: "A406", "M1 to J20", "A4303". Streets and short links are left out. */
export function roadNames(roads: RoadPart[] | undefined, metres: number): string[] {
  const out: { road: string; exit?: string; len: number }[] = [];
  (roads ?? []).forEach((r, i) => {
    const len = (roads![i + 1]?.from ?? metres) - r.from;
    const last = out[out.length - 1];
    if (!r.road) return;
    if (last?.road === r.road) {
      last.len += len;
      last.exit = r.exit ?? last.exit;
    } else out.push({ road: r.road, exit: r.exit, len });
  });
  const long = out.filter((r) => r.len >= 800 && !r.road.startsWith("B"));
  return (long.length ? long : out)
    .filter((r, i, all) => r.road !== all[i - 1]?.road)
    .map((r) => (r.exit && /^M|\(M\)/.test(r.road) ? `${r.road} to J${r.exit}` : r.road));
}

const roadAt = (roads: RoadPart[] | undefined, metres: number) => roads?.filter((r) => r.from <= metres).at(-1)?.road ?? "";

const miles = (m: number) => `${Math.max(0, Math.round(m / 1609.344))} mi`;
const WORDS: Record<Incident["kind"], string> = { CLOSED: "Closed", ACCIDENT: "Accident", LANES: "Lane closed", WORKS: "Roadworks", BREAKDOWN: "Broken-down vehicle" };

/** What the driver meets there, in two words. */
function whatOf(h: OnRoute): string {
  if (h.kind === "CLOSED") return h.slip ? "SLIP CLOSED" : "CLOSED";
  if (h.kind === "ACCIDENT") return "ACCIDENT";
  if (h.kind === "BREAKDOWN") return "BREAKDOWN";
  if (h.kind === "LANES" || /\blanes?\b[^.]*clos|clos[^.]*\blanes?\b/i.test(h.text)) return "LANE CLOSED";
  return /narrow lane/i.test(h.text) ? "NARROW LANES" : "ROADWORKS";
}

/** "between A389 and A395" is "A389 to A395", "J5-J6" stays. */
const placeText = (s: string) =>
  s
    .replace(/^(?:between(?: to)?|connector at|at|the)\s+(?=\S)/i, "")
    .replace(/(J\w+)-(J\w+)/gi, (_, a: string, b: string) => `${a.toUpperCase()} to ${b.toUpperCase()}`)
    .replace(/\s+and\s+/, " to ")
    .replace(/\s*\/+\s*(?=[AMJ]\d)/g, " ")
    .trim();

/** One thing on the way, for the phone's picture. */
export type RoadRow = { road: string; what: string; when: string; where: string; note: string; hot: boolean };

/** The same as on the Roads page, the worst first. One notice for several pieces of a road is one row. */
export function roadRows(report: Report, w: WatchState): RoadRow[] {
  const say = (road: string, what: string, where: string): RoadRow => ({ road, what, when: "", where, note: "", hot: true });
  const out: RoadRow[] = [];
  if (w.fault === "low") out.push(say("LOW BRIDGE", feetText(w.low?.low ?? 0), `${w.low?.road ? `On ${w.low.road}. ` : ""}Do not use this route`));
  if (w.fault === "lower") out.push(say("WRONG HEIGHT", "", "Route drawn for a lower trailer"));
  if (w.fault === "unchecked") out.push(say("NO DATA", "", "Heights not checked"));
  if (w.missing.planned) out.push(say("NO DATA", "", "Planned closures not checked"));
  if (w.missing.live) out.push(say("NO DATA", "", "Accidents not checked"));
  if (w.missing.london) out.push(say("NO DATA", "", "London not checked"));
  const seen = new Map<string, { row: RoadRow; places: string[]; miles: number }>();
  for (const h of report.variants[0].hits) {
    const a = h.event.about;
    if (!a) continue;
    const key = [h.event.road, a.what, h.event.where, a.text].join("|");
    const had = seen.get(key);
    if (had) {
      if (a.place && !had.places.includes(a.place)) had.places.push(a.place);
      had.miles = Math.min(had.miles, a.miles);
    } else seen.set(key, { row: { road: h.event.road, what: a.what, when: h.event.where.replace(" - ", "-"), where: "", note: a.text, hot: h.serious }, places: a.place ? [a.place] : [], miles: a.miles });
  }
  for (const { row, places, miles: m } of seen.values()) out.push({ ...row, where: [places.slice(0, 2).join(", "), `after ${m} mi`].filter(Boolean).join(" \u00b7 ") });
  const spare = report.pick > 0 && !report.allBlocked && !w.fault ? report.variants[report.pick] : null;
  if (spare) out.splice(1, 0, { road: spare.variant.name, what: "IS OPEN", when: "", where: "No known closure on this spare", note: "", hot: false });
  return out;
}

function eventOf(h: OnRoute, c: Choice, nowMs: number): RoadEvent {
  const road = h.road || roadAt(c.drawn.roads, h.from) || "ROAD";
  const ahead = h.startMs !== undefined && h.startMs > nowMs;
  return {
    id: `${h.src}-${h.kind}-${road}-${h.startMs ?? ""}-${Math.round(h.from / 200)}`,
    road,
    closure: h.kind === "CLOSED",
    kind: h.kind === "CLOSED" || h.kind === "ACCIDENT" ? h.kind : "DELAY",
    severity: ahead && h.kind !== "CLOSED" ? "Planned" : "",
    where: hoursText(h, nowMs),
    detail: `${WORDS[h.kind]}${h.place ? `, ${h.place}` : ""}, ${miles(h.from)} from the start. ${h.src === "NH" ? "National Highways" : "TfL"}: ${h.text}`.slice(0, 260),
    about: { what: whatOf(h), place: placeText(h.place), miles: Math.max(0, Math.round(h.from / 1609.344)), text: h.text },
    startMs: h.startMs,
    endMs: h.endMs,
  };
}

/** One line for a way to choose: "M25 CLOSED 22:00 - 05:30". */
export function hitText(h: OnRoute, w: RouteAnswer, nowMs: number): string {
  return `${h.road || roadAt(w.roads, h.from) || "ROAD"} ${h.kind === "LANES" ? "LANE CLOSED" : h.kind} ${hoursText(h, nowMs)}`;
}

const legOf = (road: string): Leg => ({ road: road.split(" ")[0], from: null, to: null, dir: null, words: [] });

/** The chosen way first, then its spares. A spare that is not in order for this height is no way out, so it is left out. */
export function watchReport(route: SavedRoute, hits: Record<string, OnRoute[]>, now: Height | null, onlySerious: boolean, nowMs: number): Report {
  const chosen = route.choices.find((c) => c.id === route.pick) ?? route.choices[0];
  const ways = [chosen, ...route.choices.filter((c) => c !== chosen && !(now && heightFault(c.drawn, now)))];
  const variants = ways.map((c): VariantReport => {
    const all = (hits[c.id] ?? []).map((h): Hit => {
      const event = eventOf(h, c, nowMs);
      return { event, placed: true, serious: isSerious(h), ids: [event.id] };
    });
    const names = roadNames(c.drawn.roads, c.drawn.metres);
    return {
      variant: { id: c.id, name: `ROUTE ${route.choices.indexOf(c) + 1}`, text: "" },
      legs: (names.length ? names : ["ROAD"]).map(legOf),
      errors: [],
      hits: [...all.filter((h) => h.serious), ...(onlySerious ? [] : all.filter((h) => !h.serious))],
      serious: all.filter((h) => h.serious),
    };
  });
  const clear = variants.findIndex((v) => !v.serious.length);
  const fewest = variants.reduce((best, v, i) => (v.serious.length < variants[best].serious.length ? i : best), 0);
  return { variants, pick: clear < 0 ? fewest : clear, allBlocked: clear < 0, off: [] };
}

export type WatchState = { checking: boolean; missing: { planned: boolean; live: boolean; london: boolean }; at: number; /** What is wrong with the heights on the chosen way. */ fault: ReturnType<typeof heightFault>; low?: { low: number; road: string } };

export function watchLines(report: Report, w: WatchState): PanelLine[] {
  const extra: PanelLine[] = [];
  if (w.fault === "low") extra.push({ road: "LOW", text: "BRIDGE", where: `${feetText(w.low?.low ?? 0)} ON THIS ROUTE` });
  if (w.fault === "lower") extra.push({ road: "NO", text: "ROUTE", where: "DRAWN FOR LOWER TRAILER" });
  if (w.fault === "unchecked") extra.push({ road: "NO", text: "DATA", where: "HEIGHTS NOT CHECKED" });
  if (w.checking || w.missing.planned) extra.push({ road: "NO", text: "DATA", where: "CLOSURES NOT CHECKED" });
  else if (w.missing.live) extra.push({ road: "LIVE", text: "NO DATA", where: "ACCIDENTS NOT CHECKED" });
  if (!w.checking && w.missing.london) extra.push({ road: "TFL", text: "NO DATA", where: "LONDON NOT CHECKED" });
  // The panel stays with the way the driver chose: first what is shut on it, then the spare that is open.
  const [main] = report.variants;
  const lines = panelLines({ variants: [main], pick: 0, allBlocked: false, off: [] }, fitWhere, extra);
  const spare = report.pick > 0 && !report.allBlocked && !w.fault ? report.variants[report.pick] : null;
  if (spare) lines.splice(extra.length + 1, 0, { road: "USE", text: "SPARE", where: spare.variant.name.replace(" ", "-") });
  return lines.slice(0, 6);
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function watchVerdict(route: SavedRoute, report: Report, w: WatchState, now: Height | null): { tone: "idle" | "ok" | "warn" | "hot"; head: string; sub: string } {
  const main = report.variants[0];
  const drawn = (route.choices.find((c) => c.id === main.variant.id) ?? route.choices[0]).drawn;
  const gaps = [w.missing.planned ? "planned closures" : "", w.missing.live ? "accidents" : "", w.missing.london ? "London" : ""].filter(Boolean).join(", ");
  const more = gaps ? `NOT checked: ${gaps}.` : `Checked ${clock(w.at)}.`;
  if (w.fault === "low" && now)
    return { tone: "hot", head: `LOW BRIDGE ${feetText(w.low?.low ?? 0)}${w.low?.road ? ` ON ${w.low.road.toUpperCase()}` : ""}`, sub: `Your trailer is ${feetText(inchesOf(now))}. Do not use this route. Open the map to draw it again.` };
  if (w.fault === "unchecked") return { tone: "hot", head: "HEIGHTS NOT CHECKED", sub: "The height limits on this saved route are not checked yet. Keep the app open with a signal, or open the map." };
  if (w.fault === "lower" && now) return { tone: "hot", head: `DRAWN FOR ${feetText(inchesOf(drawn))}`, sub: `Your trailer is ${feetText(inchesOf(now))}. Open the map to draw it again.` };
  if (w.checking) return { tone: "idle", head: "CHECKING\u2026", sub: "" };
  const first = main.serious[0]?.event;
  if (first) {
    const rest = main.serious.length - 1;
    const spare = report.allBlocked ? (report.variants.length > 1 ? "Every saved way is affected." : "No spare saved. Draw one on the map.") : `${report.variants[report.pick].variant.name} has no known closure.`;
    return { tone: "hot", head: `${first.road} ${first.kind} ${first.where}`, sub: `${rest ? `And ${rest} more. ` : ""}${spare} ${more}`.trim() };
  }
  if (w.missing.planned) return { tone: "hot", head: "CLOSURES NOT CHECKED", sub: `No answer. ${more}` };
  return { tone: gaps ? "warn" : "ok", head: "NO KNOWN CLOSURE", sub: `${more} Motorways, main A roads and London only. Not an all-clear.` };
}
