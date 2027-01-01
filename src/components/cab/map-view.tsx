import { useEffect, useRef, useState } from "react";
import { type GeoJSONSource, LngLatBounds, type LngLatLike, Map as GlMap, type MapMouseEvent, type MapTouchEvent, Marker, type StyleSpecification, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { type Hit, hoursText, isSerious } from "@/lib/cab/closures";
import { NEAR_IN, type Plan, type Pt, type RouteAnswer, insertAt, thin } from "@/lib/cab/truck-map";

setWorkerUrl(workerUrl);

const ROUTE = "#1f6feb";
const RED = "#d01f1a";
const AMBER = "#e2a21a";
/** A sign this close to the route counts as beside it. */
const BESIDE_M = 150;
/** Only this close can a finger change the route. Further out every touch just moves the map. */
const PULL_ZOOM = 12;
const FONT = ["Panel Narrow"];
const xy = (p: Pt): [number, number] => [p[1], p[0]];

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
  const low = upTo(height);
  const close = ["all", upTo(height + NEAR_IN), [">", inches, height]];
  const layer = (id: string, filter: unknown, minzoom: number, image: string): StyleSpecification["layers"][number] => ({
    id, type: "symbol", source: "t", "source-layer": "roads", minzoom, filter: filter as Expr,
    layout: { "symbol-placement": "point", "icon-image": image, "icon-size": by([[9, 0.75], [13, 1]]), "text-field": limitText, "text-font": FONT, "text-size": by([[9, 10.5], [13, 14]]), "icon-padding": 1, "text-padding": 0, "symbol-sort-key": inches as unknown as Expr },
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
      hits: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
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
        id, type: "line", source: "t", "source-layer": "roads", minzoom, filter, paint: { "line-color": RED, "line-opacity": 0.65, "line-dasharray": [2, 2], "line-width": by([[12, 1], [15, 3]]) },
      })),
      { id: "route-edge", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#0b2f73", "line-width": by([[6, 5], [12, 8], [16, 13]]), "line-opacity": ["case", ["get", "old"], 0.3, 1] } },
      { id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": by([[6, 3.4], [12, 5.6], [16, 10]]), "line-opacity": ["case", ["get", "old"], 0.35, 1] } },
      { id: "hits-edge", type: "line", source: "hits", layout: { "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": by([[6, 7], [12, 11], [16, 17]]) } },
      { id: "hits", type: "line", source: "hits", layout: { "line-cap": "round" }, paint: { "line-color": ["get", "color"], "line-width": by([[6, 4.5], [12, 7.5], [16, 12]]) } },
      { id: "route-hit", type: "line", source: "route", paint: { "line-color": "#000", "line-opacity": 0, "line-width": 34 } },
      { id: "street-name", type: "symbol", source: "t", "source-layer": "roads", minzoom: 14, filter: ["has", "name"], layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": FONT, "text-size": 13 }, paint: { "text-color": "#4b463b", "text-halo-color": "#fff", "text-halo-width": 1.5 } },
      { id: "road-number", type: "symbol", source: "t", "source-layer": "roads", minzoom: 7, filter: ["has", "shield_icon_text_0"], layout: { "symbol-placement": "line", "symbol-spacing": 320, "text-rotation-alignment": "viewport", "text-field": ["get", "shield_icon_text_0"], "text-font": FONT, "text-size": 13, "text-padding": 14 }, paint: { "text-color": ["match", ["slice", ["get", "shield_icon_text_0"], 0, 1], ["M", "A"], "#fff", "#111"], "text-halo-color": ["match", ["slice", ["get", "shield_icon_text_0"], 0, 1], "M", "#1c4f9c", "A", "#1d6b3f", "#fff"], "text-halo-width": 3 } },
      { id: "place", type: "symbol", source: "t", "source-layer": "places", maxzoom: 14, layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["to-number", ["get", "display_class"], 12], 5, 19, 12, 13], "symbol-sort-key": ["to-number", ["get", "priority"], 200], "text-padding": 8 }, paint: { "text-color": "#26231c", "text-halo-color": "#fff", "text-halo-width": 2 } },
      // Every low bridge keeps its dot, also where its sign has no room.
      { id: "dot", type: "symbol", source: "t", "source-layer": "roads", minzoom: 10, filter: upTo(height), layout: { "symbol-placement": "point", "icon-image": "dot", "icon-size": by([[10, 0.6], [14, 1]]), "icon-allow-overlap": true, "icon-ignore-placement": true } },
      ...signs(height, null),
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
  /** What is in the way at the time of the trip. */
  hits: Hit[];
  /** Goes up by one to show the next closure or accident. */
  lookHit: number;
  /** Goes up by one to show the next red part. */
  look: number;
  /** The same for the pulled points. */
  lookVia: number;
  onPlan: (next: Plan) => void;
  onTrouble: (message: string) => void;
  /** The company has a London night permit: that limit is amber, not red. */
  permit: boolean;
};

