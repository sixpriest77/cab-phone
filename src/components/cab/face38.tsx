/** The app's picture of the panel: one SVG in panel pixels (792 x 272), Anton for numbers and big text, Fira Sans
 *  Bold for labels. The height page is the panel's own (sizes are cap heights in px). On the phone it takes turns
 *  with the road, the weather and the next break; height and trailer number then stand in the left corner. */
import type { PanelLine } from "@/lib/cab/model";
import { type Next, clock } from "@/lib/cab/shift-log";
import { ANTON_CAP, ANTON_W, FIRA_CAP, FIRA_W } from "@/lib/cab/panel-metrics";
import { HOT_MPH, type Wx, type WxWindow, wxWindows } from "@/lib/cab/weather";
import { PAPER, WindGlyph, WxGlyph } from "./wx-icons";

const W = 792;
const H = 272;
const ANTON = "Anton, 'Panel Narrow', sans-serif";
const FIRA = "'Fira Sans', 'Panel Sans', sans-serif";

export type Shown = { imperial: string; trailer: string; /** The height came from the trailer list: a tick. */ fromList: boolean; /** False until a height was sent or the panel told its own. */ heightSet: boolean };
export type Turn = { kind: "height" } | { kind: "roads"; lines: PanelLine[]; updated: string } | { kind: "weather"; wx: Wx } | { kind: "time"; next: Next };

type Font = "anton" | "fira";

/** Width in px of a text at a given cap height. */
export function textWidth(font: Font, s: string, cap: number) {
  const table = font === "anton" ? ANTON_W : FIRA_W;
  const em = cap / (font === "anton" ? ANTON_CAP : FIRA_CAP);
  let sum = 0;
  for (const ch of s) sum += table[ch] ?? 0.5;
  return sum * em;
}

