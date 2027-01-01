/** React's own JSX functions, with every text on the page taken through tr(). Set as jsxImportSource in vite.config.ts.
 *  What the driver typed, and official notices, are marked translate="no" on the element around them. */
import { Fragment, jsx as reactJsx, jsxs as reactJsxs } from "react/jsx-runtime";
import { lang, tr } from "./lang.ts";

type Props = Record<string, unknown>;
const ATTRS = ["aria-label", "placeholder", "title"];
const isText = (x: unknown): x is string | number => typeof x === "string" || typeof x === "number";

/** Neighbouring pieces of text are one sentence. It goes in the first slot, so the elements keep their places. */
function texts(children: unknown[]): unknown[] {
  // What a component got as its children and passes on comes as a list of its own.
  const out = children.map((c) => (Array.isArray(c) ? texts(c) : c));
  for (let i = 0; i < out.length; i++) {
    if (!isText(out[i])) continue;
    let end = i;
    let all = "";
    for (let k = i; k < out.length && (isText(out[k]) || out[k] == null || typeof out[k] === "boolean"); k++) {
      if (!isText(out[k])) continue;
      all += String(out[k]);
      end = k;
    }
    const t = tr(all);
    if (t !== all) {
      out[i] = t;
      for (let k = i + 1; k <= end; k++) out[k] = null;
    }
    i = end;
  }
  return out;
}

function translated(type: unknown, props: Props): Props {
  if (lang() === "en" || (typeof type !== "string" && type !== Fragment) || props.translate === "no") return props;
  const next = { ...props };
  for (const a of ATTRS) if (typeof next[a] === "string") next[a] = tr(next[a] as string);
  if (typeof next.children === "string") next.children = tr(next.children);
  else if (Array.isArray(next.children)) next.children = texts(next.children);
  return next;
}

export { Fragment };
export const jsx = (type: never, props: Props, key?: string) => reactJsx(type, translated(type, props) as never, key);
export const jsxs = (type: never, props: Props, key?: string) => reactJsxs(type, translated(type, props) as never, key);
