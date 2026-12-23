import type { ReactNode } from "react";
import type { WxIcon } from "@/lib/cab/weather";

/** The panel picture's background: everything "white" on the panel is this in the app (less glare at night). */
export const PAPER = "#c9b27a";

/** The panel's weather icons (cab_wx.h), drawn in the same 100 x 100 units. */
function Cloud({ dx = 0, dy = 0, k = 1, grow = 0, fill = "#000" }: { dx?: number; dy?: number; k?: number; grow?: number; fill?: string }) {
  return (
    <g fill={fill}>
      {[
        [24, 42, 17],
        [48, 29, 24],
        [74, 40, 19],
      ].map(([x, y, r]) => (
        <circle key={x} cx={dx + x * k} cy={dy + y * k} r={r * k + grow} />
      ))}
      <rect x={dx + 7 * k - grow} y={dy + 34 * k - grow} width={86 * k + 2 * grow} height={25 * k + 2 * grow} rx={12.5 * k + grow} />
    </g>
  );
}

function Sun({ cx, cy, r, from, to, w }: { cx: number; cy: number; r: number; from: number; to: number; w: number }) {
  return (
    <g stroke="#000" strokeWidth={w} strokeLinecap="round">
      <circle cx={cx} cy={cy} r={r} stroke="none" fill="#000" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
        <line key={a} x1={cx + from} y1={cy} x2={cx + to} y2={cy} transform={`rotate(${a} ${cx} ${cy})`} />
      ))}
    </g>
  );
}

function Moon({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="#000" />
      <circle cx={cx + r * 0.48} cy={cy - r * 0.3} r={r * 0.84} fill={PAPER} />
    </>
  );
}

const BehindCloud = ({ children }: { children: ReactNode }) => (
  <>
    {children}
    <Cloud dy={36} k={0.9} grow={5} fill={PAPER} />
    <Cloud dy={36} k={0.9} />
  </>
);

const BOLT = "55,48 33,78 48,78 41,99 68,68 52,68 63,48";

function art(icon: WxIcon): ReactNode {
  switch (icon) {
    case "sun":
      return <Sun cx={50} cy={50} r={23} from={33} to={45} w={8} />;
    case "moon":
      return <Moon cx={47} cy={50} r={37} />;
    case "part":
      return (
        <BehindCloud>
          <Sun cx={64} cy={32} r={17} from={24} to={32} w={6.5} />
        </BehindCloud>
      );
    case "partn":
      return (
        <BehindCloud>
          <Moon cx={68} cy={30} r={25} />
        </BehindCloud>
      );
    case "cloud":
      return <Cloud dy={17} />;
    case "rain":
      return (
        <>
          <Cloud />
          {[
            [24, 87],
            [49, 91],
            [74, 87],
          ].map(([x, y]) => (
            <g key={x} fill="#000">
              <circle cx={x} cy={y} r={7.5} />
              <polygon points={`${x - 7},${y - 2.85} ${x + 7},${y - 2.85} ${x + 2.6},${y - 18.75}`} />
            </g>
          ))}
        </>
      );
    case "snow":
      return (
        <>
          <Cloud />
          {[
            [21, 80],
            [50, 85],
            [79, 80],
          ].map(([x, y]) =>
            [30, 90, 150].map((a) => (
              <line key={`${x}-${a}`} x1={x - 11.5} y1={y} x2={x + 11.5} y2={y} transform={`rotate(${a} ${x} ${y})`} stroke="#000" strokeWidth={4.6} strokeLinecap="round" />
            )),
          )}
        </>
      );
    case "storm":
      return (
        <>
          <Cloud />
          <polygon points={BOLT} fill="#000" stroke={PAPER} strokeWidth={9} strokeLinejoin="round" />
          <polygon points={BOLT} fill="#000" />
        </>
      );
    case "fog":
      return (
        <>
          <Cloud dy={-3} />
          <g stroke="#000" strokeWidth={7.5} strokeLinecap="round">
            <line x1={8} y1={70} x2={80} y2={70} />
            <line x1={20} y1={83} x2={92} y2={83} />
            <line x1={8} y1={95} x2={72} y2={95} />
          </g>
        </>
      );
  }
}

export function WxGlyph({ icon, box }: { icon: WxIcon; box: Box }) {
  return (
    <svg viewBox="0 0 100 100" x={box.x} y={box.y} width={box.size} height={box.size} aria-hidden="true">
      {art(icon)}
    </svg>
  );
}

/** Wind: three lines with curls. */
export function WindGlyph({ box }: { box: Box }) {
  return (
    <svg viewBox="0 0 100 100" x={box.x} y={box.y} width={box.size} height={box.size} aria-hidden="true" fill="none" stroke="#000" strokeWidth={8.5}>
      <g strokeLinecap="round">
        <path d="M4 40H58A13 13 0 1 0 45.8 22.6" />
        <path d="M4 57H80A14 14 0 1 0 66.8 38.2" />
        <path d="M4 74H55A12 12 0 1 1 43.7 90.1" />
      </g>
    </svg>
  );
}

/** Where a glyph sits inside the panel picture (panel pixels). */
export type Box = { x: number; y: number; size: number };
