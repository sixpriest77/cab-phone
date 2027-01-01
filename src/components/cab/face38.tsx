/** The app's picture of the panel: one SVG in panel pixels (792 x 272), Anton for numbers and big text, Fira Sans
 *  Bold for labels. The height page is the panel's own (sizes are cap heights in px). On the phone it takes turns
 *  with the road, the weather and the next break; height and trailer number then stand in the left corner. */
import type { RoadRow } from "@/lib/cab/watch";
import { type Next, clock } from "@/lib/cab/shift-log";
import { ANTON_CAP, ANTON_W, FIRA_CAP, FIRA_W } from "@/lib/cab/panel-metrics";
import { HOT_MPH, type Wx, wxHours } from "@/lib/cab/weather";
import { tr } from "@/i18n/lang";
import { PAPER, WxGlyph } from "./wx-icons";

const W = 792;
/** The panel's own height, and the one the phone uses lying flat: more room, larger type. */
const LOW = 272;
const TALL = 314;
const ANTON = "Anton, 'Panel Narrow', sans-serif";
const FIRA = "'Fira Sans', 'Panel Sans', sans-serif";

export type Shown = { imperial: string; trailer: string; /** The height came from the trailer list: a tick. */ fromList: boolean; /** False until a height was sent or the panel told its own. */ heightSet: boolean };
export type Kind = "height" | "roads" | "weather" | "time";
export type Turn =
  | { kind: "height" }
  | { kind: Kind; title: string; sub: string }
  | { kind: "roads"; rows: RoadRow[]; updated: string }
  | { kind: "weather"; wx: Wx; busy: boolean; old: boolean }
  | { kind: "time"; next: Next; facts: [string, string][] };

type Font = "anton" | "fira";

/** Width in px of a text at a given cap height. */
export function textWidth(font: Font, s: string, cap: number) {
  const table = font === "anton" ? ANTON_W : FIRA_W;
  const em = cap / (font === "anton" ? ANTON_CAP : FIRA_CAP);
  let sum = 0;
  // An accent does not make a letter wider.
  for (const ch of s) sum += table[ch] ?? table[ch.normalize("NFD")[0]] ?? 0.5;
  return sum * em;
}

/** One line of text, translated before it is measured; `raw` leaves it alone. With maxW it is squeezed (narrowed) to fit, never wrapped. */
function T({
  s: text,
  raw,
  x,
  y,
  cap,
  font = "anton",
  anchor = "start",
  maxW,
  narrow,
  fill = "#000",
}: {
  s: string;
  raw?: boolean;
  x: number;
  y: number;
  cap: number;
  font?: Font;
  anchor?: "start" | "middle" | "end";
  maxW?: number;
  /** Always drawn this much narrower (the panel's road-row font is narrower than plain Anton). */
  narrow?: number;
  fill?: string;
}) {
  const s = raw ? text : tr(text);
  const size = cap / (font === "anton" ? ANTON_CAP : FIRA_CAP);
  const w = textWidth(font, s, cap) * (narrow ?? 1);
  const squeeze = (maxW != null && w > maxW) || narrow != null;
  return (
    <text
      {...{ translate: "no" }}
      x={x}
      y={y}
      fontSize={size}
      fontFamily={font === "anton" ? ANTON : FIRA}
      fontWeight={font === "anton" ? 400 : 700}
      textAnchor={anchor}
      fill={fill}
      {...(squeeze ? { textLength: maxW != null ? Math.min(w, maxW) : w, lengthAdjust: "spacingAndGlyphs" } : {})}
    >
      {s}
    </text>
  );
}

