import { useEffect, useRef } from "react";
import { type GeoJSONSource, type LngLatLike, Map as GlMap, type MapMouseEvent, type MapTouchEvent, Marker, type StyleSpecification, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { NEAR_IN, type Plan, type Pt, type RouteAnswer, insertAt } from "@/lib/cab/truck-map";

setWorkerUrl(workerUrl);

const ROUTE = "#1f6feb";
const RED = "#d01f1a";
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
const noLorry = ["any", ["has", "max_weight"], ["has", "no_entry_icon"], ["has", "max_width"], ["has", "max_length"]] as unknown as Expr;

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
      { id: "no-lorry", type: "line", source: "t", "source-layer": "roads", minzoom: 11, filter: noLorry, paint: { "line-color": RED, "line-opacity": 0.65, "line-dasharray": [2, 2], "line-width": by([[11, 1], [15, 3]]) } },
      { id: "route-edge", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#0b2f73", "line-width": by([[6, 5], [12, 8], [16, 13]]), "line-opacity": ["case", ["get", "old"], 0.3, 1] } },
      { id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["case", ["get", "bad"], RED, ROUTE], "line-width": by([[6, 3.4], [12, 5.6], [16, 10]]), "line-opacity": ["case", ["get", "old"], 0.35, 1] } },
      { id: "route-hit", type: "line", source: "route", paint: { "line-color": "#000", "line-opacity": 0, "line-width": 34 } },
      { id: "street-name", type: "symbol", source: "t", "source-layer": "roads", minzoom: 14, filter: ["has", "name"], layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": FONT, "text-size": 13 }, paint: { "text-color": "#4b463b", "text-halo-color": "#fff", "text-halo-width": 1.5 } },
      { id: "road-number", type: "symbol", source: "t", "source-layer": "roads", minzoom: 7, filter: ["has", "shield_icon_text_0"], layout: { "symbol-placement": "line", "symbol-spacing": 320, "text-rotation-alignment": "viewport", "text-field": ["get", "shield_icon_text_0"], "text-font": FONT, "text-size": 13, "text-padding": 14 }, paint: { "text-color": ["match", ["slice", ["get", "shield_icon_text_0"], 0, 1], ["M", "A"], "#fff", "#111"], "text-halo-color": ["match", ["slice", ["get", "shield_icon_text_0"], 0, 1], "M", "#1c4f9c", "A", "#1d6b3f", "#fff"], "text-halo-width": 3 } },
      { id: "place", type: "symbol", source: "t", "source-layer": "places", maxzoom: 14, layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["to-number", ["get", "display_class"], 12], 5, 19, 12, 13], "symbol-sort-key": ["to-number", ["get", "priority"], 200], "text-padding": 8 }, paint: { "text-color": "#26231c", "text-halo-color": "#fff", "text-halo-width": 2 } },
      ...(["near", "low"] as const).map((id): StyleSpecification["layers"][number] => ({
        id, type: "symbol", source: "t", "source-layer": "roads", minzoom: 9,
        filter: id === "low" ? upTo(height) : (["all", upTo(height + NEAR_IN), [">", inches, height]] as unknown as Expr),
        layout: { "symbol-placement": "point", "icon-image": id, "icon-size": by([[9, 0.55], [13, 1]]), "icon-rotation-alignment": "viewport", "text-rotation-alignment": "viewport", "text-field": limitText, "text-font": FONT, "text-size": by([[9, 8], [13, 14]]), "icon-allow-overlap": id === "low", "text-allow-overlap": id === "low", "icon-padding": 0, "text-padding": 0, "symbol-sort-key": inches as unknown as Expr },
        paint: { "text-color": "#111" },
      })),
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

function pin(label: string, cls: string) {
  const el = document.createElement("div");
  el.className = `map-pin ${cls}`;
  el.textContent = label;
  return el;
}

const features = (line: RouteAnswer | null, old: boolean) => {
  const part = (pts: Pt[], bad: boolean) => ({ type: "Feature" as const, properties: { old, bad }, geometry: { type: "LineString" as const, coordinates: pts.map(xy) } });
  return {
    type: "FeatureCollection" as const,
    features: line ? [part(line.line, false), ...line.bad.filter(([a, b]) => b > a).map(([a, b]) => part(line.line.slice(a, b + 1), true))] : [],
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
  onPlan: (next: Plan) => void;
  onTrouble: (message: string) => void;
};

export default function MapView({ plan, drawn, old, height, team, onPlan, onTrouble }: MapViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<GlMap | null>(null);
  const live = useRef({ plan, drawn, old, onPlan, onTrouble });
  live.current = { plan, drawn, old, onPlan, onTrouble };
  const framed = useRef("");

  const paint = () => {
    const m = map.current;
    const src = m?.getSource("route") as GeoJSONSource | undefined;
    if (!m || !src) return;
    const { drawn: d, old: o, plan: p } = live.current;
    src.setData(features(d, o));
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
      if (id === "low" || id === "near") m.addImage(id, sign(id === "low" ? RED : "#e2a21a"), { pixelRatio: 2 });
    });
    m.on("load", paint);
    m.on("error", (e) => {
      const status = (e.error as { status?: number }).status;
      if (status === 429) live.current.onTrouble("Map allowance used up. The map may have gaps.");
      else if (status === 401) live.current.onTrouble("Wrong team code.");
      else if (status || !navigator.onLine) live.current.onTrouble("The map did not load. Bridges may be missing.");
    });

    // Pull the line on to another road.
    const grab = (e: MapMouseEvent | MapTouchEvent) => {
      const { drawn: d, old: o, plan: p } = live.current;
      if (!d || o || ("points" in e && e.points.length > 1) || (e.originalEvent.target as HTMLElement).closest(".map-pin")) return;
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

  useEffect(paint, [drawn, old, plan]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const set = () => {
      for (const l of style(height).layers) if ((l.id === "low" || l.id === "near") && "filter" in l) m.setFilter(l.id, l.filter);
    };
    if (m.isStyleLoaded()) set();
    else m.once("load", set);
  }, [height]);

  // The two ends and the pulled points can be moved too. A tap on a pulled point takes it away.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const add = (at: LngLatLike, label: string, cls: string, put: (p: { lat: number; lng: number }) => Plan, tap?: () => Plan) => {
      const el = pin(label, cls);
      const mark = new Marker({ element: el, draggable: true }).setLngLat(at).addTo(m);
      let moved = false;
      mark.on("dragstart", () => (moved = true));
      mark.on("dragend", () => {
        live.current.onPlan(put(mark.getLngLat()));
        setTimeout(() => (moved = false));
      });
      if (tap) el.addEventListener("click", () => !moved && live.current.onPlan(tap()));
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
  }, [plan]);

  return <div ref={box} className="map-box" />;
}
