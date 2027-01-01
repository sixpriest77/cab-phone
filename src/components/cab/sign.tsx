import type { PanelPayload } from "@/lib/cab/model";
import type { Wx } from "@/lib/cab/weather";
import { Face38 } from "./face38";

/** Feet 13 to 16, inches 0 to 11. */
export function clampHeight(feet: number, inches: number) {
  const f = Number.isFinite(feet) ? Math.round(feet) : 13;
  const i = Number.isFinite(inches) ? Math.round(inches) : 0;
  const total = Math.min(16 * 12 + 11, Math.max(13 * 12, f * 12 + i));
  return { feet: Math.floor(total / 12), inches: total % 12 };
}

const FEET = [13, 14, 15, 16];
const INCHES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

/** Tap chips instead of scroll wheels: nothing changes by an accidental swipe.
 *  When locked (a trailer from the list) the chips only show the height. */
export function HeightChips({
  feet,
  inches,
  locked,
  onFeet,
  onInches,
}: {
  /** null: not chosen yet. */
  feet: number | null;
  inches: number | null;
  locked: boolean;
  onFeet: (n: number) => void;
  onInches: (n: number) => void;
}) {
  return (
    <div className="height-chips" aria-label="Height">
      <div className="field">
        <label>Feet</label>
        <div className="chips">
          {FEET.map((n) => (
            <button
              key={n}
              type="button"
              className={n === feet ? "chip on" : "chip"}
              aria-pressed={n === feet}
              disabled={locked && n !== feet}
              onClick={() => !locked && onFeet(n)}
            >
              {`${n}'`}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Inches</label>
        <div className="chips">
          {INCHES.map((n) => (
            <button
              key={n}
              type="button"
              className={n === inches ? "chip on" : "chip"}
              aria-pressed={n === inches}
              disabled={locked && n !== inches}
              onClick={() => !locked && onInches(n)}
            >
              {`${n}"`}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function PanelDeck({
  payload,
  onPage,
  weather,
  tools,
}: {
  payload: PanelPayload;
  onPage: (page: 0 | 1 | 2) => void;
  /** Weather page preview: same numbers as the panel (firmware 3.5.2). */
  weather?: { wx: Wx | null; place: string; hasLoc: boolean };
  /** The two small keys between Page buttons: refresh and settings. */
  tools?: { onRefresh: () => void; onSettings: () => void; onQuick?: () => void; busy: boolean; settingsOn: boolean };
}) {
  // Same order as the panel: height, road issues, weather, height.
  const flip = () => onPage(payload.page === 0 ? 1 : payload.page === 1 ? 2 : 0);
  return (
    <div className="chassis">
      <div className="face">
        <Face38 p={payload} weather={weather} onQuick={tools?.onQuick} />
      </div>
      <div className="keys">
        <button type="button" className="key" aria-label="Top button, change page" onClick={flip}>
          Page
        </button>
        {/* Where the old height rocker was: refresh and settings (the height only changes with Send). */}
        <div className="rocker">
          <button type="button" aria-label="Refresh" disabled={!tools || tools.busy} onClick={tools?.onRefresh}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-2.34-5.66" />
              <path d="M20 4v5h-5" />
            </svg>
          </button>
          <button type="button" aria-label="Settings" className={tools?.settingsOn ? "on" : ""} disabled={!tools} onClick={tools?.onSettings}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="12" r="3.1" />
              <path d="M10 2.5h4l.6 2.9 2 1.2 2.8-1 2 3.5-2.2 1.9v2l2.2 1.9-2 3.5-2.8-1-2 1.2-.6 2.9h-4l-.6-2.9-2-1.2-2.8 1-2-3.5 2.2-1.9v-2L2.6 9.1l2-3.5 2.8 1 2-1.2z" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <button type="button" className="key" aria-label="Bottom button, change page" onClick={flip}>
          Page
        </button>
      </div>
    </div>
  );
}
