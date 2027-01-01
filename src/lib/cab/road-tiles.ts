import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { inLondon } from "./closures.ts";
import { type Limit, type Pt, feetText } from "./truck-map.ts";

/** The roads in TomTom's map tiles, with their truck limits. */

export const Z = 14;

export type Road = {
  line: Pt[];
  name: string;
  /** "A414", when it has a number. */
  ref?: string;
  /** Only in the direction of `line`. */
  oneWay: boolean;
  main: boolean;
  limit: Limit | null;
};

export function tileOf([lat, lon]: Pt): string {
  const n = 2 ** Z;
  return `${Z}/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)}`;
}

export function limitFrom(p: Record<string, unknown>, line: Pt[]): Limit | null {
  if (p.max_height !== undefined) {
    // Unit 9 is inches, the only one seen in the UK. Anything else small is metres, rounded down.
    const n = Number(p.max_height);
    const low = String(p.max_height_unit) !== "9" && n < 10 ? Math.floor((n * 100) / 2.54) : Math.floor(n);
    if (Number.isFinite(low)) return { text: `${feetText(low)} bridge`, low, line };
  }
  if (p.no_entry_icon) return { text: "no trucks sign", line };
  const when = p.max_weight_period;
  // London Lorry Control: over 18 t at night.
  if (p.max_weight) return { text: `${p.max_weight} t${when ? `, ${when}` : ""}`, night: String(p.max_weight) === "18" && !!when && line.every(inLondon), line };
  if (p.max_width || p.max_length) return { text: p.max_width ? "width limit" : "length limit", line };
  return null;
}

/** `all`: also the roads without a limit. Drawing the shapes is the slow part. */
export function roadsIn(tile: ArrayBuffer, name: string, all: boolean): Road[] {
  const layer = new VectorTile(new PbfReader(new Uint8Array(tile))).layers.roads;
  const [z, x, y] = name.split("/").map(Number);
  const out: Road[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i);
    const p = f.properties;
    if (p.category === "path" || (!all && !limitFrom(p, []))) continue;
    const g = f.toGeoJSON(x, y, z).geometry;
    for (const l of g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []) {
      const line = l.map(([lon, lat]): Pt => [lat, lon]);
      out.push({ line, name: String(p.name ?? ""), ...(p.shield_icon_text_0 ? { ref: String(p.shield_icon_text_0) } : {}), oneWay: String(p.direction) === "1", main: ["motorway", "trunk", "primary"].includes(String(p.category)), limit: limitFrom(p, line) });
    }
  }
  return out;
}
