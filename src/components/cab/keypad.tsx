import { type CSSProperties, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The app's own small keyboard, so that the phone's big one and its clock never cover the form.
 * One <Keypad/> serves every field that has pad("num") or pad("text") on it. The page ends above it (CSS: --pad);
 * in landscape it stands at the left and the form at the right.
 */
export const pad = (kind: "num" | "text") => ({ inputMode: "none" as const, "data-pad": kind });

type Field = HTMLInputElement | HTMLTextAreaElement;
type Kind = "num" | "time" | "date" | "text";

const isField = (t: EventTarget | null): t is Field => t instanceof HTMLElement && !!t.dataset.pad && !(t as Field).readOnly && !(t as Field).disabled;

/** Closes the keyboard. False when it was not open. */
let close: (() => void) | null = null;
export function closePad(): boolean {
  if (!close) return false;
  close();
  return true;
}

/** In portrait a new trailer's inches and OK need the room once its number is typed. */
export const makeRoom = () => void (!landscape() && closePad());

/** Puts a value in as typing does, so that React sees it. */
function put(el: Field, value: string, caret: number) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (caret < value.length) setTimeout(() => el.value === value && el.setSelectionRange(caret, caret));
}

const NUMBERS = ["1234567890", "-/:()&@", ".,?!'\"+"];
const LETTERS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

const landscape = () => window.matchMedia("(orientation: landscape) and (max-height: 600px)").matches;

