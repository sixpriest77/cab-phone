import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { allTexts } from "../scripts/texts.mjs";
import hu from "../src/i18n/texts/hu.ts";
import { missing, tr, useTable } from "../src/i18n/lang.ts";

const TABLES = { hu };
// Not shown to the driver, or the same in every language: typed routes that are gone, road lists, the panel's old feed,
// Bluetooth diagnostics, technical names. i18n-known.json: looked through by hand, pieces that only stand inside a longer
// text (checked above as a whole) and things that are not shown. A new text that is not in a table makes this test fail.
const SKIP_FILES = /^(national|model|route|road-nodes|panel-feed|panel-metrics|wx-icons|use-marks|use-closures|card-file|location)\./;
const TECH = /^[a-z0-9_.-]+$|https?:|^\/|^[A-Z]{2,}$|^\(|[<>{}]{2}|^[a-z-]+( [a-z-]+)*$|^(X-|Content-Type|Escape|Enter\b|Point$|LineString|MultiLineString|Feature|NotFoundError|Panel Narrow|Panel Sans)|UID:|DTSTAMP|BEGIN:|END:|DTEND|DTSTART|SUMMARY|DESCRIPTION|ACTION|TRIGGER|VERSION|PRODID|^rgb|gradient|Anton|Fira|TomTom|^map-pin|^way tap|cab-card-|spacingAndGlyphs|crispEdges/;
const fill = (key, v) => key.replace(/\{(\d+)\}/g, (_, i) => v[i % v.length]);
const SAMPLES = [["5", "3", "2"], ["18:30", "20:10"], ["16'0\"", "15'2\""], ["M1", "M25"], ["16'0\"", "M1"], ["A5", "16'0\"", "5"], ["5", "18:30"], ["", "", ""], ["X9", "16'0\"", "X9", "16'0\"", "send"]];

for (const [code, table] of Object.entries(TABLES)) {
  test(`${code}: every value of a translation comes from its English text`, () => {
    const ids = (s) => [...new Set([...s.matchAll(/\{(\d+)/g)].map((m) => m[1]))].sort().join();
    for (const [key, to] of Object.entries(table)) assert.equal(ids(to), ids(key), key);
  });
  test(`${code}: heights, roads and trailer numbers come through unchanged`, () => {
    useTable(code, table);
    for (const s of ["LOW BRIDGE 15'9\" ON A406", "HEIGHT LIMIT 15'9\" on A406. Your trailer is 16'0\". You cannot go this way.", "Your trailer is 16'0\". Do not use this route. Open the map to draw it again.", "Panel: 16'0\". List: 62-7749 is 13'10\". Check it, then send again.", "62-7749 is already on the shared list: 13'10\". Check it, then send again."]) {
      const t = tr(s);
      assert.notEqual(t, s);
      for (const n of s.match(/\d+'\d+"|62-7749|A406/g)) assert.ok(t.includes(n), `${n} in ${t}`);
    }
    assert.equal(tr("M1 northbound carriageway closure"), "M1 northbound carriageway closure");
    // Put together from pieces while the app runs.
    for (const s of ["No spare saved. Draw one on the map. Checked 20:04.", "And 2 more. ROUTE 2 has no known closure. NOT checked: accidents, London.", "M1 CLOSED 21:00 - 05:00", "OLD, FROM 18:04", "3 trailers", "Panel: 13'1\". The height of this truck is not set yet. Check it and send again.", "Shown: 13'1\". This truck is 13'4\". Check it, then enter it again.", "5 trailers imported.", "4 shifts put in from the card.", "1 shift saved to a file.", "3 added. 2 left out: they overlap shifts on this phone.", "Use route 2", "Watching the route until 05:30.", "31 mi, route 1 of 2", "31 mi, about 50 min", "Amber part: London night limit (5 mi) on A406, B123 and 3 more. Only with your permit.", "M1 \u00b7 after 3 mi", "Saved panel: Cab Card. Connected.", "changes every 20 s", "Could not reach the shared list. It will try again. Last sync: never.", "Switch on at", "1818 \u2192 16'0\". Press Send on the Height page to put it on the panel.", "3 searches, 1 got no answer: try again in a minute.", "Point 3 does not work: there is no road here. Zoom in and tap on the road. The points before it are kept.", "On A406. Do not use this route", "Open Cab Card from the new icon and carry on there. What you typed here stays in Safari.", "Empty the cab. Due by Sun 3 Jan, last done Mon 9 Nov."]) {
      const t = tr(s);
      assert.ok(t !== s && !/\b(the|and|not|you|your|of|from|route|spare|there|is)\b/i.test(t), `${s} -> ${t}`);
    }
    useTable("en", {});
  });
  test(`${code}: buttons named in the user guide have the name they have in the app`, () => {
    useTable(code, table);
    const names = (s) => [...s.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
    for (const [key, to] of Object.entries(table)) {
      const app = names(key).map((n) => (table[n] ?? table[n.toLowerCase()] ?? `? ${n}`).toLowerCase());
      assert.deepEqual(names(to).map((n) => n.toLowerCase()), app, key);
    }
    useTable("en", {});
  });
  test(`${code}: texts without a translation`, () => {
    useTable(code, table);
    const same = new Set(Object.entries(table).filter(([k, v]) => k === v).map(([k]) => k));
    const left = allTexts().filter((t) => !SKIP_FILES.test(t.file) && !TECH.test(t.key) && !same.has(t.key) && SAMPLES.every((v) => { const s = fill(t.key, v).trim(); return !/[A-Za-z]{2}/.test(s) || tr(s) === s; }));
    const KNOWN = new Set(JSON.parse(readFileSync(new URL("./i18n-known.json", import.meta.url), "utf8")));
    const open = [...new Set(left.map((t) => `${t.file}:${t.line} ${t.key}`))].filter((x) => !KNOWN.has(x.replace(/^\S+ /, "")));
    useTable("en", {});
    missing.clear();
    assert.deepEqual(open, []);
  });
}