/** Cut a text to fit, ending in "..". */
function ellipsize(font: Font, s: string, cap: number, maxW: number) {
  if (textWidth(font, s, cap) <= maxW) return s;
  let t = s;
  while (t.length > 1 && textWidth(font, `${t}..`, cap) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}..`;
}

/** Words on at most `lines` lines; what is left over is cut with "..". */
function wrap(font: Font, s: string, cap: number, maxW: number, lines: number): string[] {
  const out: string[] = [];
  const words = s.split(/\s+/);
  while (words.length && out.length < lines) {
    let line = words.shift()!;
    while (words.length && textWidth(font, `${line} ${words[0]}`, cap) <= maxW) line += ` ${words.shift()}`;
    out.push(line);
  }
  if (words.length) out.push(`${out.pop()} ${words.join(" ")}`);
  return out.map((line) => ellipsize(font, line, cap, maxW));
}

function heightText(p: Shown) {
  return p.heightSet ? p.imperial : "--";
}

/** Left of the turns: the height, the trailer number under it. The phone's own picture, so smaller than on the panel. */
const SIDE = 196;
function Corner({ p, H, upd }: { p: Shown; H: number; /** When it was read. */ upd?: string }) {
  return (
    <>
      <T s={heightText(p)} x={SIDE / 2} y={H * 0.456} cap={96} anchor="middle" maxW={SIDE - 18} />
      {p.heightSet ? <Trailer id={p.trailer} x={SIDE / 2} y={H * 0.64} cap={46} maxW={SIDE - 30} /> : null}
      {upd ? <T s={upd} x={SIDE / 2} y={H - 24} cap={18} font="fira" anchor="middle" maxW={SIDE - 20} /> : null}
      <rect x={SIDE} y={0} width={2} height={H} fill="#000" />
    </>
  );
}
const X0 = SIDE + 18;
const X1 = W - 14;

const TRAILER_CAP = 110; // 19.3 mm
const TRAILER_W = 214;

/** Digits and dashes, e.g. 62-7749: the dash is a bar the panel draws itself (its big font has none). */
function TrailerNumber({ id, x: mid, y, cap: most, maxW }: Place) {
  const DASH = 100 / 226; // of the cap height
  const parts = id.split(/(-)/).filter(Boolean);
  const width = (part: string, cap: number) => (part === "-" ? DASH * cap : textWidth("anton", part, cap));
  const natural1 = parts.reduce((sum, part) => sum + width(part, 1), 0);
  // Largest cap that fits with at most 20 % narrowing.
  const cap = Math.min(most, Math.floor(maxW / (natural1 * 0.8)));
  const k = Math.min(1, maxW / (natural1 * cap));
  const thick = cap * 0.16;
  let x = mid - (natural1 * cap * k) / 2;
  return parts.map((part, i) => {
    const at = x;
    const w = width(part, cap) * k;
    x += w;
    return part === "-" ? (
      <rect key={i} x={at + w * 0.18} y={y - thick / 2} width={w * 0.64} height={thick} fill="#000" />
    ) : (
      <T key={i} raw s={part} x={at} y={y + cap / 2} cap={cap} narrow={k} />
    );
  });
}

/** SOLO, or a number with letters: the panel stretches its 57 px letters upwards, the width stays. */
function TrailerText({ id: s, x, y, cap: most, maxW }: Place) {
  const cap = Math.min(most, Math.floor(maxW / (textWidth("anton", s, 1) * 0.8)));
  const w = Math.min(maxW, textWidth("anton", s, Math.min(cap, 57)));
  return <T s={s} x={x} y={y + cap / 2} cap={cap} anchor="middle" narrow={w / textWidth("anton", s, cap)} />;
}

/** x and y: the middle. No number: SOLO. */
type Place = { id: string; x: number; y: number; cap: number; maxW: number };
function Trailer({ id, ...at }: Place) {
  const s = id || "SOLO";
  return /^[\d-]*\d[\d-]*$/.test(s) ? <TrailerNumber id={s} {...at} /> : <TrailerText id={s} {...at} />;
}

function MainPage({ p, H }: { p: Shown; H: number }) {
  return (
    <>
      <g transform={`translate(0 ${(H - LOW) / 2})`}>
      <T s={heightText(p)} x={281} y={19 + 234} cap={234} anchor="middle" maxW={538} />
      <T s="TRAILER" x={660} y={39.5} cap={29} anchor="middle" />
      {p.fromList ? <polyline points="717,27 727,36 746,13" fill="none" stroke="#000" strokeWidth={4} /> : null}
      <Trailer id={p.heightSet ? p.trailer : "-"} x={675} y={157} cap={TRAILER_CAP} maxW={TRAILER_W} />
      </g>
      <rect x={559} y={0} width={2} height={H} fill="#000" />
    </>
  );
}

/** What is on the way: road, what and when in the big line, the place under it. With only one there is room for the notice itself. */
function RoadPage({ p, H, rows, updated }: { p: Shown; H: number; rows: RoadRow[]; updated: string }) {
  const shown = rows.length > 3 ? rows.slice(0, 3) : rows;
  const more = rows.length > 3;
  const one = shown.length === 1;
  // Cap heights: the big line, the place under it, and the gaps, so that the tails of the letters stay off the line.
  const k = H / LOW;
  const [rowH, top, big, small, pad, gap] = (one ? [200, 30, 46, 30, 12, 15] : shown.length === 2 ? [132, 6, 44, 31, 15, 16] : more ? [79, 3, 30, 22, 9, 9] : [89, 3, 34, 24, 10, 11]).map((n) => n * k);
  const note = 21 * k;
  const N = 0.88;
  return (
    <>
      <Corner p={p} H={H} upd={`CHECKED ${updated}`} />
      {rows.length === 0 ? (
        <>
          <T s="NO KNOWN CLOSURE" x={X0} y={H * 0.51} cap={52} maxW={X1 - X0} />
          <T s="Not an all-clear" x={X0} y={H * 0.69} cap={28} font="fira" />
        </>
      ) : null}
      {shown.map((r, i) => {
        const y = top + i * rowH;
        const when = tr(r.when);
        const whenW = when ? textWidth("anton", when, big) * N : 0;
        const head = [tr(r.road), tr(r.what)].filter(Boolean).join("  ");
        const headW = X1 - X0 - (whenW ? whenW + 18 : 0);
        return (
          <g key={i}>
            {i > 0 ? <rect x={X0} y={y - 1} width={X1 - X0} height={2} fill="#000" /> : null}
            {r.hot ? <rect x={X0 - 8} y={y + pad - 6} width={Math.min(headW, textWidth("anton", head, big) * N) + 16} height={big + 12} rx={6} fill="#000" /> : null}
            <T raw s={head} x={X0} y={y + pad + big} cap={big} narrow={N} maxW={headW} fill={r.hot ? PAPER : "#000"} />
            {when ? <T raw s={when} x={X1} y={y + pad + big} cap={big} narrow={N} anchor="end" /> : null}
            <T raw s={ellipsize("fira", tr(r.where), small, (X1 - X0) / 0.9)} x={X0} y={y + pad + big + gap + small} cap={small} font="fira" maxW={X1 - X0} />
            {one && r.note
              ? wrap("fira", r.note, note, X1 - X0, 3).map((line, n) => <T key={n} raw s={line} x={X0} y={y + pad + big + gap + small + (36 + n * 31) * k} cap={note} font="fira" maxW={X1 - X0} />)
              : null}
          </g>
        );
      })}
      {rows.length > 3 ? <T s={`+${rows.length - 3} MORE UNDER ROADS`} x={X0} y={H - 8} cap={17} font="fira" /> : null}
    </>
  );
}

/** Now and three later hours side by side: sky, temperature, chance of rain, gusts. */
function WeatherPage({ p, H, wx, busy, old }: { p: Shown; H: number; wx: Wx; busy: boolean; old: boolean }) {
  const hours = wxHours(wx);
  const k = H / LOW;
  const w = (W - SIDE - 2) / 4;
  return (
    <>
      <Corner p={p} H={H} upd={busy ? "UPDATING" : `${old ? "OLD, FROM" : "UPDATED"} ${wx.upd}`} />
      <rect x={SIDE} y={0} width={W - SIDE} height={42 * k} fill="#000" />
      {hours.map((h, i) => {
        const x = SIDE + 2 + i * w;
        const mid = x + w / 2;
        const temp = h.temp === null ? "-" : `${h.temp}`;
        const tw = textWidth("anton", temp, 50 * k);
        const hot = h.gust !== null && h.gust >= HOT_MPH;
        const gust = h.gust === null ? "-" : `${h.gust}`;
        const gw = textWidth("anton", gust, 42 * k);
        const left = mid - (gw + 8 + textWidth("fira", "MPH", 18)) / 2;
        return (
          <g key={i}>
            {i > 0 ? <rect x={x - 1} y={42 * k} width={2} height={H - 42 * k} fill="#000" /> : null}
            <T s={h.time} x={mid} y={34 * k} cap={26 * k} font="fira" anchor="middle" fill={PAPER} />
            <WxGlyph icon={h.icon} box={{ x: x + 8, y: 60 * k, size: 70 }} />
            <T s={temp} x={x + 84} y={118 * k} cap={50 * k} maxW={w - 100} />
            {h.temp === null ? null : <circle cx={x + 84 + Math.min(tw, w - 100) + 8} cy={74 * k} r={5} fill="none" stroke="#000" strokeWidth={3.5} />}
            <T s={h.chance === null ? "" : `${h.chance}% rain`} x={mid} y={174 * k} cap={24 * k} font="fira" anchor="middle" maxW={w - 14} />
            {hot ? <rect x={left - 7} y={196 * k} width={gw + 14} height={56 * k} rx={7} fill="#000" /> : null}
            <T s={gust} x={left} y={245 * k} cap={42 * k} fill={hot ? PAPER : "#000"} />
            <T s="MPH" x={left + gw + 10} y={245 * k} cap={18} font="fira" />
          </g>
        );
      })}
    </>
  );
}

/** The next break, and how the shift stands. */
function TimePage({ p, H, next, facts }: { p: Shown; H: number; next: Next; facts: [string, string][] }) {
  const k = H / LOW;
  const label = tr(next.label).toUpperCase();
  const hot = next.tone === "hot";
  const split = 532;
  const mid = (SIDE + split) / 2;
  const cap = Math.min(40, Math.floor((split - SIDE - 24) / (textWidth("anton", label, 1) * 0.85)));
  return (
    <>
      <Corner p={p} H={H} />
      {hot ? <rect x={SIDE} y={0} width={split - SIDE} height={84 * k} fill="#000" /> : null}
      <T raw s={label} x={mid} y={44 * k + cap / 2} cap={cap} anchor="middle" maxW={split - SIDE - 24} fill={hot ? PAPER : "#000"} />
      <T s={clock(next.at)} x={mid} y={216 * k} cap={108 * k} anchor="middle" />
      <rect x={split} y={0} width={2} height={H} fill="#000" />
      {facts.map(([name, value], i) => (
        <g key={name}>
          {i > 0 ? <rect x={split + 14} y={(i * H) / 4} width={W - split - 28} height={1.5} fill="#000" /> : null}
          <T s={name} x={split + 14} y={(i * H) / 4 + 46 * k} cap={22 * k} font="fira" maxW={112} />
          <T s={value} x={X1} y={(i * H) / 4 + 52 * k} cap={35 * k} anchor="end" />
        </g>
      ))}
    </>
  );
}

/** Nothing to tell yet: what it is, and what a tap does. */
function NotePage({ p, H, title, sub }: { p: Shown; H: number; title: string; sub: string }) {
  return (
    <>
      <Corner p={p} H={H} />
      <T s={title} x={X0} y={H * 0.51} cap={52} maxW={X1 - X0} />
      <T s={sub} x={X0} y={H * 0.69} cap={28} font="fira" maxW={X1 - X0} />
    </>
  );
}

export function Face38({ p, turn, tall = false, label = "Change trailer and height", onTap }: { p: Shown; turn: Turn; tall?: boolean; /** What a tap does. */ label?: string; onTap: () => void }) {
  const H = tall ? TALL : LOW;
  return (
    <svg className="face38" style={{ borderRadius: `1.8% / ${(1400 / H).toFixed(1)}%` }} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Panel">
      <clipPath id={`face${H}`}>
        <rect width={W} height={H} rx={14} />
      </clipPath>
      <g clipPath={`url(#face${H})`}>
      <rect width={W} height={H} fill={PAPER} />
      {"title" in turn ? (
        <NotePage p={p} H={H} title={turn.title} sub={turn.sub} />
      ) : turn.kind === "height" ? (
        <MainPage p={p} H={H} />
      ) : turn.kind === "roads" ? (
        <RoadPage p={p} H={H} rows={turn.rows} updated={turn.updated} />
      ) : turn.kind === "weather" ? (
        <WeatherPage p={p} H={H} wx={turn.wx} busy={turn.busy} old={turn.old} />
      ) : (
        <TimePage p={p} H={H} next={turn.next} facts={turn.facts} />
      )}
      </g>
      <rect className="hit" width={W} height={H} onClick={onTap} aria-label={label} role="button" />
    </svg>
  );
}