export function Keypad() {
  const [el, setEl] = useState<Field | null>(null);
  const [letters, setLetters] = useState(false);
  const [signs, setSigns] = useState(false);
  const [shift, setShift] = useState(false);
  const [place, setPlace] = useState<CSSProperties>({});
  const box = useRef<HTMLDivElement>(null);
  /** Nothing typed in this field yet: the first digit replaces an old time or number. */
  const fresh = useRef(false);
  const repeat = useRef(0);
  /** When the field got the focus: the page may move at once, and the end of that same tap then lands beside it. */
  const since = useRef(0);

  useEffect(() => {
    const focus = (e: FocusEvent) => {
      if (!isField(e.target) || e.target.inputMode !== "none") return;
      const f = e.target;
      since.current = Date.now();
      fresh.current = f.dataset.pad !== "text";
      setLetters(f.dataset.pad === "text" || (f.dataset.pad === "num" && /[a-z]/i.test(f.value)));
      setSigns(false);
      setShift(capital(f));
      setEl(f);
    };
    // A tap on a button keeps it open, so that nothing moves under the finger. A tap beside everything closes it.
    const click = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (Date.now() - since.current < 400 || !t.isConnected || t.closest(".keypad, button, a, input, textarea, label, .map-box, .face38")) return;
      closePad();
    };
    document.addEventListener("focusin", focus);
    document.addEventListener("click", click);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("click", click);
    };
  }, []);

  useEffect(() => {
    if (!el) return;
    close = () => {
      el.blur();
      setEl(null);
    };
    // The form was closed or is being sent.
    const look = new MutationObserver(() => (!el.isConnected || el.disabled || el.closest("[hidden]")) && setEl(null));
    look.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
    el.dataset.typing = "";
    return () => {
      close = null;
      look.disconnect();
      delete el.dataset.typing;
    };
  }, [el]);

  const kind = (letters ? "text" : (el?.dataset.pad ?? "num")) as Kind;

  // The room it takes, and the field with its button brought into what is left.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!el) return;
    const lay = () => {
      const wide = landscape();
      root.classList.add("typing");
      const side = wide ? (document.querySelector<HTMLElement>(".quick-face") ?? document.querySelector<HTMLElement>(".sub > .side")) : null;
      const r = document.querySelector(".route-map") ? null : side?.getBoundingClientRect();
      setPlace(r ? { left: r.left, width: r.width, right: "auto" } : {});
      root.style.setProperty("--pad", `${wide ? 0 : (box.current?.offsetHeight ?? 0)}px`);
      show(el);
    };
    lay();
    window.addEventListener("resize", lay);
    return () => {
      window.removeEventListener("resize", lay);
      root.classList.remove("typing");
      root.style.removeProperty("--pad");
    };
  }, [el, kind]);

  useEffect(() => () => window.clearInterval(repeat.current), [el]);

  if (!el) return null;

  const type = (key: string) => {
    if (!el.isConnected) return setEl(null);
    if (document.activeElement !== el) {
      const was = fresh.current;
      el.focus({ preventScroll: true });
      fresh.current = was;
    }
    const old = el.value;
    // Times and dates are typed from the left; the field itself puts the colon in.
    const ends = el.dataset.pad === "time" || el.dataset.pad === "date";
    const all = fresh.current && key !== "";
    const from = all ? 0 : ends ? old.length : (el.selectionStart ?? old.length);
    const to = all ? old.length : ends ? old.length : (el.selectionEnd ?? old.length);
    fresh.current = false;
    if (key === "") {
      const at = from === to ? Math.max(0, from - 1) : from;
      put(el, old.slice(0, at) + old.slice(to), at);
    } else {
      const next = old.slice(0, from) + key + old.slice(to);
      if (el.maxLength > 0 && next.length > el.maxLength) return;
      put(el, next, from + key.length);
    }
    setShift(capital(el));
  };
  const down = (key: string) => (e: PointerEvent) => {
    e.preventDefault();
    const pressed = e.currentTarget.classList;
    pressed.add("hit");
    setTimeout(() => pressed.remove("hit"), 130);
    window.clearInterval(repeat.current);
    type(key);
    if (key === "") {
      const start = Date.now();
      repeat.current = window.setInterval(() => Date.now() - start > 450 && type(""), 90);
    }
  };
  const act = (f: () => void) => (e: PointerEvent) => {
    e.preventDefault();
    f();
  };
  const up = () => window.clearInterval(repeat.current);
  const key = (k: string) => {
    const say = shift ? k.toUpperCase() : k;
    return (
      <button key={k} type="button" tabIndex={-1} onPointerDown={down(say)}>
        {say}
      </button>
    );
  };
  const wipe = (
    <button type="button" tabIndex={-1} className="soft" aria-label="Delete one" onPointerDown={down("")} onPointerUp={up} onPointerLeave={up} onPointerCancel={up}>
      {"\u232b"}
    </button>
  );
  // A tap after the finger is up, so that it cannot land on what was behind the keyboard.
  const hide = (
    <button type="button" tabIndex={-1} className="soft word hide" onClick={() => closePad()}>
      Hide
    </button>
  );
  /** Long texts and dictation: the phone's own keyboard, for this once. */
  const phone = () => {
    setEl(null);
    // It only comes up for a field that gets the focus again.
    el.blur();
    el.inputMode = "text";
    el.addEventListener("blur", () => (el.inputMode = "none"), { once: true });
    el.focus();
  };

  const rows = signs ? NUMBERS : LETTERS;
  return (
    <div className={`keypad ${kind === "text" ? "abc" : kind === "num" ? "num" : "num clock"}`} ref={box} style={place} role="group" aria-label="Keyboard" onMouseDown={(e) => e.preventDefault()} onContextMenu={(e) => e.preventDefault()}>
      {kind === "text" ? (
        <>
          {rows.map((row, i) => (
            <div key={i} className={`r${row.length === 9 ? " in" : ""}`}>
              {i === rows.length - 1 && !signs ? (
                <button type="button" tabIndex={-1} className={shift ? "soft on" : "soft"} aria-label="Capitals" aria-pressed={shift} onPointerDown={act(() => setShift((v) => !v))}>
                  {"\u21e7"}
                </button>
              ) : null}
              {[...row].map(key)}
              {i === rows.length - 1 ? wipe : null}
            </div>
          ))}
          <div className="r">
            {el.dataset.pad === "num" ? (
              <button type="button" tabIndex={-1} className="soft word" onPointerDown={act(() => setLetters(false))}>
                123
              </button>
            ) : (
              <button type="button" tabIndex={-1} className="soft word" onClick={phone}>
                Phone keys
              </button>
            )}
            <button type="button" tabIndex={-1} className="soft word" onPointerDown={act(() => setSigns((v) => !v))}>
              {signs ? "ABC" : ".?-/"}
            </button>
            <button type="button" tabIndex={-1} className="soft word space" onPointerDown={down(" ")}>
              space
            </button>
            {hide}
          </div>
        </>
      ) : (
        <div className="digits">
          {[..."1234567890"].map(key)}
          {wipe}
          {kind === "num" ? (
            <>
              {key("-")}
              <button type="button" tabIndex={-1} className="soft word" onPointerDown={act(() => setLetters(true))}>
                ABC
              </button>
            </>
          ) : (
            <button type="button" tabIndex={-1} className="soft word now" onPointerDown={act(() => ((fresh.current = true), type(kind === "time" ? clockText(new Date()) : dayText(new Date()))))}>
              {kind === "time" ? "Now" : "Today"}
            </button>
          )}
          {hide}
        </div>
      )}
    </div>
  );
}

