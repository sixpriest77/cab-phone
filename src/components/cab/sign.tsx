import type { PanelPayload } from "@/lib/cab/model";
import type { Wx } from "@/lib/cab/weather";
import { DropGlyph, WindGlyph, WxGlyph } from "@/components/cab/wx-icons";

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
  weather,
  tools,
}: {
  payload: PanelPayload;
  onPage: (page: 0 | 1 | 2) => void;
  /** Weather page preview: same numbers as the panel (firmware 3.5.2). */
  weather?: { wx: Wx | null; place: string; hasLoc: boolean };
  /** The two small keys between Page buttons: refresh and settings. */
  tools?: { onRefresh: () => void; onSettings: () => void; onShift?: () => void; busy: boolean; settingsOn: boolean };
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
              <div className="tap" role="button" tabIndex={0} aria-label="Shift times" onClick={tools?.onShift}>
                <span>BREAK</span>
                <b className={payload.breakBy === "DUE" ? "hot" : ""}>{payload.breakBy}</b>
              </div>
              <div className="tap" role="button" tabIndex={0} aria-label="Shift times" onClick={tools?.onShift}>
                <span>{payload.windowHours}h END</span>
                <b className={payload.shiftEnd === "OVER" ? "hot" : ""}>{payload.shiftEnd}</b>
              </div>
            </div>
          </>
        ) : payload.page === 2 ? (
          <WeatherFace payload={payload} weather={weather} />
        ) : (
          <div className="wx">
          {/* Height on every page (project rule), also when there are no road issues. */}
          <div className="wx-height">
            <b>{payload.heightSet ? payload.imperial : "--"}</b>
          </div>
          <div className="road-wrap">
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
          </div>
          </div>
        )}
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
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <circle cx="12" cy="12" r="3.2" />
              <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" strokeLinecap="round" />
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



const HOT_MPH = 40;

function WeatherFace({ payload, weather }: { payload: PanelPayload; weather?: { wx: Wx | null; place: string; hasLoc: boolean } }) {
  const wx = weather?.wx ?? null;
  const title = weather?.place ? weather.place.toUpperCase() : weather?.hasLoc ? "WEATHER" : "SET LOCATION IN APP";
  return (
    <div className="wx">
      <div className="wx-height">
        <b>{payload.heightSet ? payload.imperial : "--"}</b>
      </div>
      <div className="wx-main">
        <div className="wx-top">
          <span>{title}</span>
          <span>{wx ? `UPD ${wx.upd}` : ""}</span>
        </div>
        {!wx ? (
          <div className="wx-none">
            <b>NO WEATHER</b>
            <em>{weather?.hasLoc ? "WAITING FOR WI-FI" : "TAP UPDATE LOCATION IN THE APP"}</em>
          </div>
        ) : (
          <>
            <div className="wx-now">
              <div className="wx-now-l">
                <WxGlyph icon={wx.icon} className="wx-big-icon" />
                <div>
                  <b className="wx-temp">
                    {wx.temp}
                    <small>°C</small>
                  </b>
                  <span className="wx-sub">
                    <DropGlyph className="wx-mini" /> {wx.precip} mm
                  </span>
                </div>
              </div>
              <div className="wx-now-r">
                <div className="wx-gust-row">
                  <WindGlyph className="wx-wind-icon" />
                  <b className={wx.gust >= HOT_MPH ? "wx-gust hot" : "wx-gust"}>{wx.gust}</b>
                  <small>mph</small>
                </div>
                <span className="wx-sub">
                  <WindGlyph className="wx-mini" /> {wx.wind} mph
                </span>
              </div>
            </div>
            <div className="wx-hours">
              {wx.hours.map((h) => (
                <div key={h.time} className="wx-hour">
                  <div className="wx-hour-top">
                    <span>{h.time}</span>
                    <WindGlyph className="wx-mini" />
                    <b className={h.gust >= HOT_MPH ? "hot" : ""}>{h.gust}</b>
                  </div>
                  <div className="wx-hour-bot">
                    <WxGlyph icon={h.icon} className="wx-hour-icon" />
                    <span>
                      <DropGlyph className="wx-mini" /> {h.prob ?? "-"}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