/** One line of text. With maxW it is squeezed (narrowed) to fit, never wrapped. */
function T({
  s,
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
  const size = cap / (font === "anton" ? ANTON_CAP : FIRA_CAP);
  const w = textWidth(font, s, cap) * (narrow ?? 1);
  const squeeze = (maxW != null && w > maxW) || narrow != null;
  return (
    <text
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

function heightText(p: Shown) {
  return p.heightSet ? p.imperial : "--";
}

/** Left box of the turns: the height, the trailer number under it. x 6..296, split line at 300. */
function Corner({ p }: { p: Shown }) {
  return (
    <>
      <T s={heightText(p)} x={151} y={160} cap={142} anchor="middle" maxW={286} />
      {p.heightSet ? (
        <>
          <rect x={16} y={178} width={270} height={2} fill="#000" />
          <Trailer id={p.trailer} x={151} y={226} cap={64} maxW={270} />
        </>
      ) : null}
      <rect x={299} y={0} width={2} height={H} fill="#000" />
    </>
  );
}

function Head({ left, upd }: { left: string; upd: string }) {
  return (
    <>
      <T s={ellipsize("fira", left, 14, 300)} x={314} y={22} cap={14} font="fira" />
      <T s={upd} x={784} y={22} cap={14} font="fira" anchor="end" />
    </>
  );
}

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
      <T key={i} s={part} x={at} y={y + cap / 2} cap={cap} narrow={k} />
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

function MainPage({ p }: { p: Shown }) {
  return (
    <>
      <T s={heightText(p)} x={281} y={19 + 234} cap={234} anchor="middle" maxW={538} />
      <rect x={559} y={0} width={2} height={H} fill="#000" />
      <T s="TRAILER" x={660} y={39.5} cap={29} anchor="middle" />
      {p.fromList ? <polyline points="717,27 727,36 746,13" fill="none" stroke="#000" strokeWidth={4} /> : null}
      <Trailer id={p.heightSet ? p.trailer : "-"} x={675} y={157} cap={TRAILER_CAP} maxW={TRAILER_W} />
    </>
  );
}

/** "J26-J27" from the place text, else the first word after the direction, else the first word. */
export function placeToken(where: string) {
  const slip = where.match(/(?:^|[\s(])(J\d+[A-Z]?-(?:EXIT|ENTRY))\b/i);
  if (slip) return slip[1].toUpperCase();
  const j = where.match(/\bJ(\d+[A-Z]?)(?:\s*-\s*J?(\d+[A-Z]?))?\b/i);
  if (j) return j[2] ? `J${j[1]}-J${j[2]}`.toUpperCase() : `J${j[1]}`.toUpperCase();
  const words = where.split(/\s+/).filter(Boolean);
  const dir = words.findIndex((w) => /^(CW|ACW|NB|SB|EB|WB)$/i.test(w));
  if (dir >= 0 && words[dir + 1]) return words[dir + 1];
  return words[0] ?? "";
}

function RoadPage({ p, lines: all, updated }: { p: Shown; lines: PanelLine[]; updated: string }) {
  const more = all.length > 4 ? all.length - 3 : 0;
  const rows: PanelLine[] = more ? all.slice(0, 3) : all.slice(0, 4);
  const cells = rows.map((l) => ({ road: l.road, kind: l.text.split(/\s+/)[0] ?? "", place: placeToken(l.where) }));
  const GAP = 12;
  const N = 0.84; // matches the panel's road rows (measured on its v3.8.0 screenshot)
  const tw = (s: string, cap: number) => textWidth("anton", s, cap) * N;
  const x0 = 314;
  const x1 = 784;
  const pick = (cap: number) => {
    const roadW = Math.max(0, ...cells.map((c) => tw(c.road, cap)));
    const kindW = Math.max(0, ...cells.map((c) => tw(c.kind, cap)));
    return { cap, roadW, kindW, placeW: x1 - x0 - roadW - kindW - 2 * GAP };
  };
  // Big letters while the place column keeps at least 100 px (it is cut with ".." if longer), else the smaller size.
  const fits = (mm: ReturnType<typeof pick>) => mm.placeW >= 100;
  let m = pick(46);
  if (!fits(m)) m = pick(37);
  const rowTop = (i: number) => 29 + i * 59;
  return (
    <>
      <Corner p={p} />
      <Head left="ROAD" upd={`UPD ${updated}`} />
      {cells.length === 0 ? (
        <>
          <T s="NONE" x={x0} y={150} cap={57} />
          <T s="NOT AN ALL-CLEAR" x={x0} y={190} cap={18} font="fira" />
        </>
      ) : (
        cells.map((c, i) => {
          const base = rowTop(i) + (59 + m.cap) / 2;
          return (
            <g key={i}>
              {i > 0 ? <rect x={x0} y={rowTop(i)} width={x1 - x0} height={1} fill="#000" /> : null}
              <T s={c.road} x={x0} y={base} cap={m.cap} narrow={N} />
              <T s={c.kind} x={x0 + m.roadW + GAP} y={base} cap={m.cap} narrow={N} />
              <T s={ellipsize("anton", c.place, m.cap, Math.max(20, m.placeW) / N)} x={x0 + m.roadW + m.kindW + 2 * GAP} y={base} cap={m.cap} narrow={N} />
            </g>
          );
        })
      )}
      {more ? (
        <>
          <rect x={x0} y={rowTop(3)} width={x1 - x0} height={1} fill="#000" />
          <T s={`+${more} MORE UNDER ROADS`} x={x0} y={rowTop(3) + (59 + 18) / 2} cap={18} font="fira" />
        </>
      ) : null}
    </>
  );
}

const WX_CAP = 98; // 17.2 mm

/** One weather window, 241 px wide from x: black title bar, icon and temperature, wind gust below. */
function WeatherWindow({ x, title, right, w }: { x: number; title: string; right: string; w: WxWindow }) {
  const mid = (a: number, b: number, width: number) => a + (b - a - width) / 2;
  const tempText = w.temp == null ? "-" : String(Math.abs(w.temp));
  // From -10 the signs get narrower, so the number keeps clear of the icon.
  const tight = w.temp != null && w.temp <= -10;
  const minus = w.temp == null || w.temp >= 0 ? 0 : tight ? 14 : 22;
  const minusGap = minus ? (tight ? 3 : 4) : 0;
  const gap = tight ? 2 : 4;
  const R = tight ? 9 : 11;
  const ring = tight ? 4 : 5;
  const left = x + (tight ? 103 : 95);
  const end = x + (tight ? 239 : 241);
  const signs = minus + minusGap + gap + 2 * R;
  const tempW = Math.min(textWidth("anton", tempText, WX_CAP), end - left - signs);
  const tx = mid(left, end, tempW + signs) + minus + minusGap;
  const gustText = w.gust == null ? "-" : String(w.gust);
  const hot = w.gust != null && w.gust >= HOT_MPH;
  const gustW = textWidth("anton", gustText, WX_CAP);
  const gx = mid(x + 4, x + 241, gustW + 12 + 8 + 43);
  const unitX = gx + gustW + 20;
  return (
    <>
      <rect x={x} y={4} width={241} height={28} fill="#000" />
      <T s={title} x={x + 10} y={27} cap={18} font="fira" fill={PAPER} />
      <T s={right} x={x + 233} y={27} cap={18} font="fira" anchor="end" fill={PAPER} />
      <WxGlyph icon={w.icon} box={{ x: x + 7, y: 45, size: 86 }} />
      {minus ? <rect x={tx - minus - minusGap} y={83} width={minus} height={12} fill="#000" /> : null}
      <T s={tempText} x={tx} y={40 + WX_CAP} cap={WX_CAP} maxW={tempW} />
      {w.temp == null ? null : <circle cx={tx + tempW + gap + R} cy={40 + R} r={R - ring / 2} fill="none" stroke="#000" strokeWidth={ring} />}
      <rect x={x + 16} y={148} width={210} height={2} fill="#000" />
      {hot ? <rect x={gx} y={156} width={gustW + 12} height={WX_CAP + 8} rx={9} fill="#000" /> : null}
      <T s={gustText} x={gx + 6} y={160 + WX_CAP} cap={WX_CAP} fill={hot ? PAPER : "#000"} />
      <WindGlyph box={{ x: unitX, y: 193, size: 43 }} />
      <T s="MPH" x={unitX + 21.5} y={160 + WX_CAP} cap={14} font="fira" anchor="middle" />
    </>
  );
}

function WeatherPage({ p, wx }: { p: Shown; wx: Wx }) {
  const { now, next } = wxWindows(wx);
  return (
    <>
      <Corner p={p} />
      <WeatherWindow x={302} title="NOW" right={`UPD ${wx.upd}`} w={now} />
      <rect x={543} y={32} width={2} height={236} fill="#000" />
      {next ? <WeatherWindow x={546} title="IN 1 HOUR" right={next.time} w={next} /> : null}
    </>
  );
}

/** The next break: what and by when. */
function TimePage({ p, next }: { p: Shown; next: Next }) {
  const label = next.label.toUpperCase();
  // At most 15 % narrowing, then smaller letters.
  const cap = Math.min(52, Math.floor(460 / (textWidth("anton", label, 1) * 0.85)));
  return (
    <>
      <Corner p={p} />
      {next.tone === "hot" ? <rect x={301} y={0} width={W - 301} height={104} fill="#000" /> : null}
      <T s={label} x={547} y={52 + cap / 2} cap={cap} anchor="middle" maxW={460} fill={next.tone === "hot" ? PAPER : "#000"} />
      <T s={clock(next.at)} x={547} y={250} cap={128} anchor="middle" />
    </>
  );
}

export function Face38({ p, turn, onQuick }: { p: Shown; turn: Turn; /** A tap anywhere: the trailer window. */ onQuick: () => void }) {
  return (
    <svg className="face38" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Panel">
      <rect width={W} height={H} rx={14} fill={PAPER} />
      {turn.kind === "height" ? (
        <MainPage p={p} />
      ) : turn.kind === "roads" ? (
        <RoadPage p={p} lines={turn.lines} updated={turn.updated} />
      ) : turn.kind === "weather" ? (
        <WeatherPage p={p} wx={turn.wx} />
      ) : (
        <TimePage p={p} next={turn.next} />
      )}
      <rect className="hit" width={W} height={H} onClick={onQuick} aria-label="Change trailer and height" role="button" />
    </svg>
  );
}