/** Does the next letter begin a sentence, or is the field all capitals? */
function capital(el: Field): boolean {
  const how = el.getAttribute("autocapitalize");
  if (how === "characters") return true;
  if (how === "none" || how === "off") return false;
  const before = el.value.slice(0, el.selectionStart ?? el.value.length);
  return !before.trim() || /[.!?]\s+$/.test(before);
}

/** Scrolls so that the field is seen, and the button that saves or sends it too if both fit. */
function show(el: Field) {
  const button = [...document.querySelectorAll<HTMLElement>("button.solid")].find((b) => !b.closest(".keypad") && b.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING && b.offsetParent);
  let pane: HTMLElement | null = el.parentElement;
  while (pane && !(/auto|scroll/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight + 1)) pane = pane.parentElement;
  const page = !pane || pane === document.body || pane === document.documentElement;
  const roof = page ? (document.querySelector(".sub > .side")?.getBoundingClientRect().height ?? 0) : pane!.getBoundingClientRect().top;
  const floor = Math.min(page ? Infinity : pane!.getBoundingClientRect().bottom, window.innerHeight - (parseFloat(document.documentElement.style.getPropertyValue("--pad")) || 0));
  const f = el.getBoundingClientRect();
  const b = button?.getBoundingClientRect();
  const both = b && b.bottom - f.top < floor - roof - 16;
  const bottom = (both ? b.bottom : f.bottom) + 8;
  const top = f.top - 8;
  const by = bottom > floor ? bottom - floor : top < roof ? top - roof : 0;
  if (by) (page ? window : pane!).scrollBy(0, by);
}

const two = (n: number | string) => String(n).padStart(2, "0");
const clockText = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const dayText = (d: Date) => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${two(d.getFullYear() % 100)}`;

/** 2130 is 21:30, 730 is 07:30. A digit after a finished time starts a new one. */
export function timeDigits(text: string): string {
  let d = text.replace(/\D/g, "");
  if (d.length > 4) d = d.slice(4);
  if (/^[3-9]/.test(d)) d = `0${d}`;
  d = d.slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)}:${d.slice(2)}` : d;
}
export const goodTime = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

/** 040127 is 04/01/27. */
export function dateDigits(text: string): string {
  let d = text.replace(/\D/g, "");
  if (d.length > 6) d = d.slice(6);
  if (/^[4-9]/.test(d)) d = `0${d}`;
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4, 6)].filter(Boolean).join("/");
}
/** "04/01/27" as 2027-01-04, or "" when there is no such day. */
export function dateIso(t: string): string {
  const m = t.match(/^(\d\d)\/(\d\d)\/(\d\d)$/);
  if (!m) return "";
  const iso = `20${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : "";
}
const dateShown = (iso: string) => (/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : "");

type Props = {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  className?: string;
  /** Tells only whole values; left half typed, the old one comes back. Else an unfinished one is "". */
  whole?: boolean;
};

function Typed({ value, onChange, label, className, whole, kind, form, read }: Props & { kind: "time" | "date"; form: (t: string) => string; read: (t: string) => string }) {
  const shown = kind === "time" ? value : dateShown(value);
  const [text, setText] = useState(shown);
  const told = useRef(value);
  useEffect(() => {
    if (value !== told.current) setText(shown);
    told.current = value;
  }, [value, shown]);
  const full = text.length === (kind === "time" ? 5 : 8);
  return (
    <input
      type="text"
      inputMode="none"
      data-pad={kind}
      autoComplete="off"
      aria-label={label}
      aria-invalid={full && !read(text)}
      className={className}
      placeholder={kind === "time" ? "--:--" : "dd/mm/yy"}
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const raw = e.target.value;
        // One sign less is a digit taken off, also over the colon.
        const next = raw.length < text.length ? form(raw.replace(/\D$/, "")) : form(raw);
        setText(next);
        const v = read(next);
        if (whole && !v) return;
        told.current = v;
        onChange(v);
      }}
      onBlur={() => whole && !read(text) && setText(shown)}
    />
  );
}

/** A time as "HH:MM", typed as four digits. */
export const TimeField = (p: Props) => <Typed {...p} kind="time" form={timeDigits} read={(t) => (goodTime(t) ? t : "")} />;
/** A day as "YYYY-MM-DD", typed as day, month and year. */
export const DateField = ({ max, ...p }: Props & { max?: string }) => (
  <Typed
    {...p}
    kind="date"
    form={dateDigits}
    read={(t) => {
      const iso = dateIso(t);
      return max && iso > max ? "" : iso;
    }}
  />
);
