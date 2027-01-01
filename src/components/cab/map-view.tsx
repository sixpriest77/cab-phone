import { tr } from "@/i18n/lang";
import type { Mark } from "@/lib/cab/marks";
import { useEffect, useRef, useState } from "react";
import { type GeoJSONSource, LngLatBounds, type LngLatLike, Map as GlMap, type MapMouseEvent, type MapTouchEvent, Marker, type StyleSpecification, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { MARGIN_IN, NEAR_IN, isTooLow, type Plan, type Pt, type RouteAnswer, feetText, held, points, metresToLine, thin, withoutVia } from "@/lib/cab/truck-map";
import { isOnRoute } from "@/lib/cab/draw-way";
import { limitFrom } from "@/lib/cab/road-tiles";

setWorkerUrl(workerUrl);

const ROUTE = "#1f6feb";
const RED = "#d01f1a";
const AMBER = "#e2a21a";
/** A sign this close to the route counts as beside it. */
const BESIDE_M = 150;
/** Only this close can a finger draw, and the two ends be moved. */
const DRAW_ZOOM = 12.5;
const FONT = ["Panel Narrow"];
const xy = (p: Pt): [number, number] => [p[1], p[0]];

/** Truck limits that only count at set hours. */
const HOURS = "#7b3fb5";
type Expr = never;
const by = (stops: [number, number][]) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops.flat()] as unknown as Expr;
const isRoad = (...names: string[]) => ["in", ["get", "category"], ["literal", names]] as unknown as Expr;

/** Limits in inches, as text like 15'0". */
const inches = ["to-number", ["get", "max_height"], 9999];
const limitText = ["concat", ["to-string", ["floor", ["/", inches, 12]]], "'", ["to-string", ["%", inches, 12]], '"'] as unknown as Expr;
const isLimit = ["all", ["has", "max_height"], ["==", ["to-string", ["get", "max_height_unit"]], "9"]];
const upTo = (n: number) => ["all", ...isLimit.slice(1), ["<=", inches, n]] as unknown as Expr;
const noLorry = ["any", ["has", "max_weight"], ["has", "no_entry_icon"], ["has", "max_width"], ["has", "max_length"]];
/** In London nearly every street has a night limit, which would cover the map: those show only from close up. */
const always = ["all", noLorry, ["!=", ["get", "category"], "path"], ["!", ["has", "max_weight_period"]]] as unknown as Expr;
const sometimes = ["all", noLorry, ["has", "max_weight_period"]] as unknown as Expr;

/** Signs beside the route from far out, all others only from close up. The lowest gets its place first. */
function signs(height: number, line: Pt[] | null): StyleSpecification["layers"] {
  const near = line && ["<", ["distance", { type: "LineString", coordinates: line.map(xy) }], BESIDE_M];
  const low = upTo(height + MARGIN_IN);
  const close = ["all", upTo(height + NEAR_IN), [">", inches, height + MARGIN_IN]];
  const layer = (id: string, filter: unknown, minzoom: number, image: string): StyleSpecification["layers"][number] => ({
    id, type: "symbol", source: "t", "source-layer": "roads", minzoom, filter: filter as Expr,
    layout: { "symbol-placement": "point", "icon-image": image, "icon-size": by([[9, 0.42], [13, 0.52], [16, 0.7]]), "text-field": limitText, "text-font": FONT, "text-size": by([[9, 6.5], [13, 8], [16, 10.5]]), "icon-padding": 1, "text-padding": 0, "symbol-sort-key": inches as unknown as Expr },
    paint: { "text-color": "#111" },
  });
  return [
    layer("near", close, 14, "near"),
    layer("low", low, 13, "low"),
    layer("near-route", near ? ["all", close, near] : false, 11, "near"),
    layer("low-route", near ? ["all", low, near] : false, 9, "low"),
  ];
}

