import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { onRequest } from "../functions/api/map.ts";
import { limitFrom } from "../src/lib/cab/road-tiles.ts";
import { limitedMetres, withAll, limitsOn, lowOn, onRoads, pointsFor, withLimits, withTrace } from "../src/lib/cab/trace.ts";
import { findWays, holdWay } from "../src/lib/cab/ways.ts";
import { backwards, heightFault, isTooLow, loadRoutes, roundLondon, shutAt, storeRoutes, thin, tooLowFor, turnsBack, whyBad } from "../src/lib/cab/truck-map.ts";

const env = { TEAM_CODE: "team", TOMTOM_KEY: "secret-key" };
const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});
const send = (path, init = {}) =>
  onRequest({ env, request: new Request(`https://app/api/map/${path}`, { ...init, headers: { "x-team-code": "team", ...init.headers } }) });
const draw = (body) => send("route", { method: "POST", body: JSON.stringify(body) });
const pt = ([latitude, longitude]) => ({ latitude, longitude });
const answer = {
  routes: [
    {
      summary: { lengthInMeters: 5000, travelTimeInSeconds: 600 },
      legs: [{ points: [[52, -1], [52.1, -1]].map(pt) }, { points: [[52.1, -1], [52.2, -1]].map(pt) }],
      sections: [
        { startPointIndex: 0, endPointIndex: 2, travelMode: "truck" },
        { startPointIndex: 2, endPointIndex: 3, travelMode: "other" },
      ],
    },
  ],
};
const ends = [[52, -1], [52.2, -1]];

test("nothing goes to TomTom without the team code", async () => {
  globalThis.fetch = () => assert.fail("asked TomTom");
  for (const path of ["tile/10/500/330", "search?q=Hinckley"]) assert.equal((await send(path, { headers: { "x-team-code": "wrong" } })).status, 401);
});

test("a route is asked for with an inch more than the trailer height, and the key stays out of the answer", async () => {
  const asked = [];
  globalThis.fetch = async (u) => (asked.push(String(u)), Response.json(answer));
  const res = await draw({ points: ends, feet: 13, inches: 10 });
  const text = await res.text();
  assert.match(asked[0], /travelMode=truck&vehicleHeight=4\.24&/);
  assert.ok(!text.includes("secret-key"));
  const r = JSON.parse(text);
  assert.deepEqual([r.cuts, r.bad, r.feet, r.inches], [[2], [[2, 3]], 13, 10]);
  // No reason found: never one a permit could cover.
  assert.deepEqual(r.why, [{ text: "", night: false }]);
});

test("a missing or impossible height, or a place abroad, is refused", async () => {
  globalThis.fetch = () => assert.fail("asked TomTom");
  for (const body of [{ points: ends }, { points: ends, feet: 12, inches: 0 }, { points: [[52, -1], [48.8, 2.3]], feet: 16, inches: 0 }, { points: [[52, -1]], feet: 16, inches: 0 }])
    assert.equal((await draw(body)).status, 400);
});

test("too many requests a second: waits and asks again", async () => {
  let n = 0;
  globalThis.fetch = async (u) => (!String(u).includes("/routing/") ? new Response("", { status: 500 }) : n++ ? Response.json(answer) : Response.json({}, { status: 429 }));
  assert.equal((await draw({ points: ends, feet: 16, inches: 0 })).status, 200);
  assert.equal(n, 2);
});

test("a TomTom failure does not show the key", async () => {
  globalThis.fetch = async (u) => {
    throw new Error(`failed ${u}`);
  };
  const res = await send("search?q=Hinckley");
  assert.equal(res.status, 504);
  assert.ok(!(await res.text()).includes("secret-key"));
});

const line = Array.from({ length: 101 }, (_, i) => [52 + i / 1000, -1 + (i > 50 ? (i - 50) / 1000 : 0)]);
const drawn = { line, cuts: [30, 70], bad: [[40, 45]], metres: 1, seconds: 1, feet: 16, inches: 0 };

