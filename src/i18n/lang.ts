/** The language of the app. The code is written in English; the other languages are tables from the English text to
 *  theirs (texts/*.ts), and every text goes through tr() on its way to the screen (jsx-runtime.ts). A text that is
 *  missing from a table stays English, so nothing can disappear. */

export const LANGS = [
  { code: "en", name: "English", locale: "en-GB" },
  { code: "hu", name: "Magyar", locale: "hu-HU" },
] as const;
export type Lang = (typeof LANGS)[number]["code"];

/** English text to the other language. {0}, {1} stand for anything, {0:n} for a number, {0:t} for a time, {0:h} for a
 *  height, {0:r} for a road, {0:d} for a date,
 *  {0:m} for a number with thousands. In the translation {0} is itself translated, {0!} stays as it is (names, official notices). */
export type Table = Record<string, string>;

const TABLES: Partial<Record<Lang, () => Promise<{ default: Table }>>> = {
  hu: () => import("./texts/hu.ts"),
};

const KEY = "cab-lang-v1";
const KINDS: Record<string, string> = { n: "\\d+", t: "\\d{1,2}:\\d{2}|sunset|sunrise", h: "\\d+'\\d+\"", r: "[ABJM]\\d+\\w*(?:\\(M\\))?(?: J\\d+\\w*)?", m: "\\d[\\d,.\\s]*", d: "\\d{1,2}:\\d{2}|[^ ]{1,9} [^ ]{1,9}" };

type Rule = { re: RegExp; ids: number[]; to: string; weight: number };
let current: Lang = "en";
let table: Table = {};
let rules: Rule[] = [];
const cache = new Map<string, string>();
/** Texts shown without a translation; only read by the tests. */
export const missing = new Set<string>();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function rule(key: string, to: string): Rule {
  const ids: number[] = [];
  const re = key
    .split(/(\{\d+(?::[nthrdm])?\})/)
    .map((part) => {
      const m = /^\{(\d+)(?::([nthrdm]))?\}$/.exec(part);
      if (!m) return escape(part);
      ids.push(Number(m[1]));
      return m[2] ? `(${KINDS[m[2]]})` : "(.+?)";
    })
    .join("");
  return { re: new RegExp(`^${re}$`, "s"), ids, to, weight: key.replace(/\{[^}]*\}/g, "").length };
}

export function useTable(lang: Lang, next: Table) {
  current = lang;
  table = next;
  // The rule with the most words of its own goes first.
  rules = Object.entries(next)
    .filter(([key]) => /\{\d/.test(key))
    .map(([key, to]) => rule(key, to))
    .sort((a, b) => b.weight - a.weight);
  cache.clear();
  missing.clear();
  if (typeof document !== "undefined") document.documentElement.lang = lang;
}

export const lang = () => current;
/** For dates: month and day names follow the language, the clock is 24 h everywhere. */
export const locale = () => LANGS.find((l) => l.code === current)!.locale;

function find(s: string): string | null {
  if (Object.hasOwn(table, s)) return table[s];
  for (const r of rules) {
    const m = r.re.exec(s);
    if (!m) continue;
    const arg = (id: number) => m[r.ids.indexOf(id) + 1] ?? "";
    return r.to.replace(/\{(\d+)(!)?\}/g, (_, id: string, raw?: string) => (raw ? arg(Number(id)) : value(arg(Number(id)))));
  }
  return null;
}

/** A value inside a text: one of our own words, or several with commas. Anything else stays as it is. */
function value(s: string): string {
  const core = s.trim();
  if (!/[A-Za-z]/.test(core)) return s;
  const whole = look(core);
  if (whole !== null) return s.replace(core, () => whole);
  return s.split(", ").map((p) => look(p) ?? p).join(", ");
}

/** The text as it stands, else the sentences it was put together from, else one rule for all of it. */
function look(s: string): string | null {
  if (Object.hasOwn(table, s)) return table[s];
  const cuts = [/( \u00b7 )/, /((?<=[.!?\u2026]) +)/].map((cut) => pieces(s.split(cut))).filter((x) => x !== null);
  return cuts.find((x) => x.all)?.text ?? find(s) ?? cuts[0]?.text ?? null;
}

/** Each piece by itself. Several in a row can be one entry ("No spare saved. Draw one on the map."): the longest run goes first. */
function pieces(parts: string[]): { text: string; /** Nothing was left in English. */ all: boolean } | null {
  if (parts.length < 3) return null;
  let all = true;
  let hit = false;
  let text = "";
  for (let i = 0; i < parts.length; ) {
    let n = Math.min(parts.length - i, parts.length - 2);
    let t = find(parts.slice(i, i + n).join(""));
    while (t === null && n > 2) t = find(parts.slice(i, i + (n -= 2)).join(""));
    if (t !== null) hit = true;
    else if (/[A-Za-z]{2}/.test(parts[i])) all = false;
    text += (t ?? parts[i]) + (parts[i + n] ?? "");
    i += n + 1;
  }
  return hit ? { text, all } : null;
}

export function tr(s: string): string {
  if (current === "en" || !/[A-Za-z]/.test(s)) return s;
  const had = cache.get(s);
  if (had !== undefined) return had;
  const core = s.trim();
  const found = look(core.replace(/\s+/g, " "));
  if (found === null && /[A-Za-z]{2}/.test(core)) missing.add(core);
  const out = found === null ? s : s.replace(core, () => found);
  if (cache.size > 3000) cache.clear();
  cache.set(s, out);
  return out;
}

/* ---------- which language ---------- */

export function savedLang(): Lang {
  try {
    return LANGS.find((l) => l.code === localStorage.getItem(KEY))?.code ?? "en";
  } catch {
    return "en";
  }
}

/** False when the table could not be fetched; the language then stays what it was. */
export async function setLang(code: Lang): Promise<boolean> {
  try {
    useTable(code, TABLES[code] ? (await TABLES[code]()).default : {});
  } catch {
    return false;
  }
  try {
    localStorage.setItem(KEY, code);
  } catch {
    /* no room: the choice lasts until the app closes */
  }
  return true;
}