export default function MapView({ plan, drawn, old, height, team, hits, lookHit, look, lookVia, onPlan, onTrouble, permit }: MapViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<GlMap | null>(null);
  const live = useRef({ plan, drawn, old, onPlan, onTrouble, permit });
  live.current = { plan, drawn, old, onPlan, onTrouble, permit };
  const framed = useRef("");
  const [close, setClose] = useState(false);

  const paint = () => {
    const m = map.current;
    const src = m?.getSource("route") as GeoJSONSource | undefined;
    if (!m || !src) return;
    const { drawn: d, old: o, plan: p, permit: ok } = live.current;
    src.setData(features(d, o, ok));
    const ends = JSON.stringify([p.from, p.to]);
    if (d && !o && framed.current !== ends) {
      framed.current = ends;
      const lats = d.line.map((q) => q[0]);
      const lons = d.line.map((q) => q[1]);
      m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 46, maxZoom: 15, duration: 0 });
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
      if (id === "low" || id === "near") m.addImage(id, sign(id === "low" ? RED : AMBER), { pixelRatio: 2 });
    });
    m.on("load", paint);
    const zoomed = () => setClose(m.getZoom() >= PULL_ZOOM);
    m.on("zoom", zoomed);
    zoomed();
    m.on("error", (e) => {
      const status = (e.error as { status?: number }).status;
      if (status === 429) live.current.onTrouble("Map allowance used up. The map may have gaps.");
      else if (status === 401) live.current.onTrouble("Wrong team code.");
      else if (status || !navigator.onLine) live.current.onTrouble("The map did not load. Bridges may be missing.");
    });

    // Pull the line on to another road.
    const grab = (e: MapMouseEvent | MapTouchEvent) => {
      const { drawn: d, old: o, plan: p } = live.current;
      if (m.getZoom() < PULL_ZOOM || !d || o || ("points" in e && e.points.length > 1) || (e.originalEvent.target as HTMLElement).closest(".map-pin")) return;
      e.preventDefault();
      const at = insertAt([e.lngLat.lat, e.lngLat.lng], d);
      const from = e.point;
      const ghost = new Marker({ element: pin("", "via") }).setLngLat(e.lngLat);
      let to: { lat: number; lng: number } | null = null;
      const move = (n: MapMouseEvent | MapTouchEvent) => {
        if ("points" in n && n.points.length > 1) return stop();
        if (!to && from.dist(n.point) < 10) return;
        if (!to) ghost.addTo(m);
        to = n.lngLat;
        ghost.setLngLat(n.lngLat);
      };
      const stop = () => {
        m.off("mousemove", move);
        m.off("touchmove", move);
        m.off("mouseup", drop);
        m.off("touchend", drop);
        m.off("touchcancel", stop);
        ghost.remove();
      };
      const drop = () => {
        stop();
        if (to) live.current.onPlan({ ...p, vias: [...p.vias.slice(0, at), [to.lat, to.lng], ...p.vias.slice(at)] });
      };
      m.on("mousemove", move);
      m.on("touchmove", move);
      m.on("mouseup", drop);
      m.on("touchend", drop);
      m.on("touchcancel", stop);
    };
    m.on("mousedown", "route-hit", grab);
    m.on("touchstart", "route-hit", grab);
    return () => {
      map.current = null;
      m.remove();
    };
    // The map is made once; later changes go through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(paint, [drawn, old, plan, permit]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const set = () => {
      m.setFilter("dot", upTo(height));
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

  // The two ends and the pulled points can be moved too. A tap on a pulled point takes it away.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const add = (at: LngLatLike, label: string, cls: string, put: (p: { lat: number; lng: number }) => Plan, tap?: () => Plan) => {
      const el = pin(label, cls);
      const mark = new Marker({ element: el, draggable: close }).setLngLat(at).addTo(m);
      let moved = false;
      mark.on("dragstart", () => (moved = true));
      mark.on("dragend", () => {
        live.current.onPlan(put(mark.getLngLat()));
        setTimeout(() => (moved = false));
      });
      if (tap && close) el.addEventListener("click", () => !moved && live.current.onPlan(tap()));
      return mark;
    };
    const end = (which: "from" | "to", label: string) =>
      add([plan[which].lon, plan[which].lat], label, "end", (q) => ({ ...plan, [which]: { name: "Point on the map", lat: q.lat, lon: q.lng } }));
    const marks = [
      ...plan.vias.map((v, i) =>
        add(xy(v), "", "via", (q) => ({ ...plan, vias: plan.vias.map((w, j): Pt => (j === i ? [q.lat, q.lng] : w)) }), () => ({ ...plan, vias: plan.vias.filter((_, j) => j !== i) })),
      ),
      end("from", "A"),
      end("to", "B"),
    ];
    return () => marks.forEach((k) => k.remove());
  }, [plan, close]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const order = [...hits].sort((a, b) => Number(isSerious(a)) - Number(isSerious(b)));
    const set = () =>
      (m.getSource("hits") as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: order.map((h) => ({ type: "Feature", properties: { color: isSerious(h) ? RED : AMBER }, geometry: { type: "LineString", coordinates: h.line.map(xy) } })),
      });
    if (m.isStyleLoaded()) set();
    else m.once("load", set);
    const tags = hits.filter(isSerious).map((h) => {
      const el = document.createElement("div");
      el.className = "map-tag";
      el.textContent = `${h.road ? `${h.road} ` : ""}${h.kind}\n${hoursText(h, Date.now())}`;
      return new Marker({ element: el, anchor: "left", offset: [14, 0] }).setLngLat(xy(h.line[h.line.length >> 1])).addTo(m);
    });
    return () => {
      m.off("load", set);
      tags.forEach((t) => t.remove());
    };
  }, [hits]);

  useEffect(() => {
    const bad = hits.filter(isSerious);
    const h = bad[(lookHit - 1) % bad.length];
    if (!lookHit || !h) return;
    const bounds = new LngLatBounds();
    for (const p of h.line) bounds.extend(xy(p));
    map.current?.fitBounds(bounds, { padding: 90, maxZoom: 14 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookHit]);

  useEffect(() => {
    const v = plan.vias[(lookVia - 1) % plan.vias.length];
    if (lookVia && v) map.current?.easeTo({ center: xy(v), zoom: Math.max(map.current.getZoom(), 14) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookVia]);

  return (
    <div className="map-box">
      <div ref={box} />
      {close ? null : <p className="map-hint">Zoom in to pull the route</p>}
    </div>
  );
}