test("thinning keeps the ends, the bend, the pulled points and the red part", () => {
  const t = thin(drawn);
  assert.ok(t.line.length < 12);
  for (const [i, j] of [[0, 30], [1, 70]]) assert.deepEqual(t.line[t.cuts[i]], line[j]);
  assert.deepEqual(t.bad[0].map((i) => t.line[i]), [line[40], line[45]]);
  assert.deepEqual([t.line[0], t.line.at(-1)], [line[0], line[100]]);
  assert.ok(t.line.some((p) => p === line[50]));
});

// Two carriageways 20 m apart, north on the left, with a bridge on another road.
const road = (line, more = {}) => ({ line, name: "", oneWay: true, main: true, limit: null, ...more });
const north = road([[52, -1], [52.01, -1]]);
const south = road([[52.01, -0.9997], [52, -0.9997]]);
const bridge = { text: "15'0\" bridge", low: 180, line: [] };

test("a finger line goes on the carriageway of its own direction", () => {
  const up = onRoads([[52.001, -0.99975], [52.009, -0.99975]], [north, south], 192, 12);
  assert.ok(up.path.every((p) => Math.abs(p[1] + 1) < 1e-4));
  const down = onRoads([[52.009, -0.99995], [52.001, -0.99995]], [north, south], 192, 12);
  assert.ok(down.path.every((p) => Math.abs(p[1] + 0.9997) < 1e-4));
});

test("a bridge lower than the trailer cannot be drawn through, a weight limit can", () => {
  const way = [[52.001, -1], [52.009, -1]];
  const low = { ...north, limit: bridge };
  assert.equal(onRoads(way, [low, south], 192, 12).low, 180);
  assert.equal(onRoads(way, [low, south], 180, 12).low, 180);
  assert.ok("path" in onRoads(way, [low, south], 179, 12));
  assert.ok("path" in onRoads(way, [{ ...north, limit: { text: "7.5 t", line: [] } }, south], 192, 12));
});

test("limits on a drawn part: height blocks, weight is told, the road beside does not count", () => {
  const line = [[52.001, -1], [52.005, -1], [52.009, -1]];
  const r = { line, cuts: [], bad: [], why: [], free: [[0, 2]], metres: 1, seconds: 1, feet: 16, inches: 0 };
  assert.equal(withLimits(r, [{ ...north, limit: bridge }, south], 192).blocked.low, 180);
  const beside = withLimits(r, [north, { ...south, limit: bridge }], 192);
  assert.deepEqual([beside.blocked, beside.answer.bad], [null, []]);
  const told = withLimits(r, [{ ...north, name: "Mill Lane", limit: { text: "7.5 t", line: [] } }], 192);
  assert.equal(told.blocked, null);
  assert.deepEqual([told.answer.why[0].text, told.answer.why[0].own, told.answer.why[0].roads], ["7.5 t", true, ["Mill Lane"]]);
  // No tiles: said, and not as the driver's own business.
  assert.equal(withLimits(r, null, 192).answer.why[0].own, undefined);
  assert.equal(limitsOn(r, [{ ...north, limit: { ...bridge, low: 210 } }], 192).bad.length, 0);
});

test("a drawn part replaces the points that were there", () => {
  const line = [[52, -1], [52.02, -1], [52.04, -1], [52.06, -1], [52.08, -1]];
  const plan = { from: { name: "", lat: 52, lon: -1 }, to: { name: "", lat: 52.08, lon: -1 }, vias: [line[1], line[2], line[3]] };
  const next = withTrace(plan, { line, cuts: [1, 2, 3] }, { path: [[52.03, -1], [52.05, -1]], vias: [[52.031, -1.01], [52.049, -1.01]] });
  assert.deepEqual(next.vias, [line[1], [52.031, -1.01], [52.049, -1.01], line[3]]);
  assert.deepEqual(next.free, [2]);
});

test("on a drawn part the height is still asked for, the weight is not", async () => {
  const asked = [];
  globalThis.fetch = async (u) => (asked.push(String(u)), Response.json(answer));
  const res = await draw({ points: [ends[0], [52.03, -1], [52.06, -1], ends[1]], free: [1], feet: 16, inches: 0 });
  const r = await res.json();
  const routes = asked.filter((u) => u.includes("calculateRoute"));
  assert.equal(routes.length, 3);
  assert.ok(routes.every((u) => /vehicleHeight=4\.9&/.test(u)));
  assert.deepEqual(routes.map((u) => u.includes("vehicleWeight")), [true, false, true]);
  assert.equal(r.free.length, 1);
});

