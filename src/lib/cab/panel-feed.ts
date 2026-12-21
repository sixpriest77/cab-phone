/**
 * Road issues for the panel's own download (panel firmware 3.4+).
 * Used by the phone app (display helpers) and by the /api/panel Netlify Function,
 * so the panel shows exactly what the app would show.
 */
import { matchRoads, mergeRoadEvents, type PanelLine, type RoadEvent } from "./model.ts";
import { evaluate, journeyRoads, panelLines, type Journey, type Report } from "./route.ts";

export type Feed = { live: boolean; closures: boolean; tfl: boolean };

/** Make a place text short enough for the panel. A planned closure keeps its time window at the end. */
export function fitWhere(raw: string) {
  const clean = raw
    .replace(/\u00b7/g, ".")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const max = 40;
  if (clean.length <= max) return clean;
  const time = clean.match(/(\d{1,2}:\d{2}-\d{1,2}:\d{2})\s*$/);
  if (!time || time.index == null) return clean.slice(0, max);
  const clock = time[1];
  const head = clean.slice(0, time.index).replace(/[.\s]+$/, "");
  const room = max - clock.length - 3;
  if (room < 4) return clock;
  return `${head.slice(0, room).trim()} . ${clock}`;
}

export function kindLabel(event: RoadEvent) {
  return event.severity === "Planned" ? "PLANNED" : event.kind;
}

/** Lines that say a feed is missing, so an empty list is never mistaken for a clear road. */
export function feedWarnings(feed: Feed | null): PanelLine[] {
  if (!feed) return [];
  if (!feed.live && !feed.closures && !feed.tfl) return [{ road: "NO", text: "DATA", where: "FEEDS DID NOT ANSWER" }];
  const out: PanelLine[] = [];
  if (!feed.live) out.push({ road: "NH", text: "PART DATA", where: "LIVE EVENTS MISSING" });
  else if (!feed.closures) out.push({ road: "NH", text: "PART DATA", where: "PLANNED CLOSURES MISSING" });
  if (!feed.tfl) out.push({ road: "TFL", text: "NO DATA", where: "LONDON ROADS MISSING" });
  return out;
}

/** The lines for the panel, with the warnings on top. Same rules in the app and on the server. */
export function linesFor(report: Report, feed: Feed | null): PanelLine[] {
  const noRoads = (report.variants[report.pick]?.legs.length ?? 0) === 0;
  return panelLines(report, fitWhere, [
    ...feedWarnings(feed),
    // A trip with no readable road must never look like an all-clear.
    ...(noRoads ? [{ road: "NO", text: "ROADS SET", where: "CHOOSE ON PHONE" }] : []),
  ]);
}

/** What the app hands the panel to watch: {"watch": Watch}. Short keys, the panel stores it as is. */
export type Watch = {
  v: 1;
  j: { name: string; reverse: boolean; variants: { name: string; text: string }[] };
  /** ds = delaysSerious, su = showUnplaced, os = onlySerious */
  o: { ds: boolean; su: boolean; os: boolean };
  /** Event ids the driver hid that are still hidden. */
  m: string[];
};

export const WATCH_MAX_BYTES = 3500;

export function makeWatch(journey: Journey, opts: { delaysSerious: boolean; showUnplaced: boolean; onlySerious: boolean }, muted: Iterable<string>): Watch {
  const w: Watch = {
    v: 1,
    j: {
      name: journey.name.slice(0, 40),
      reverse: journey.reverse === true,
      variants: journey.variants.slice(0, 4).map((v) => ({ name: v.name.slice(0, 20), text: v.text })),
    },
    o: { ds: opts.delaysSerious, su: opts.showUnplaced, os: opts.onlySerious },
    m: [...muted].slice(0, 40),
  };
  // Keep it under the size the panel accepts: trim the longest route text a line at a time.
  const size = () => new TextEncoder().encode(JSON.stringify({ watch: w })).length;
  while (size() > WATCH_MAX_BYTES) {
    const longest = w.j.variants.reduce((a, b) => (b.text.length > a.text.length ? b : a), w.j.variants[0]);
    if (!longest || !longest.text) {
      if (w.m.length) w.m.pop();
      else break;
      continue;
    }
    const cut = longest.text.lastIndexOf("\n");
    longest.text = cut > 0 ? longest.text.slice(0, cut) : longest.text.slice(0, Math.floor(longest.text.length / 2));
  }
  return w;
}

/** Turn a watch from the panel back into a journey and options. Anything odd is dropped. */
export function readWatch(input: unknown): { journey: Journey; ds: boolean; su: boolean; os: boolean; muted: Set<string> } | null {
  // The panel may send the bare object or the {"watch": ...} wrapper it got from the app.
  const outer = input as { watch?: unknown } | null;
  const w = (outer && typeof outer === "object" && outer.watch ? outer.watch : input) as Partial<Watch> | null;
  if (!w || typeof w !== "object" || !w.j || !Array.isArray(w.j.variants)) return null;
  const variants = w.j.variants.slice(0, 4).map((v, i) => ({
    id: `v${i}`,
    name: String(v?.name ?? `ROUTE ${i + 1}`).slice(0, 20),
    text: String(v?.text ?? "").slice(0, 2000),
  }));
  if (!variants.length) return null;
  return {
    journey: { id: "panel", name: String(w.j.name ?? "").slice(0, 40), reverse: w.j.reverse === true, variants },
    ds: w.o?.ds === true,
    su: w.o?.su !== false,
    os: w.o?.os === true,
    muted: new Set(Array.isArray(w.m) ? w.m.slice(0, 80).map(String) : []),
  };
}

export type PanelAnswer = { ok: 0 | 1; lines: PanelLine[]; updated: string; serious: string[] };

export function londonClock(d = new Date()) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

/** Server side: fetch the feeds and build the panel's lines. */
export async function panelAnswer(
  input: unknown,
  feeds: {
    tfl: () => Promise<unknown>;
    national: (roads: string[]) => Promise<{ ok: boolean; events: RoadEvent[]; live: boolean; closures: boolean }>;
  },
  now = new Date(),
): Promise<PanelAnswer> {
  const watch = readWatch(input);
  if (!watch) return { ok: 0, lines: [{ road: "NO", text: "ROADS SET", where: "CHOOSE ON PHONE" }], updated: londonClock(now), serious: [] };
  const roads = journeyRoads(watch.journey);
  const [tflResult, nhResult] = await Promise.allSettled([feeds.tfl(), feeds.national(roads)]);
  const tflOk = tflResult.status === "fulfilled" && Array.isArray(tflResult.value);
  const national = nhResult.status === "fulfilled" ? nhResult.value : null;
  const feed: Feed = { live: !!national?.live, closures: !!national?.closures, tfl: tflOk };
  if (!feed.live && !feed.closures && !feed.tfl) {
    return { ok: 0, lines: feedWarnings(feed), updated: londonClock(now), serious: [] };
  }
  const tflEvents = tflOk ? matchRoads(roads, tflResult.value as never[]) : [];
  const events = mergeRoadEvents([national?.ok ? national.events : [], tflEvents]).filter((e) => !watch.muted.has(e.id));
  const report = evaluate(watch.journey.variants, events, {
    reverse: watch.journey.reverse === true,
    delaysSerious: watch.ds,
    showUnplaced: watch.su,
    onlySerious: watch.os,
    nowMs: now.getTime(),
  });
  const serious = [...new Set(report.variants.flatMap((v) => v.serious.map((h) => h.event.id)))].slice(0, 20);
  return { ok: 1, lines: linesFor(report, feed).slice(0, 6), updated: londonClock(now), serious };
}
