/** The road lines for the panel and its picture in the app. */
import type { PanelLine, RoadEvent } from "./model.ts";
import { panelLines, type Report } from "./route.ts";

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

/** The lines for the panel, with the warnings on top. */
export function linesFor(report: Report, feed: Feed | null): PanelLine[] {
  const noRoads = (report.variants[report.pick]?.legs.length ?? 0) === 0;
  return panelLines(report, fitWhere, [
    ...feedWarnings(feed),
    // A trip with no readable road must never look like an all-clear.
    ...(noRoads ? [{ road: "NO", text: "ROADS SET", where: "CHOOSE ON PHONE" }] : []),
  ]);
}