test("a route drawn for a lower trailer is not good for a higher one", () => {
  assert.ok(tooLowFor({ feet: 13, inches: 10 }, { feet: 16, inches: 0 }));
  assert.ok(!tooLowFor({ feet: 16, inches: 0 }, { feet: 13, inches: 10 }));
  assert.ok(!tooLowFor({ feet: 16, inches: 0 }, { feet: 16, inches: 0 }));
});

test("saved routes come back; damaged ones are left out", () => {
  const box = new Map();
  globalThis.localStorage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) };
  const plan = { from: { name: "A", lat: 52, lon: -1 }, to: { name: "B", lat: 52.1, lon: -1 }, vias: [[52.05, -1]] };
  const good = { id: "1", name: "Run", pick: "a", choices: [{ id: "a", plan, drawn }] };
  assert.ok(storeRoutes([good, { id: "2", name: "x", choices: [{ id: "b", plan }] }]));
  assert.deepEqual(loadRoutes(), [good]);
  assert.deepEqual(backwards(backwards(plan)), plan);
  delete globalThis.localStorage;
});

test("a pulled point on a dead end is noticed", () => {
  const spur = [[52, -1], [52.01, -1], [52.01, -0.99], [52.01, -1], [52.02, -1]];
  assert.ok(turnsBack({ line: spur, cuts: [2] }));
  assert.ok(!turnsBack({ line: spur.slice(0, 3).concat([[52.02, -0.99]]), cuts: [2] }));
  assert.ok(!turnsBack({ line: spur, cuts: [] }));
});

const at = (lon) => [[51.54, lon], [51.545, lon]];
const nightly = { max_weight: "18", max_weight_period: "12-7am" };

test("the reason for a red part comes from its own road, not the one beside it", () => {
  const limits = [limitFrom({ max_weight: "7.5" }, at(-0.2001)), limitFrom(nightly, at(-0.2))];
  assert.deepEqual(whyBad(at(-0.20001), limits, 192), { text: "18 t, 12-7am", night: true });
  assert.deepEqual(whyBad(at(-0.21), limits, 192), { text: "", night: false });
});

test("a permit never covers a low bridge or another limit on the same part", () => {
  const night = limitFrom(nightly, at(-0.2));
  const bridge = limitFrom({ max_height: "189", max_height_unit: "9" }, [[51.542, -0.2], [51.54212, -0.2]]);
  assert.deepEqual(whyBad(at(-0.2), [night, bridge], 192), { text: "15'9\" bridge; 18 t, 12-7am", night: false });
  assert.equal(whyBad(at(-0.2), [night, bridge], 166).night, true);
  const footbridge = limitFrom({ no_entry_icon: "x" }, [[51.542, -0.201], [51.542, -0.199]]);
  assert.equal(whyBad(at(-0.2), [night, footbridge], 192).night, true);
  const day = limitFrom({ max_weight: "7.5" }, [[51.543, -0.2], [51.545, -0.2]]);
  assert.equal(whyBad(at(-0.2), [limitFrom(nightly, [[51.54, -0.2], [51.543, -0.2]]), day], 192).night, false);
});

test("only the 18 t night limit in London counts as the one a permit covers", () => {
  assert.equal(limitFrom(nightly, at(-0.2)).night, true);
  assert.equal(limitFrom(nightly, [[52.5, -1.4], [52.51, -1.4]]).night, false);
  assert.equal(limitFrom({ max_weight: "18" }, at(-0.2)).night, false);
  assert.ok(!limitFrom({ ...nightly, no_entry_icon: "x" }, at(-0.2)).night);
  assert.equal(limitFrom({ name: "x" }, at(-0.2)), null);
});

