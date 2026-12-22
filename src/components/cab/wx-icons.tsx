import type { WxIcon } from "@/lib/cab/weather";

/** Simple black icons like the panel's. 24x24 viewBox. */
const CLOUD = "M6.5 19a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.6 9.1 4.5 4.5 0 0 1 17.5 19z";

export function WxGlyph({ icon, className, box }: { icon: WxIcon; className?: string; box?: Box }) {
  return (
    <svg viewBox="0 0 24 24" className={className} {...boxAttrs(box)} aria-hidden="true">
      {icon === "sun" ? (
        <g fill="#000" stroke="#000" strokeWidth="2" strokeLinecap="round">
          <circle cx="12" cy="12" r="4.5" />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
            <line key={a} x1="12" y1="2.5" x2="12" y2="5" transform={`rotate(${a} 12 12)`} />
          ))}
        </g>
      ) : icon === "moon" ? (
        <path d="M15 3a9 9 0 1 0 6 15A7.5 7.5 0 0 1 15 3z" fill="#000" />
      ) : icon === "part" ? (
        <g>
          <g stroke="#000" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="8.5" cy="8.5" r="3.4" fill="#000" />
            {[0, 60, 120, 180, 240, 300].map((a) => (
              <line key={a} x1="8.5" y1="1.8" x2="8.5" y2="3.4" transform={`rotate(${a} 8.5 8.5)`} />
            ))}
          </g>
          <path d="M9.5 21a3.6 3.6 0 0 1-.5-7.16A4.8 4.8 0 0 1 18.3 13a3.6 3.6 0 0 1-.1 8z" fill="#000" stroke="#fff" strokeWidth="1" />
        </g>
      ) : icon === "fog" ? (
        <g stroke="#000" strokeWidth="2.2" strokeLinecap="round">
          <line x1="3" y1="8" x2="21" y2="8" />
          <line x1="5" y1="12.5" x2="19" y2="12.5" />
          <line x1="3" y1="17" x2="21" y2="17" />
        </g>
      ) : (
        <g>
          <path d={icon === "cloud" ? CLOUD : "M6.5 14a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.6 4.1 4.5 4.5 0 0 1 17.5 14z"} fill="#000" />
          {icon === "rain" ? (
            <g stroke="#000" strokeWidth="1.8" strokeLinecap="round">
              <line x1="8" y1="16.5" x2="7" y2="21" />
              <line x1="12" y1="16.5" x2="11" y2="21" />
              <line x1="16" y1="16.5" x2="15" y2="21" />
            </g>
          ) : icon === "snow" ? (
            <g fill="#000">
              <circle cx="7.5" cy="18" r="1.4" />
              <circle cx="12" cy="20.5" r="1.4" />
              <circle cx="16.5" cy="18" r="1.4" />
            </g>
          ) : icon === "storm" ? (
            <path d="M12.5 14.5 9 19.5h3l-1.5 4 5-6h-3l1.5-3z" fill="#000" />
          ) : null}
        </g>
      )}
    </svg>
  );
}

/** Wind: three lines with curls. */
export function WindGlyph({ className, box }: { className?: string; box?: Box }) {
  return (
    <svg viewBox="0 0 24 24" className={className} {...boxAttrs(box)} aria-hidden="true" fill="none" stroke="#000" strokeWidth="1.8" strokeLinecap="round">
      <path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5" />
      <path d="M3 12h16" />
      <path d="M3 16h9a2.5 2.5 0 1 1-2.5 2.5" />
    </svg>
  );
}

/** Rain drop. */
export function DropGlyph({ className, box }: { className?: string; box?: Box }) {
  return (
    <svg viewBox="0 0 24 24" className={className} {...boxAttrs(box)} aria-hidden="true">
      <path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z" fill="#000" />
    </svg>
  );
}

/** Where a glyph sits when it is drawn inside another SVG (panel pixels). */
export type Box = { x: number; y: number; size: number };
function boxAttrs(box?: Box) {
  return box ? { x: box.x, y: box.y, width: box.size, height: box.size } : {};
}
