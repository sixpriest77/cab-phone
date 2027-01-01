import { TRUCK_MIN } from "@/lib/cab/shared";
import { makeRoom } from "@/components/cab/keypad";
/** Feet 13 to 16 (trucks: from TRUCK_MIN), inches 0 to 11. */
export function clampHeight(feet: number, inches: number, min = 13) {
  const f = Number.isFinite(feet) ? Math.round(feet) : min;
  const i = Number.isFinite(inches) ? Math.round(inches) : 0;
  const total = Math.min(16 * 12 + 11, Math.max(min * 12, f * 12 + i));
  return { feet: Math.floor(total / 12), inches: total % 12 };
}

const FEET = [13, 14, 15, 16];
/** The usual ones of a truck alone stay in sight, from the lowest up. */
const TRUCK_FEET = [TRUCK_MIN, 11, 12, 13, 14, 15, 16];
const INCHES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

/** Tap chips instead of scroll wheels: nothing changes by an accidental swipe.
 *  When locked (a trailer from the list) the chips only show the height. */
export function HeightChips({
  feet,
  inches,
  locked,
  truck = false,
  onFeet,
  onInches,
}: {
  /** null: not chosen yet. */
  feet: number | null;
  inches: number | null;
  locked: boolean;
  /** A truck without a trailer: can be lower than 13 feet. */
  truck?: boolean;
  onFeet: (n: number) => void;
  onInches: (n: number) => void;
}) {
  return (
    <div className="height-chips" aria-label="Height">
      <div className="field">
        <label>Feet</label>
        <div className="chips">
          {(truck ? TRUCK_FEET : FEET).map((n) => (
            <button
              key={n}
              type="button"
              className={n === feet ? "chip on" : "chip"}
              aria-pressed={n === feet}
              disabled={locked && n !== feet}
              onClick={() => {
                // The number is typed: room for the inches and the button.
                makeRoom();
                if (!locked) onFeet(n);
              }}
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