test("a road that only crosses on a bridge is not a turning", () => {
  const along = road([[52, -1], [52.005, -1], [52.01, -1]]);
  const over = road([[52.005, -1.01], [52.005, -1], [52.005, -0.99]], { oneWay: false });
  const slip = road([[52.0035, -1], [52.004, -0.9995], [52.005, -0.9992]]);
  const way = onRoads([[52.001, -1], [52.0035, -1], [52.0045, -0.9994], [52.005, -0.9992], [52.005, -0.995]], [along, over, slip], 192, 12);
  assert.ok(way.path.some((p) => Math.abs(p[0] - 52.004) < 1e-6 && Math.abs(p[1] + 0.9995) < 1e-6));
});

test("points are added only where the planner goes another way, and a point on the wrong road is given up", async () => {
  const path = [[52, -1], [52.02, -1]];
  const spots = Array.from({ length: 200 }, (_, i) => [52 + i * 0.0001, -1]);
  const way = { path, spots, clear: spots.map(() => 30) };
  const asked = [];
  assert.equal((await pointsFor(way, async (v) => (asked.push(v), [v[0], v.at(-1)]))).length, 2);
  assert.equal(asked.length, 1);
  // Goes round by the east unless it is held in the middle.
  const round = (v) => v.flatMap((p, i) => (i && p[0] - v[i - 1][0] > 0.012 ? [[p[0] - 0.005, -0.99], p] : [p]));
  const held = await pointsFor(way, async (v) => round(v));
  assert.equal(held.length, 3);
  // The place the first try takes for its start lies on another road.
  const first = asked[0][0];
  const spur = await pointsFor(way, async (v) => (v.some((p) => p === first) ? [first, [first[0], -0.995], ...v] : v));
  assert.ok(!spur.includes(first));
  assert.equal(await pointsFor(way, async () => null), null);
});

test("a sign just below or equal to the trailer is too low, an inch more is not", () => {
  assert.deepEqual([191, 192, 193].map((sign) => isTooLow(sign, 192)), [true, true, false]);
  // Feet and inches, TomTom's inches and the metres asked for agree for every height the app takes.
  for (let n = 13 * 12; n < 17 * 12; n++) assert.ok(Math.floor((n + 1) * 2.54) / 100 > (n * 2.54) / 100, String(n));
});

test("the whole route is looked at, also where TomTom planned it", () => {
  // The route's own steps are far longer than the piece under the bridge.
  const line = [[52, -1], [52.01, -1]];
  const under = (low, lon = -1, flip = false) => road(flip ? [[52.0051, lon], [52.005, lon]] : [[52.005, lon], [52.0051, lon]], { name: "Upper Thames Street", limit: { text: "", low, line: [] } });
  const found = (r) => lowOn(line, [north, south, r], 192).map((l) => [l.low, l.road]);
  assert.deepEqual(found(under(191)), [[191, "Upper Thames Street"]]);
  assert.deepEqual(found(under(192)), [[192, "Upper Thames Street"]]);
  assert.deepEqual(found(under(193)), []);
  // The other carriageway, 20 m away, and one that runs the other way.
  assert.deepEqual(found(under(180, -0.9997, true)), []);
  assert.deepEqual(found(under(180, -1, true)), []);
  // A road that only crosses over.
  assert.deepEqual(found(road([[52.005, -1.001], [52.005, -0.999]], { limit: { text: "", low: 180, line: [] } })), []);
  // A slip beside the route, 5 m away.
  assert.deepEqual(found(under(180, -1.00008)), []);
});

test("a saved route counts only when its signs were looked up for this height", () => {
  const r = { feet: 16, inches: 0 };
  const now = (feet, inches = 0) => ({ feet, inches });
  assert.equal(heightFault(r, now(16)), "unchecked");
  assert.equal(heightFault({ ...r, checked: 192 }, now(16)), "");
  assert.equal(heightFault({ ...r, checked: 192 }, now(16, 1)), "lower");
  assert.equal(heightFault({ ...r, checked: 192, low: { low: 192, road: "" } }, now(16)), "low");
  assert.equal(heightFault({ ...r, checked: 192, low: { low: 192, road: "" } }, now(15, 11)), "");
});

