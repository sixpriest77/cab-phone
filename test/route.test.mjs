// Run: npm test. The M1 J6 texts are the real National Highways entries of 30 December 2026.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dirBetween, evaluate, panelLines, parseLegs, legText, tripWindow, wayBack } from "../src/lib/cab/route.ts";
import { KNOWN_ROADS, nodeMeeting, roadInfo } from "../src/lib/cab/road-nodes.ts";
import { lanesOnlyClosure } from "../src/lib/cab/national.ts";

const H = 3_600_000;
const NOW = new Date(2026, 11, 30, 18, 0).getTime();
const ev = (id, road, head, o = {}) => ({ id, road, closure: true, kind: "CLOSED", severity: "Closure", where: head, detail: "", raw: head, head, src: "NH", startMs: NOW - 20 * H, endMs: NOW + 23 * H, ...o });
const J6 = [
  ev("exit", "M1", "link road from M1 J6 southbound to A405 southbound", { raw: "link road from M1 J6 southbound to A405 southbound The M1 southbound exit slip at junction J6 southbound" }),
  ev("entry", "M1", "link road from A405 southbound to M1 J6 southbound", { raw: "link road from A405 southbound to M1 J6 southbound The M1 northbound entry slip at junction J6 southbound" }),
  ev("plan", "M1", "M1 Southbound Jct 6 exit and entry slip road closure A405 Northbound M1 Jct 6 Roundabout North Quadrant closure", { head: undefined }),
  ev("lane", "M1", "M1 southbound between J6A and J6", { kind: "DELAY", closure: false, severity: "Works" }),
];
const run = (text, events, opt = {}) => evaluate([{ id: "v", name: "MAIN", text }], events, { delaysSerious: false, showUnplaced: true, nowMs: NOW, window: tripWindow({ on: false, from: "", to: "" }, NOW), ...opt });
const ids = (r) => r.variants[0].hits.map((h) => h.ids.join("+"));

