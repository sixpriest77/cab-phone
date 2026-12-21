import type { PanelPayload } from "@/lib/cab/model";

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
  feet: number;
  inches: number;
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
}: {
  payload: PanelPayload;
  onPage: (page: 0 | 1 | 2) => void;
}) {
  // Same order as the panel: height, road issues, weather, height.
  const flip = () => onPage(payload.page === 0 ? 1 : payload.page === 1 ? 2 : 0);
  const shown = payload.lines.slice(0, 6);
  return (
    <div className="chassis">
      <div className={payload.page === 0 ? "face height" : payload.page === 2 ? "face roads weather" : "face roads"} aria-label="Panel">
        {payload.page === 0 ? (
          <>
            <div className="face-num">{payload.heightSet ? payload.imperial : "--"}</div>
            <div className="face-side">
              <div>
                <span>TRAILER{payload.fromList ? " \u2713" : ""}</span>
                <b>{payload.trailer || "-"}</b>
              </div>
              <div>
                <span>BREAK</span>
                <b className={payload.breakBy === "DUE" ? "hot" : ""}>{payload.breakBy}</b>
              </div>
              <div>
                <span>{payload.windowHours}h END</span>
                <b className={payload.shiftEnd === "OVER" ? "hot" : ""}>{payload.shiftEnd}</b>
              </div>
            </div>
          </>
        ) : payload.page === 2 ? (
          <div className="road-col">
            <div className="road-head">
              <span>WEATHER</span>
            </div>
            <div className="road-empty">
              <b>ON PANEL</b>
              <em>FORECAST IS SHOWN ON THE PANEL</em>
            </div>
          </div>
        ) : (
          <div className="road-col" data-n={shown.length}>
            <div className="road-head">
              <span>ROAD ISSUES</span>
              <i>UPD {payload.updated}</i>
            </div>
            {shown.length === 0 ? (
              <div className="road-empty">
                <b>NONE</b>
                <em>NOT AN ALL-CLEAR</em>
              </div>
            ) : (
              <div className="road-list">
                {shown.map((line, index) => (
                  <div key={`${index}-${line.road}-${line.text}-${line.where}`} className="road-hit">
                    <b>
                      {line.road} {line.text}
                    </b>
                    {line.where ? <em>{line.where}</em> : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="keys">
        <button type="button" className="key" aria-label="Top button, change page" onClick={flip}>
          Page
        </button>
        {/* The centre rocker no longer changes the height (panel 3.2.0). The height comes only from Send. */}
        <div className="rocker" aria-hidden="true">
          <button type="button" tabIndex={-1} disabled>
            <span className="chev up" />
          </button>
          <button type="button" tabIndex={-1} disabled>
            <span className="chev down" />
          </button>
        </div>
        <button type="button" className="key" aria-label="Bottom button, change page" onClick={flip}>
          Page
        </button>
      </div>
    </div>
  );
}