test("no tiles: the route is not shown as good", async () => {
  globalThis.fetch = async () => new Response("", { status: 502 });
  const { checkRoute } = await import("../src/lib/cab/draw-way.ts");
  await assert.rejects(checkRoute({ line: [[52, -1], [52.01, -1]], cuts: [], bad: [], metres: 1, seconds: 1, feet: 16, inches: 0 }, 192, "t", null), /could not be checked/);
});

test("ways to choose from: two others in the same request, or one that stays out of London", async () => {
  const asked = [];
  globalThis.fetch = async (u, o) => (asked.push([String(u), o?.body]), Response.json({ routes: [...answer.routes, ...answer.routes] }));
  const more = await (await draw({ points: ends, feet: 16, inches: 0, ways: "more" })).json();
  assert.equal(more.ways.length, 2);
  assert.match(asked[0][0], /vehicleHeight=4\.9&.*&maxAlternatives=2/);
  asked.length = 0;
  const across = [[51.5186, -0.0052], [51.5355, -0.275]];
  await draw({ points: across, feet: 16, inches: 0, ways: "round" });
  const [url, body] = asked.find(([u]) => u.includes("calculateRoute"));
  assert.match(url, /vehicleHeight=4\.9&/);
  assert.equal(JSON.parse(body).avoidAreas.rectangles.length, 3);
  assert.equal((await draw({ points: [ends[0], [52.1, -1], ends[1]], feet: 16, inches: 0, ways: "more" })).status, 400);
  // A delivery in the middle of London is not kept out of it.
  assert.deepEqual(roundLondon([across[0], [51.515, -0.1]]), []);
});

test("a way whose heights cannot be looked up is never offered, and one is not offered twice", async () => {
  const way = (lon) => ({ line: [[52, -1], [52.05, lon], [52.1, -1]], cuts: [], bad: [], metres: 1, seconds: 1, feet: 16, inches: 0 });
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const all = await findWays(async (kind) => (kind === "more" ? [way(-1), way(-1.0001), way(-1.2)] : []), 192, "t");
  assert.equal(all.list.length, 2);
  assert.equal(all.own, all.list[0]);
  globalThis.fetch = async () => new Response("", { status: 502 });
  await assert.rejects(findWays(async () => [way(-1)], 192, "t"), /could not be checked/);
});

test("a chosen way is held by points in its own line", async () => {
  const line = Array.from({ length: 41 }, (_, i) => [52 + i / 400, -1 - 0.1 * Math.sin((i / 40) * Math.PI)]);
  const at = await holdWay(line, async (vias) => (vias.length < 2 ? [line[0], ...vias, line[40]] : line));
  assert.equal(at.length, 2);
  assert.ok(at[0] < at[1] && at[0] > 0 && at[1] < 40);
});

test("a truck limit in the middle of a way counts, at its ends or for a few metres it does not", () => {
  // 11 km north, a point every 111 m.
  const line = Array.from({ length: 101 }, (_, i) => [52 + i / 1000, -1]);
  const a = { line, cuts: [], bad: [], why: [], metres: 1, seconds: 1, feet: 16, inches: 0 };
  const t = (text, night = false) => ({ text, night, roads: ["High Street"] });
  const of = (bad, why) => limitedMetres(withAll(a, { bad, why }));
  assert.equal(of([[0, 10], [95, 100]], [t("18 t, 12-7am", true), t("7.5 t")]), 0);
  const mid = of([[40, 50]], [t("18 t, 12-7am", true)]);
  assert.ok(mid > 1100 && mid < 1120);
  // Cut in two by a tile edge: one part. A height is told elsewhere.
  const r = withAll(a, { bad: [[45, 50], [40, 45], [60, 62]], why: [t("7.5 t"), t("7.5 t"), { ...t("15'0\" bridge"), low: 180 }] });
  assert.deepEqual(r.bad, [[40, 50]]);
  // The planner's own unexplained part gets the reason that was found there.
  assert.deepEqual(withAll({ ...a, bad: [[42, 48]], why: [{ text: "", night: false }] }, { bad: [[40, 50]], why: [t("7.5 t")] }).why.map((w) => w.text), ["7.5 t"]);
});