function style(height: number): StyleSpecification {
  const road = (id: string, names: string[], color: string, width: [number, number][], minzoom = 0): StyleSpecification["layers"] => [
    { id: `${id}-edge`, type: "line", source: "t", "source-layer": "roads", minzoom, filter: isRoad(...names), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#b9b2a2", "line-width": by(width.map(([z, w]) => [z, w + 1.6])) } },
    { id, type: "line", source: "t", "source-layer": "roads", minzoom, filter: isRoad(...names), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": color, "line-width": by(width) } },
  ];
  const fill = (id: string, layer: string, color: string, filter?: Expr) =>
    ({ id, type: "fill", source: "t", "source-layer": layer, ...(filter ? { filter } : {}), paint: { "fill-color": color } }) as StyleSpecification["layers"][number];
  return {
    version: 8,
    sources: {
      t: { type: "vector", tiles: [`${location.origin}/api/map/tile/{z}/{x}/{y}`], minzoom: 5, maxzoom: 14, attribution: "© TomTom" },
      route: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      trace: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      ways: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      marks: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#efece3" } },
      fill("wood", "earth_cover", "#d3e2c4", ["==", ["get", "category"], "woody"] as unknown as Expr),
      fill("town", "land_use", "#e4dfd3", ["==", ["get", "category"], "built_up_area"] as unknown as Expr),
      fill("water", "water", "#a9cce0"),
      ...road("small", ["street", "minor"], "#ffffff", [[12, 0.8], [15, 5], [18, 16]], 12),
      ...road("b", ["tertiary", "secondary"], "#ffffff", [[8, 0.6], [12, 2.2], [15, 7], [18, 20]], 9),
      ...road("a", ["primary", "trunk"], "#f8dd8a", [[6, 0.8], [10, 2], [14, 7], [18, 24]]),
      ...road("m", ["motorway"], "#f0a45c", [[6, 1.4], [10, 3], [14, 9], [18, 28]]),
...([["no-lorry", always, 12], ["no-lorry-night", sometimes, 14.5]] as const).map(([id, filter, minzoom]): StyleSpecification["layers"][number] => ({
        id, type: "line", source: "t", "source-layer": "roads", minzoom, filter, paint: { "line-color": id === "no-lorry" ? RED : HOURS, "line-opacity": 0.65, "line-dasharray": [2, 2], "line-width": by([[12, 1], [15, 3]]) },
      })),
      { id: "ways-edge", type: "line", source: "ways", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": by([[6, 6], [12, 9], [16, 14]]) } },
      { id: "ways", type: "line", source: "ways", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#7d8591", "line-width": by([[6, 3.6], [12, 5.6], [16, 10]]) } },
      { id: "route-edge", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#0b2f73", "line-width": by([[6, 5], [12, 8], [16, 13]]), "line-opacity": ["case", ["get", "old"], 0.3, 1] } },
      { id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": by([[6, 3.4], [12, 5.6], [16, 10]]), "line-opacity": ["case", ["get", "old"], 0.35, 1] } },
      { id: "trace", type: "line", source: "trace", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#c2189b", "line-width": 7, "line-opacity": 0.75 } },
      { id: "street-name", type: "symbol", source: "t", "source-layer": "roads", minzoom: 14, filter: ["has", "name"], layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": FONT, "text-size": 13 }, paint: { "text-color": "#4b463b", "text-halo-color": "#fff", "text-halo-width": 1.5 } },
      { id: "road-number", type: "symbol", source: "t", "source-layer": "roads", minzoom: 7, filter: ["has", "shield_icon_text_0"], layout: { "symbol-placement": "line", "symbol-spacing": 320, "text-rotation-alignment": "viewport", "text-field": ["get", "shield_icon_text_0"], "text-font": FONT, "text-size": 13, "text-padding": 14 }, paint: { "text-color": ["match", ["slice", ["get", "shield_icon_text_0"], 0, 1], ["M", "A"], "#fff", "#111"], "text-halo-color": ["match", ["slice", ["get", "shield_icon_text_0"], 0, 1], "M", "#1c4f9c", "A", "#1d6b3f", "#fff"], "text-halo-width": 3 } },
      { id: "place", type: "symbol", source: "t", "source-layer": "places", maxzoom: 14, layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["to-number", ["get", "display_class"], 12], 5, 19, 12, 13], "symbol-sort-key": ["to-number", ["get", "priority"], 200], "text-padding": 8 }, paint: { "text-color": "#26231c", "text-halo-color": "#fff", "text-halo-width": 2 } },
      // Every low bridge keeps its dot, also where its sign has no room.
      { id: "dot", type: "symbol", source: "t", "source-layer": "roads", minzoom: 10, filter: upTo(height + MARGIN_IN), layout: { "symbol-placement": "point", "icon-image": "dot", "icon-size": by([[10, 0.6], [14, 1]]), "icon-allow-overlap": true, "icon-ignore-placement": true } },
      ...signs(height, null),
      { id: "marks", type: "symbol", source: "marks", layout: { "icon-image": "mark", "icon-size": by([[6, 0.4], [12, 0.7], [16, 1]]), "icon-allow-overlap": true, "icon-ignore-placement": true } },
    ],
  };
}

/** A round sign: red ring for a bridge the trailer does not fit under, amber for one only just higher. */
function sign(ring: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 84;
  const g = c.getContext("2d")!;
  g.beginPath();
  g.arc(42, 42, 40, 0, 7);
  g.fillStyle = ring;
  g.fill();
  g.beginPath();
  g.arc(42, 42, 31, 0, 7);
  g.fillStyle = "#fff";
  g.fill();
  return g.getImageData(0, 0, 84, 84);
}

/** A driver's own warning: amber square, black edge. */
function markSign() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "#111";
  g.beginPath();
  g.roundRect(0, 0, 64, 64, 14);
  g.fill();
  g.fillStyle = AMBER;
  g.beginPath();
  g.roundRect(6, 6, 52, 52, 9);
  g.fill();
  g.fillStyle = "#111";
  g.fillRect(28, 14, 8, 24);
  g.fillRect(28, 43, 8, 8);
  return g.getImageData(0, 0, 64, 64);
}

function dot() {
  const c = document.createElement("canvas");
  c.width = c.height = 20;
  const g = c.getContext("2d")!;
  g.beginPath();
  g.arc(10, 10, 9, 0, 7);
  g.fillStyle = "#fff";
  g.fill();
  g.beginPath();
  g.arc(10, 10, 7, 0, 7);
  g.fillStyle = RED;
  g.fill();
  return g.getImageData(0, 0, 20, 20);
}

function pin(label: string, cls: string) {
  const el = document.createElement("div");
  el.className = `map-pin ${cls}`;
  el.textContent = label;
  return el;
}

const traceLine = (pts: Pt[]) => ({ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: pts.map(xy) } });

const features = (line: RouteAnswer | null, old: boolean, permit: boolean) => {
  const part = (pts: Pt[], color: string) => ({ type: "Feature" as const, properties: { old, color }, geometry: { type: "LineString" as const, coordinates: pts.map(xy) } });
  return {
    type: "FeatureCollection" as const,
    features: line ? [part(line.line, ROUTE), ...line.bad.flatMap(([a, b], i) => (b > a ? [part(line.line.slice(a, b + 1), permit && line.why?.[i]?.night ? AMBER : RED)] : []))] : [],
  };
};

export type MapViewProps = {
  plan: Plan;
  drawn: RouteAnswer | null;
  /** The line belongs to an earlier plan or a lower trailer: shown pale. */
  old: boolean;
  /** Trailer height in inches. */
  height: number;
  team: string;
  /** Goes up by one to show the next red part. */
  look: number;
  /** A place to show. */
  spot: Pt | null;
  /** A finger draws now. `trace`: the way drawn so far, in one or more goes. */
  drawing: boolean;
  trace: Pt[];
  /** `blur`: how many metres off the finger may be at this zoom. */
  onTrace: (trace: Pt[], blur: number) => void;
  onPlan: (next: Plan) => void;
  onTrouble: (message: string) => void;
  /** The company has a London night permit: that limit is amber, not red. */
  permit: boolean;
  /** Ways to choose from, `at` the one that is drawn. Empty: not choosing. */
  ways: RouteAnswer[];
  at: number;
  onWay: (i: number) => void;
  /** Taps on the map are points of the way. `px`: metres in a pixel. */
  onTap: ((at: Pt, px: number) => void) | null;
  taps: { at: Pt; kind: "" | "bad" | "busy" }[];
  /** The drivers' own warnings. */
  marks: Mark[];
  onMark: (id: string) => void;
};

export default function MapView({ plan, drawn, old, height, team, look, spot, drawing, trace, onTrace, onPlan, onTrouble, permit, ways, at, onWay, onTap, taps, marks, onMark }: MapViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<GlMap | null>(null);
  const live = useRef({ plan, drawn, old, height, drawing, trace, onTrace, onPlan, onTrouble, permit, ways, at, onWay, onTap, marks, onMark });
  live.current = { plan, drawn, old, height, drawing, trace, onTrace, onPlan, onTrouble, permit, ways, at, onWay, onTap, marks, onMark };
  const tapping = !!onTap;
  const framed = useRef("");
  const [close, setClose] = useState(false);

  const paint = () => {
    const m = map.current;
    const src = m?.getSource("route") as GeoJSONSource | undefined;
    if (!m || !src) return;
    const { drawn: d, old: o, plan: p, permit: ok } = live.current;
    src.setData(features(d, o, ok));
    (m.getSource("marks") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: live.current.marks.map((k) => ({ type: "Feature" as const, properties: { id: k.id }, geometry: { type: "Point" as const, coordinates: xy(k.at) } })) });
    const { ways: all, at: n } = live.current;
    (m.getSource("ways") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: all.flatMap((w, i) => (i === n ? [] : [{ ...traceLine(w.line), properties: { n: i } }])) });
    const ends = JSON.stringify([p.from, p.to, all.length]);
    if (d && !o && framed.current !== ends && !(framed.current && !all.length && framed.current.startsWith(JSON.stringify([p.from, p.to]).slice(0, -1)))) {
      framed.current = ends;
      const shown = [d, ...all].flatMap((w) => w.line);
      let [s, w, n2, e] = [90, 180, -90, -180];
      for (const [la, lo] of shown) [s, w, n2, e] = [Math.min(s, la), Math.min(w, lo), Math.max(n2, la), Math.max(e, lo)];
      m.fitBounds([[w, s], [e, n2]], { padding: 46, maxZoom: 15, duration: 0 });
    }
  };

  useEffect(() => {
    const start = live.current.plan;
    let m: GlMap;
    try {
      m = new GlMap({
        container: box.current!,
        style: style(height),
        bounds: [[Math.min(start.from.lon, start.to.lon), Math.min(start.from.lat, start.to.lat)], [Math.max(start.from.lon, start.to.lon), Math.max(start.from.lat, start.to.lat)]],
        fitBoundsOptions: { padding: 46, maxZoom: 15 },
        maxBounds: [[-11, 48.5], [4.5, 61.5]],
        minZoom: 5,
        maxZoom: 18,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        attributionControl: { compact: false },
        transformRequest: (url) => (url.startsWith(`${location.origin}/api/map/`) ? { url, headers: { "X-Team-Code": team } } : { url }),
      });
    } catch {
      live.current.onTrouble("This phone cannot show the map.");
      return;
    }
    map.current = m;
    m.touchZoomRotate.disableRotation();
    m.setMissingStyleImageResolver((id) => {
      if (id === "dot") m.addImage(id, dot(), { pixelRatio: 2 });
      if (id === "mark") m.addImage(id, markSign(), { pixelRatio: 2 });
      if (id === "low" || id === "near") m.addImage(id, sign(id === "low" ? RED : AMBER), { pixelRatio: 2 });
    });
    m.on("load", paint);
    const zoomed = () => setClose(m.getZoom() >= DRAW_ZOOM);
    m.on("zoom", zoomed);
    zoomed();
    m.on("error", (e) => {
      const status = (e.error as { status?: number }).status;
      if (status === 429) live.current.onTrouble("Map allowance used up. The map may have gaps.");
      else if (status === 401) live.current.onTrouble("Wrong team code.");
      else if (status || !navigator.onLine) live.current.onTrouble("The map did not load. Bridges may be missing.");
    });

    // One finger draws, two move the map.
    const begin = (e: MapMouseEvent | MapTouchEvent) => {
      if (!live.current.drawing || m.getZoom() < DRAW_ZOOM || ("points" in e && e.points.length > 1)) return;
      e.preventDefault();
      const mine: Pt[] = [[e.lngLat.lat, e.lngLat.lng]];
      let last = e.point;
      const show = (more: Pt[]) => (m.getSource("trace") as GeoJSONSource | undefined)?.setData(traceLine([...live.current.trace, ...more]));
      const move = (n: MapMouseEvent | MapTouchEvent) => {
        if ("points" in n && n.points.length > 1) return cancel();
        if (last.dist(n.point) < 3) return;
        last = n.point;
        mine.push([n.lngLat.lat, n.lngLat.lng]);
        show(mine);
      };
      const second = (n: MapTouchEvent) => n.points.length > 1 && cancel();
      const stop = () => {
        m.off("mousemove", move);
        m.off("touchmove", move);
        m.off("touchstart", second);
        m.off("mouseup", drop);
        m.off("touchend", drop);
        m.off("touchcancel", cancel);
      };
      const cancel = () => {
        stop();
        show([]);
      };
      const drop = () => {
        stop();
        // Four pixels: as close as a finger gets.
        if (mine.length > 2) live.current.onTrace([...live.current.trace, ...mine], (4 * 78271.5 * Math.cos((mine[0][0] * Math.PI) / 180)) / 2 ** m.getZoom());
        else show([]);
      };
      m.on("mousemove", move);
      m.on("touchmove", move);
      m.on("touchstart", second);
      m.on("mouseup", drop);
      m.on("touchend", drop);
      m.on("touchcancel", cancel);
    };
    m.on("mousedown", begin);
    m.on("touchstart", begin);

    // A tap on a small sign shows it large.
    let bubble: Marker | null = null;
    m.on("click", (e) => {
      bubble?.remove();
      bubble = null;
      if (live.current.drawing) return;
      if (live.current.onTap) return live.current.onTap([e.lngLat.lat, e.lngLat.lng], (78271.5 * Math.cos((e.lngLat.lat * Math.PI) / 180)) / 2 ** m.getZoom());
      const { x, y } = e.point;
      const hit = (layers: string[], r: number) => m.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers });
      const mark = hit(["marks"], 14)[0];
      if (mark) return live.current.onMark(String(mark.properties.id));
      const f = hit(["low-route", "near-route", "low", "near", "dot"], 16)[0] ?? hit(["no-lorry", "no-lorry-night"], 8)[0];
      const limit = f && limitFrom(f.properties, [[e.lngLat.lat, e.lngLat.lng]]);
      if (!f || !limit) {
        const other = hit(["ways-edge"], 14)[0];
        return void (other && live.current.onWay(Number(other.properties.n)));
      }
      const g = f.geometry;
      const mid = g.type === "LineString" ? g.coordinates[g.coordinates.length >> 1] : g.type === "Point" ? g.coordinates : null;
      const at: Pt = limit.low !== undefined && mid ? [mid[1], mid[0]] : [e.lngLat.lat, e.lngLat.lng];
      const el = document.createElement("div");
      el.className = "map-sign";
      const big = document.createElement("strong");
      big.textContent = limit.low !== undefined ? feetText(limit.low) : tr(limit.text);
      if (limit.low === undefined) big.className = "text";
      else if (!isTooLow(limit.low, live.current.height)) big.className = "near";
      const road = document.createElement("span");
      road.textContent = [f.properties.shield_icon_text_0, f.properties.name].filter(Boolean).join(", ") || tr("Road without a name");
      const where = document.createElement("span");
      where.textContent = "…";
      el.append(big, road, where);
      const mine = new Marker({ element: el, anchor: "bottom" }).setLngLat(xy(at)).addTo(m);
      bubble = mine;
      const { drawn: d, old: o } = live.current;
      void isOnRoute(at, limit.text, d && !o ? d.line : null, live.current.height, team).then((on) => {
        where.textContent = on === null ? "" : tr(on ? "ON YOUR ROUTE" : "Not on your route");
        if (on) el.classList.add("on");
      });
    });
    return () => {
      map.current = null;
      m.remove();
    };
    // The map is made once; later changes go through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(paint, [drawn, old, plan, permit, ways, at, marks]);

  // A number on each way, where it is furthest from the others.
  useEffect(() => {
    const m = map.current;
    if (!m || ways.length < 2) return;
    const lines = ways.map((w) => thin({ ...w, cuts: [], bad: [] }, 50).line);
    const marks = lines.map((line, i) => {
      const rest = lines.filter((_, j) => j !== i);
      let [best, far] = [line[line.length >> 1], -1];
      for (const p of points(line, 1000)) {
        const d = Math.min(...rest.map((r) => metresToLine(p, r)));
        if (d > far) [best, far] = [p, d];
      }
      const el = pin(String(i + 1), i === at ? "way on" : "way");
      el.addEventListener("click", (e) => (e.stopPropagation(), live.current.onWay(i)));
      return new Marker({ element: el }).setLngLat(xy(best)).addTo(m);
    });
    return () => marks.forEach((k) => k.remove());
  }, [ways, at]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const marks = taps.map((t, i) => new Marker({ element: pin(String(i + 1), `way tap ${t.kind}`) }).setLngLat(xy(t.at)).addTo(m));
    return () => marks.forEach((k) => k.remove());
  }, [taps]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const set = () => {
      m.setFilter("dot", upTo(height + MARGIN_IN));
      // Coarser than the drawn line: this runs for every sign.
      for (const l of signs(height, drawn && thin(drawn, 30).line)) if ("filter" in l) m.setFilter(l.id, l.filter);
    };
    if (m.isStyleLoaded()) set();
    else m.once("load", set);
    return () => void m.off("load", set);
  }, [height, drawn]);

  useEffect(() => {
    const [a, b] = drawn?.bad[look % drawn.bad.length] ?? [0, 0];
    const m = map.current;
    if (!look || !m || !drawn) return;
    const bounds = new LngLatBounds();
    for (const p of drawn.line.slice(a, b + 1)) bounds.extend(xy(p));
    m.fitBounds(bounds, { padding: 70, maxZoom: 15.5 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look]);

  useEffect(() => {
    const m = map.current;
    (m?.getSource("trace") as GeoJSONSource | undefined)?.setData(traceLine(trace));
  }, [trace]);

  // A limit on the route itself is told large, without a tap.
  useEffect(() => {
    const m = map.current;
    if (!m || !drawn || old) return;
    const marks = drawn.bad.flatMap(([a, b], i) => {
      const w = drawn.why?.[i];
      if (!w?.text || (permit && w.night)) return [];
      const el = document.createElement("div");
      el.className = "map-limit";
      el.textContent = tr(w.text);
      return [new Marker({ element: el, anchor: "bottom", offset: [0, -8] }).setLngLat(xy(drawn.line[(a + b) >> 1])).addTo(m)];
    });
    return () => marks.forEach((k) => k.remove());
  }, [drawn, old, permit]);

  // The two ends and the pulled points of older routes can be moved too. A tap on a pulled point takes it away.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const add = (at: LngLatLike, label: string, cls: string, put: (p: { lat: number; lng: number }) => Plan, tap?: () => Plan) => {
      const el = pin(label, cls);
      const mark = new Marker({ element: el, draggable: close && !drawing && !tapping }).setLngLat(at).addTo(m);
      let moved = false;
      mark.on("dragstart", () => (moved = true));
      mark.on("dragend", () => {
        live.current.onPlan(put(mark.getLngLat()));
        setTimeout(() => (moved = false));
      });
      if (tap && close && !drawing && !tapping) el.addEventListener("click", () => !moved && live.current.onPlan(tap()));
      return mark;
    };
    const end = (which: "from" | "to", label: string) =>
      add([plan[which].lon, plan[which].lat], label, "end", (q) => ({ ...plan, [which]: { name: "Point on the map", lat: q.lat, lon: q.lng }, free: plan.free?.filter((n) => n !== (which === "from" ? 0 : plan.vias.length)) }));
    const marks = [
      // The points of a drawn way are only for the route planner.
      ...plan.vias.flatMap((v, i) =>
        held(plan, v) || plan.free?.includes(i) || plan.free?.includes(i + 1)
          ? []
          : [add(xy(v), "", "via", (q) => ({ ...plan, vias: plan.vias.map((w, j): Pt => (j === i ? [q.lat, q.lng] : w)) }), () => withoutVia(plan, i))],
      ),
      end("from", "A"),
      end("to", "B"),
    ];
    return () => marks.forEach((k) => k.remove());
  }, [plan, close, drawing, tapping]);

  useEffect(() => {
    if (spot) map.current?.easeTo({ center: xy(spot), zoom: Math.max(map.current.getZoom(), 15) });
  }, [spot]);

  return (
    <div className={drawing || tapping ? "map-box drawing" : "map-box"}>
      <div ref={box} />
      {drawing ? <p className="map-hint">{close ? "One finger draws, two move the map" : "Zoom in with two fingers to draw"}</p> : null}
    </div>
  );
}