test("a shut slip road never shuts the M1", () => {
  for (const text of ["M1", "M1 S", "M1 J10-J4 S"]) {
    const r = run(text, J6);
    assert.deepEqual(ids(r), ["lane"], text);
    assert.equal(r.allBlocked, false);
  }
  assert.deepEqual(ids(run("M1 J18-J6A S", J6)), []);
  assert.deepEqual(ids(run("M1 J4-J10 N", J6)), []);
});
test("the driver's own exit or entry counts, once", () => {
  const r = run("M1 J18-J6 S", J6);
  assert.deepEqual(ids(r), ["exit+plan", "lane"]);
  assert.equal(r.allBlocked, true);
  assert.equal(panelLines(r, (s) => s)[1].where, "J6-EXIT");
  assert.deepEqual(ids(run("M1 J6-J1 S", J6)), ["entry+plan"]);
});
test("a link road to the other direction of the next road does not count", () => {
  const link = [ev("l", "M1", "link road from M1 J6A southbound to M25 J21 anti-clockwise")];
  assert.deepEqual(ids(run("M1 J18-J6A S\nM25 J21-J27 CW", link)), []);
  assert.deepEqual(ids(run("M1 J18-J6A S\nM25 J21-J15 ACW", link)), ["l"]);
});
test("a carriageway closure still counts", () => {
  assert.deepEqual(ids(run("M40 J11-J8 E", [ev("c", "M40", "M40 southbound, Jct 9 carriageway closure between the exit and entry slip roads")])), ["c"]);
  assert.deepEqual(ids(run("M1 J18-J6A S", [ev("c", "M1", "M1 southbound Jct 9 to Jct 8 carriageway closure and Jct 8 exit slip")])), ["c"]);
  assert.deepEqual(ids(run("M65 E", [ev("c", "M65", "M65 East and Westbound Jct 5 carriageway closure")])), ["c"]);
});
test("ring roads go round the end of the numbers", () => {
  const at = (h) => [ev("r", "M25", h)];
  assert.equal(dirBetween("M25", "28", "5"), "CW");
  assert.equal(dirBetween("M25", "21", "15"), "ACW");
  assert.deepEqual(ids(run("M25 J28-J5 CW", at("M25 clockwise between J30 and J31"))), ["r"]);
  assert.deepEqual(ids(run("M25 J28-J5 CW", at("M25 clockwise between J1B and J2"))), ["r"]);
  assert.deepEqual(ids(run("M25 J28-J5 CW", at("M25 clockwise between J15 and J16"))), []);
  assert.deepEqual(ids(run("M25 J28-J5 ACW", at("M25 anti-clockwise between J15 and J16"))), ["r"]);
});
test("roads without junction numbers use the roads they meet", () => {
  const a5 = "A5 S @ M69 > A428";
  const at = (h) => [ev("a", "A5", h)];
  assert.deepEqual(parseLegs(a5).errors, []);
  assert.deepEqual(ids(run(a5, at("A5 southbound between A426 and A428"))), ["a"]);
  assert.deepEqual(ids(run(a5, at("A5 northbound between A426 and A428"))), []);
  assert.deepEqual(ids(run(a5, at("A5 southbound between A47 near Hinckley and A47 near Nuneaton"))), []);
  assert.deepEqual(ids(run(a5, at("A5 southbound between A458 near Shrewsbury (south) and A5064"))), []);
  const r = run("A5 S @ A444 > M69", at("A5 southbound between A47 near Nuneaton and A47 near Hinckley"));
  assert.equal(r.variants[0].hits[0].placed, true);
});
test("the hours of the trip decide", () => {
  const night = tripWindow({ on: true, from: "22:00", to: "03:00" }, NOW);
  assert.equal(night.startMs, NOW + 4 * H);
  assert.equal(night.endMs, NOW + 9 * H);
  // Already driving: the trip that began last evening, not the next one.
  assert.equal(tripWindow({ on: true, from: "22:00", to: "03:00" }, NOW + 7 * H).endMs, NOW + 9 * H);
  const c = (s, e, o) => [ev("t", "M1", "M1 southbound between J10 and J9", { startMs: NOW + s * H, endMs: e === null ? undefined : NOW + e * H, ...o })];
  assert.equal(run("M1", c(5, 11), { window: night }).allBlocked, true);
  assert.deepEqual(ids(run("M1", c(-3, 2), { window: night })), []);
  assert.deepEqual(ids(run("M1", c(10, 14), { window: night })), []);
  assert.deepEqual(ids(run("M1", c(-1, null, { kind: "ACCIDENT" }), { window: night })), []);
  assert.deepEqual(ids(run("M1", c(5, 11))), []);
});
test("the way back and the text round trip", () => {
  const text = "A5 S @ M69 > A428\nM1 J18-J6A S\nM25 J21-J27 CW";
  assert.equal(wayBack(text), "M25 J27-J21 ACW\nM1 J6A-J18 N\nA5 N @ A428 > M69");
  assert.equal(wayBack(wayBack(text)), text);
  assert.equal(parseLegs(text).legs.map(legText).join("\n"), text);
});
test("every place on the list can be written and read back", () => {
  for (const road of KNOWN_ROADS) {
    const { nodes } = roadInfo(road);
    assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length, road);
    nodes.forEach((n, i) => i && assert.ok(n.pos > nodes[i - 1].pos, `${road} ${n.id}`));
    for (let i = 1; i < nodes.length; i++) {
      const leg = { road, from: nodes[i - 1].id.replace(/^J(?=\d)/, ""), to: nodes[i].id.replace(/^J(?=\d)/, ""), dir: roadInfo(road).up, words: [] };
      assert.deepEqual(parseLegs(legText(leg)), { legs: [leg], errors: [] }, legText(leg));
    }
  }
  assert.equal(nodeMeeting("M25", "M1"), "J21");
  assert.equal(nodeMeeting("A5", "M1", "J18"), "A428");
});
test("lane closures on the planned list are not road closures", () => {
  assert.equal(lanesOnlyClosure("M6 Southbound Jct 41 entry slip road Lane 1 closure"), true);
  assert.equal(lanesOnlyClosure("M62 Westbound Jct 20 exit slip road hard shoulder and lane 1 closure"), true);
  assert.equal(lanesOnlyClosure("M1 Southbound Jct 6 exit and entry slip road closure"), false);
  assert.equal(lanesOnlyClosure("M4 westbound Jct 20 exit slip road - carriageway closed"), false);
  assert.equal(lanesOnlyClosure("A500 both directions Campbell Road over bridge carriageway closure"), false);
});