test("the planner is asked for noon, where drawn parts are not", async () => {
  const asked = [];
  globalThis.fetch = async (u) => (asked.push(String(u)), Response.json(answer));
  await draw({ points: [ends[0], [52.03, -1], [52.06, -1], ends[1]], free: [1], feet: 16, inches: 0 });
  assert.deepEqual(asked.filter((u) => u.includes("calculateRoute")).map((u) => /departAt=\d{4}-\d\d-\d\dT12:00:00/.test(u)), [true, false, true]);
});

test("with one good way only, it is left at another place, and a much slower way is no choice", async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const way = (lon, seconds) => ({ line: [[52, -1], [52.15, lon], [52.3, -1]], cuts: [], bad: [], why: [], metres: 1, seconds, feet: 16, inches: 0 });
  const blocks = [];
  const all = await findWays(async (kind, avoid) => {
    if (!avoid) return kind === "more" ? [way(-1, 600)] : [];
    blocks.push(avoid);
    return [blocks.length === 1 ? way(-1.1, 1000) : way(-1.2, 700)];
  }, 192, "t");
  assert.equal(blocks.length, 2);
  // Small boxes on the road itself, at different places. The junctions beside them stay open.
  assert.ok(blocks.every((b) => b.length === 3) && Math.abs(blocks[0][0][0] - blocks[1][0][0]) > 0.01);
  assert.deepEqual(all.list.map((r) => r.seconds), [600, 700]);
  // The points of a line lie close in bends and far apart on a motorway.
  const uneven = [...Array.from({ length: 200 }, (_, i) => [52 + i * 0.00005, -1]), [52.2, -1], [52.3, -1]];
  const [mid] = shutAt(uneven, [{ from: 11000, to: 11240 }]);
  assert.ok(Math.abs(mid[0] - 52.1) < 0.001);
  const asked = [];
  globalThis.fetch = async (url, init) => (asked.push(init?.body), Response.json(answer));
  await draw({ points: [[52, -1], [52.3, -1]], feet: 16, inches: 0, ways: "else", block: [52.15, -1] });
  const box = JSON.parse(asked.find(Boolean)).avoidAreas.rectangles.at(-1);
  assert.ok(box.southWestCorner.latitude < 52.15 && box.northEastCorner.latitude > 52.15);
  assert.equal((await draw({ points: [[52, -1], [52.3, -1]], feet: 16, inches: 0, ways: "else" })).status, 400);
});

test("other ways for a saved route leave out the saved one and those with a closure, and stay away from the closed road", async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const way = (lon, seconds) => ({ line: [[52, -1], [52.15, lon], [52.3, -1]], cuts: [], bad: [], why: [], metres: 1, seconds, feet: 16, inches: 0 });
  const have = way(-1, 600);
  const kinds = [];
  const ask = async (kind) => (kinds.push(kind), kind === "more" ? [way(-1, 600), way(-1.1, 650)] : kind === "round" ? [way(-1.2, 1300)] : []);
  const shut = (line) => line[1][1] === -1.1;
  const r = await findWays(ask, 192, "t", { have, avoid: [[52.15, -1]], shut });
  assert.deepEqual(r.list.map((x) => x.seconds), [1300]);
  assert.equal(r.own, null);
  // Nothing shut: the much slower one is no choice, and the saved way is not offered again.
  assert.deepEqual((await findWays(ask, 192, "t", { have, avoid: [], shut: () => false })).list.map((x) => x.seconds), [650]);
  // A closure in the middle gives places on the line. One at the start has no way round.
  const line = [[52, -1], [52.3, -1]];
  assert.equal(shutAt(line, [{ from: 10000, to: 14000 }]).length, 3);
  assert.equal(shutAt(line, [{ from: 0, to: 400 }]).length, 0);
  assert.ok(shutAt(line, Array.from({ length: 9 }, (_, i) => ({ from: 5000 + i * 2000, to: 5500 + i * 2000 }))).length <= 6);
  // The points of a line lie close in bends and far apart on a motorway.
  const uneven = [...Array.from({ length: 200 }, (_, i) => [52 + i * 0.00005, -1]), [52.2, -1], [52.3, -1]];
  const [mid] = shutAt(uneven, [{ from: 11000, to: 11240 }]);
  assert.ok(Math.abs(mid[0] - 52.1) < 0.001);
  const asked = [];
  globalThis.fetch = async (url, init) => (asked.push(init?.body), Response.json(answer));
  await draw({ points: [[52, -1], [52.3, -1]], feet: 16, inches: 0, ways: "else", block: [52.1, -1], avoid: Array(9).fill([52.15, -1]) });
  assert.equal(JSON.parse(asked.find(Boolean)).avoidAreas.rectangles.length, 10);
  assert.equal((await draw({ points: [[52, -1], [52.3, -1]], feet: 16, inches: 0, ways: "round", avoid: [[1, 1]] })).status, 400);
});

