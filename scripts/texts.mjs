// Every text the app can show, as translation keys: {0}, {1}.. stand for values. Used by test/i18n.test.mjs.
import fs from "node:fs";
import ts from "typescript";

const SKIP_ATTR = /^(className|d|viewBox|id|htmlFor|type|key|inputMode|autoComplete|autoCapitalize|autoCorrect|fontFamily|textAnchor|fill|stroke.*|role|transform|xmlns|preserveAspectRatio|style|href|rel|target|accept|cls|tone|kind|page|name|lengthAdjust|shapeRendering|spellCheck)$/;
const worth = (s) => /[A-Za-z]{2}/.test(s.replace(/\{\d+\}/g, ""));
const plain = (x) => ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x);

export function textsOf(file) {
  const tsx = file.endsWith("x");
  const src = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const add = (key, node) => {
    const k = key.replace(/\s+/g, " ").trim();
    if (worth(k)) out.push({ key: k, line: src.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
  };
  const run = (children) => {
    let key = "", n = 0, first = null, words = false;
    const end = () => {
      if (words) add(key, first);
      key = ""; n = 0; first = null; words = false;
    };
    for (const c of children) {
      if (ts.isJsxText(c)) {
        const lines = c.text.split("\n");
        const t = lines.map((l, i) => (i > 0 ? l.trimStart() : l)).map((l, i) => (i < lines.length - 1 ? l.trimEnd() : l)).filter(Boolean).join(" ");
        if (!t) continue;
        first ??= c; key += t; words ||= /[A-Za-z]{2}/.test(t);
      } else if (ts.isJsxExpression(c)) {
        if (!c.expression) continue;
        if (plain(c.expression)) { first ??= c; key += c.expression.text; continue; }
        let jsx = false;
        (function look(x) { if (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x) || ts.isJsxFragment(x)) jsx = true; else ts.forEachChild(x, look); })(c.expression);
        if (jsx) { end(); continue; }
        first ??= c; key += `{${n++}}`;
      } else end();
    }
    end();
  };
  (function walk(x) {
    if (ts.isImportDeclaration(x) || ts.isTypeNode(x)) return;
    if (ts.isJsxAttribute(x) && SKIP_ATTR.test(x.name.getText()) && x.name.getText() !== "name") return;
    if (ts.isJsxElement(x) || ts.isJsxFragment(x)) run(x.children);
    else if (plain(x)) add(x.text, x);
    else if (ts.isTemplateExpression(x)) add(x.head.text + x.templateSpans.map((s, i) => `{${i}}${s.literal.text}`).join(""), x);
    ts.forEachChild(x, walk);
  })(src);
  return out;
}

export function allTexts() {
  const dirs = ["src/components/cab", "src/lib/cab"];
  return dirs.flatMap((d) => fs.readdirSync(d).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => textsOf(`${d}/${f}`).map((t) => ({ ...t, file: f }))));
}
