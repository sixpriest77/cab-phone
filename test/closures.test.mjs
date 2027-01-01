import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { onRequest } from "../functions/api/map.ts";
import { avoidPoints, boxesFor, forTrip, fromDetails, hoursText, onRoute, tilesFor } from "../src/lib/cab/closures.ts";
import { tripWindowOn } from "../src/lib/cab/route.ts";
import { backwards, samePlan } from "../src/lib/cab/truck-map.ts";

// Made-up places: a road straight north, 0.1 degree = 11 km.
const route = [[52, -1.005], [52.05, -1.005], [52.1, -1.005]];
const inc = (line, more = {}) => ({ kind: "CLOSED", road: "M1", line, live: false, ...more });
const H = 3_600_000;
const now = new Date(2027, 0, 7, 12, 0).getTime();
const night = { startMs: now + 10 * H, endMs: now + 15 * H, planned: true };
const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

test("only what lies along the route, in the driven direction, counts", () => {
  const along = [[52.02, -1.005], [52.03, -1.005]];
  assert.equal(onRoute(route, [inc(along)]).length, 1);
  assert.equal(onRoute(route, [inc([...along].reverse())]).length, 0, "other carriageway");
  assert.equal(onRoute(route, [inc([[52.02, -1.01], [52.02, -1.0]])]).length, 0, "crossing road");
  assert.equal(onRoute(route, [inc([[52.02, -1.0046], [52.03, -1.0046]])]).length, 0, "27 m beside it");
  assert.equal(onRoute(route, [inc([[52.02, -1.005], [52.0203, -1.005], [52.022, -1.003]])]).length, 0, "slip road leaving it");
});

test("a long closure that the route only partly uses is still found", () => {
  const [hit] = onRoute(route, [inc([[52.09, -1.005], [52.1, -1.005], [52.3, -1.005]])]);
  assert.ok(Math.abs(hit.from - 10_019) < 60 && Math.abs(hit.to - 11_132) < 60);
});

test("the hours of the trip decide", () => {
  const [hit] = onRoute(route, [inc([[52.02, -1.005], [52.03, -1.005]])]);
  const on = (more) => forTrip([{ ...hit, ...more }], night, now).length;
  assert.equal(on({ startMs: night.startMs + H, endMs: night.startMs + 3 * H }), 1);
  assert.equal(on({ startMs: night.endMs + H, endMs: night.endMs + 3 * H }), 0);
  assert.equal(on({ startMs: now - H, endMs: night.startMs - H }), 0);
  assert.equal(on({ startMs: now - H }), 1, "closed with no end");
  assert.equal(on({ kind: "ACCIDENT", live: true }), 0, "an accident now says nothing about tonight");
  assert.equal(forTrip([hit, { ...hit, live: true }], { startMs: now, endMs: now + 4 * H, planned: false }, now).length, 1, "same thing twice");
});

test("the chosen day is used, across midnight too", () => {
  const trip = { on: true, from: "22:00", to: "03:00" };
  const w = tripWindowOn(trip, "2027-01-09", now);
  assert.equal(w.startMs, new Date(2027, 0, 9, 22).getTime());
  assert.equal(w.endMs, new Date(2027, 0, 10, 3).getTime());
  assert.equal(tripWindowOn(trip, "2026-12-01", now).startMs, new Date(2027, 0, 7, 22).getTime());
  assert.equal(tripWindowOn({ ...trip, on: false }, "2027-01-09", now).planned, false);
});

test("details are read, and a wrong answer is an error, not an empty road", () => {
  const body = { incidents: [{ geometry: { type: "LineString", coordinates: [[-1, 52], [-1, 52.1]] }, properties: { iconCategory: 8, startTime: "2027-01-07T22:00:00Z", endTime: "2027-01-08T05:30:00Z", roadNumbers: ["M1"] } }] };
  const [i] = fromDetails(body);
  assert.deepEqual([i.kind, i.road, i.line[0]], ["CLOSED", "M1", [52, -1]]);
  assert.equal(hoursText(i, now), "22:00 - 05:30");
  assert.throws(() => fromDetails({ error: "x" }));
});

test("boxes and tiles cover the whole line", () => {
  assert.deepEqual(boxesFor([[51.9, -0.5], [52.1, 0.1]]).sort(), ["51,-1", "52,-1", "52,0"]);
  assert.ok(tilesFor(route).every((t) => /^11\/\d+\/\d+$/.test(t)));
});

test("going round: places on the closure, never more than there is room for, dropped on the way back", () => {
  const closed = onRoute(route, [inc([[52.02, -1.005], [52.06, -1.005]]), inc([[52.08, -1.005], [52.09, -1.005]])]);
  const pts = avoidPoints({ line: route }, closed, 10);
  assert.ok(pts.length >= 2 && pts.length <= 10 && pts.every(([lat]) => lat > 52.02 && lat < 52.09));
  assert.equal(avoidPoints({ line: route }, closed, 0).length, 0);
  const plan = { from: { name: "a", at: [52, -1] }, to: { name: "b", at: [52.1, -1] }, vias: [], avoid: pts };
  assert.equal(samePlan(plan, { ...plan, avoid: undefined }), false);
  assert.ok(!backwards(plan).avoid?.length);
});

test("closures need the team code and a British box; the route keeps off the given places", async () => {
  const send = (path, init = {}, code = "team") => onRequest({ env: { TEAM_CODE: "team", TOMTOM_KEY: "secret-key" }, request: new Request(`https://app/api/map/${path}`, { ...init, headers: { "x-team-code": code } }) });
  const asked = [];
  globalThis.fetch = async (u, init) => (asked.push([String(u), init]), Response.json({ incidents: [], routes: [] }));
  assert.equal((await send("closures/52,-1", {}, "wrong")).status, 401);
  assert.equal((await send("live/11/1017/676", {}, "wrong")).status, 401);
  assert.equal((await send("closures/40,-1")).status, 400);
  assert.equal(asked.length, 0);
  const ok = await send("closures/52,-1");
  assert.equal(ok.status, 200);
  assert.match(asked[0][0], /bbox=-1,52,0,53&/);
  await send("route", { method: "POST", body: JSON.stringify({ points: [[52, -1], [52.1, -1]], feet: 16, inches: 0, avoid: [[52.05, -1]] }) });
  assert.equal(asked[1][1].method, "POST");
  assert.equal(JSON.parse(asked[1][1].body).avoidAreas.rectangles.length, 1);
  const many = Array(11).fill([52.05, -1]);
  assert.equal((await send("route", { method: "POST", body: JSON.stringify({ points: [[52, -1], [52.1, -1]], feet: 16, inches: 0, avoid: many }) })).status, 400);
});