test("a search without an answer is tried again and counted, then a bigger area is shut, and a closed way is still shown", async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const way = (lon, seconds) => ({ line: [[52, -1], [52.15, lon], [52.3, -1]], cuts: [], bad: [], why: [], metres: 1, seconds, feet: 16, inches: 0 });
  const have = way(-1, 600);
  const areas = [];
  let small = 0;
  const ask = async (kind, avoid, block) => {
    if (kind === "more") return [have];
    if (kind === "else") return areas.push(block), [way(-1.2, 700)];
    if (!avoid) return [];
    small++;
    throw new Error("limit");
  };
  const shutThere = (line) => line[1][1] === -1.2;
  const now = setTimeout;
  globalThis.setTimeout = (f) => now(f, 0);
  try {
    const open = await findWays(ask, 192, "t", { have, avoid: [], shut: () => false });
    assert.deepEqual([open.list.length, open.silent, small, areas.length], [1, 7, 14, 1]);
    const closed = await findWays(ask, 192, "t", { have, avoid: [], shut: shutThere });
    assert.equal(closed.list.length, 1);
    // Round a closure a way that is closed too is no help.
    assert.equal((await findWays(ask, 192, "t", { have, avoid: [[52.15, -1]], shut: shutThere })).list.length, 0);
  } finally {
    globalThis.setTimeout = now;
  }
});

test("routes are planned for noon on a weekday, never in London's weekend limit", async () => {
  const { nextNoon } = await import("../functions/api/map.ts");
  const from = Date.parse("2027-01-01T00:00:00Z");
  for (let h = 0; h < 24 * 14; h++) {
    const now = from + h * 3_600_000;
    const day = new Date(`${nextNoon(now)}Z`);
    assert.ok(![0, 6].includes(day.getUTCDay()) && day.getTime() - now > 23 * 3_600_000 && day.getTime() - now < 5 * 86_400_000);
  }
  // Friday noon used to give Sunday, when the planner kept no rule at all.
  assert.equal(nextNoon(Date.parse("2027-01-01T12:30:00Z")), "2027-01-04T12:00:00");
});

test("a way spoilt by one bridge gets just that bridge shut, and a permit lets night-only ways in, last in the list", async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const way = (lon, seconds, why) => ({ line: [[52, -1], [52.1, lon], [52.2, lon], [52.3, -1]], cuts: [], bad: why ? [[1, 2]] : [], why: why ? [why] : [], metres: 1, seconds, feet: 16, inches: 0 });
  const have = way(-1, 600);
  const night = { text: "18 t, 12-7am", night: true };
  const weight = { text: "7.5 t", night: false };
  const asked = [];
  const ask = async (kind, avoid) => {
    asked.push([kind, avoid]);
    if (kind === "more") return [have, way(-1.1, 650, weight)];
    return kind === "mend" ? [way(-1.2, 700, night)] : kind === "round" && avoid ? [way(-0.8, 800)] : [];
  };
  const withPermit = await findWays(ask, 192, "t", { have, avoid: [], shut: () => false, permit: true });
  const mend = asked.find(([kind]) => kind === "mend");
  assert.equal(mend[1].length, 1);
  assert.deepEqual(withPermit.list.map((w) => w.seconds), [800, 700]);
  const without = await findWays(ask, 192, "t", { have, avoid: [], shut: () => false });
  assert.deepEqual(without.list.map((w) => w.seconds), [800]);
  assert.ok(without.left.some((t) => t.startsWith("18 t")) && without.left.some((t) => t.startsWith("7.5 t")));
});

test("a tap means the nearest road, both carriageways, far out only a main road, and never one under a low bridge", async () => {
  const { tapSpots, tapWay } = await import("../src/lib/cab/tap-way.ts");
  const road = (lon, more = {}) => ({ line: [[52, lon], [52.02, lon]], name: "", oneWay: false, main: false, limit: null, ...more });
  const north = road(-1, { main: true, oneWay: true, name: "A10" });
  const south = { ...north, line: [[52.02, -1.0003], [52, -1.0003]] };
  const lane = road(-0.9995);
  const at = [52.01, -0.9996];
  // Close in the lane is meant, far out the main road with its two sides.
  assert.deepEqual(tapSpots(at, [north, south, lane], 192, 1).spots.map((p) => p[1]), [-0.9995]);
  assert.deepEqual(tapSpots(at, [north, south, lane], 192, 40).spots.map((p) => p[1]), [-1, -1.0003]);
  assert.equal(tapSpots([52.01, -0.9], [north], 192, 1).spots.length, 0);
  const under = road(-1, { name: "Station Road", limit: { text: "", low: 183, line: [] } });
  const low = tapSpots([52.01, -1], [under], 192, 1);
  assert.ok(!low.spots.length && low.low.name === "Station Road");
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const place = (lat, lon) => ({ name: "x", lat, lon });
  const r = await tapWay({ from: place(52, -1), to: place(52.1, -1), vias: [] }, [], [52.01, -1], 1, 192, "t", async () => null);
  assert.match(r.problem, /^Point 1 does not work: there is no road here/);
});

test("a slip at the end of a drawn line is told with its place", async () => {
  const { useWay } = await import("../src/lib/cab/draw-way.ts");
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const place = (lat, lon) => ({ name: "x", lat, lon });
  const r = await useWay({ from: place(53, -1), to: place(53.1, -1), vias: [] }, { line: [[53, -1], [53.1, -1]], cuts: [], bad: [] }, [[53.01, -1], [53.02, -1]], 10, 192, "t", async () => null);
  assert.ok(r.at && /no road under your line/.test(r.problem));
});

test("a side street touched by a slip is left out, a loop to another road and a street that was meant stay", async () => {
  const { withoutSlips } = await import("../src/lib/cab/trace.ts");
  const main = { name: "A406", main: true };
  const lane = { name: "Regents Avenue", main: false };
  const east = (a, b, y = 0) => Array.from({ length: Math.round((b - a) / 50) + 1 }, (_, i) => [a + i * 50, y]);
  // Along the main road, up a side street and back, and on.
  const up = [[500, 50], [500, 100], [500, 150], [500, 100], [500, 50], [500, 0]];
  const path = [...east(0, 500), ...up, ...east(550, 1000)];
  const roads = path.slice(1).map((p, i) => (p[1] || path[i][1] ? lane : main));
  const r = withoutSlips(path, roads);
  assert.ok(r.path.every((p) => p[1] === 0) && r.roads.length === r.path.length - 1);
  assert.deepEqual(r.left, ["Regents Avenue"]);
  // A loop that ends on a road across the first one.
  const loop = [[550, 0], [600, 50], [600, 100], [550, 130], [500, 100], [500, 50], [500, 0]];
  const turned = [...east(0, 500), ...loop, ...Array.from({ length: 10 }, (_, i) => [500, -50 * (i + 1)])];
  const ramp = { name: "", main: false };
  const was = turned.slice(1).map((_, i) => (i >= 10 && i < 17 ? ramp : main));
  assert.equal(withoutSlips(turned, was).path.length, turned.length);
  // The end in a side street: short was a slip, long was meant.
  const tail = (m) => { const p = [...east(0, 1000), ...Array.from({ length: m / 50 }, (_, i) => [1000, 50 * (i + 1)])]; return withoutSlips(p, p.slice(1).map((q) => (q[1] ? lane : main))).path.length - 21; };
  assert.deepEqual([tail(200), tail(500)], [0, 10]);
});
