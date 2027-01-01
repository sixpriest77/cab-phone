import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { onRequest, roadsFrom } from "../functions/api/map.ts";
import { boxesFor, forTrip, fromDetails, hoursText, nextTime, onRoute, tilesFor, tripFrom } from "../src/lib/cab/closures.ts";
import { roadNames, watchLines, watchReport, watchVerdict } from "../src/lib/cab/watch.ts";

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

test("leaving tonight is still tonight once the trip has begun, and is over after it", () => {
  const leave = nextTime("22:00", now);
  assert.equal(leave, new Date(2027, 0, 7, 22).getTime());
  assert.equal(nextTime("06:00", now), new Date(2027, 0, 8, 6).getTime());
  const w = tripFrom(leave, 2 * 3600, now);
  assert.deepEqual([w.startMs, w.endMs], [leave, leave + 4 * H]);
  const later = leave + H;
  assert.deepEqual([tripFrom(leave, 7200, later).startMs, tripFrom(leave, 7200, later).endMs], [later, leave + 4 * H]);
  assert.equal(tripFrom(leave, 7200, leave + 5 * H).planned, false);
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
  assert.ok(tilesFor(route).every((t) => /^12\/\d+\/\d+$/.test(t)));
});

test("the roads of a route get their names", () => {
  const roads = roadsFrom([
    { routeOffsetInMeters: 0 },
    { routeOffsetInMeters: 500, roadNumbers: ["A406(N)"] },
    { routeOffsetInMeters: 6000, roadNumbers: ["E13", "M1"] },
    { routeOffsetInMeters: 9000, roadNumbers: ["M1"] },
    { routeOffsetInMeters: 120_000, roadNumbers: ["A4303"], exitNumber: "20" },
    { routeOffsetInMeters: 125_000, roadNumbers: ["A426"] },
    { routeOffsetInMeters: 125_100 },
    { routeOffsetInMeters: 125_200, roadNumbers: ["A1(M)"] },
  ]);
  assert.deepEqual(roadNames(roads, 140_000), ["A406", "M1 to J20", "A4303", "A1(M)"]);
});

const way = (id, feet = 16) => ({ id, plan: {}, drawn: { line: route, cuts: [], bad: [], roads: [{ road: "M1", from: 0 }], metres: 11_000, seconds: 900, feet, inches: 0 } });
const shut = () => onRoute(route, [inc([[52.02, -1.005], [52.03, -1.005]], { road: "", startMs: night.startMs, endMs: night.startMs + 7 * H })]);
const fine = { state: "ok", liveFailed: false, at: now, old: false };

test("a closure on the saved route warns, on the panel too, and names the spare that is open", () => {
  const saved = { id: "r", name: "x", pick: "b", choices: [way("a"), way("b")] };
  const report = watchReport(saved, { b: shut() }, { feet: 16, inches: 0 }, false, now);
  const v = watchVerdict(saved, report, fine, { feet: 16, inches: 0 });
  assert.deepEqual([v.tone, v.head], ["hot", "M1 CLOSED 22:00 - 05:00"]);
  assert.match(v.sub, /ROUTE 1 has no known closure/);
  assert.deepEqual(watchLines(report, fine).map((l) => `${l.road} ${l.text} ${l.where}`), ["M1 CLOSED 22:00-05:00", "USE SPARE ROUTE-1"]);
  const one = { ...saved, choices: [way("b")] };
  const lines = watchLines(watchReport(one, { b: shut() }, null, false, now), fine);
  assert.ok(lines.some((l) => l.road === "M1" && l.text === "CLOSED" && l.where === "22:00-05:00"), JSON.stringify(lines));
});

test("a spare drawn for a lower trailer is never offered, and an old route is not called clear", () => {
  const saved = { id: "r", name: "x", pick: "b", choices: [way("a", 13), way("b")] };
  const now16 = { feet: 16, inches: 0 };
  assert.equal(watchReport(saved, { b: shut() }, now16, false, now).allBlocked, true);
  const low = { ...saved, pick: "a" };
  const report = watchReport(low, {}, now16, false, now);
  assert.match(watchVerdict(low, report, { ...fine, old: true }, now16).head, /DRAWN FOR 13'0"/);
  for (const w of [{ ...fine, old: true }, { ...fine, state: "failed" }, { ...fine, state: "limit" }]) {
    assert.equal(watchLines(report, w)[0].road, "NO");
    assert.notEqual(watchVerdict(low, report, w, now16).tone, "ok");
  }
});

test("TomTom is asked for the planned closures once for all drivers", async () => {
  const kv = new Map();
  const store = {
    getWithMetadata: async (k) => (kv.has(k) ? { value: new Response(kv.get(k).v).body, metadata: kv.get(k).m } : { value: null, metadata: null }),
    put: async (k, v, o) => void kv.set(k, { v, m: o.metadata }),
  };
  const send = (path, code = "team") => onRequest({ env: { TEAM_CODE: "team", TOMTOM_KEY: "secret-key", TRAILERS: store }, request: new Request(`https://app/api/map/${path}`, { headers: { "x-team-code": code } }) });
  const asked = [];
  let answer = () => Response.json({ incidents: [] });
  globalThis.fetch = async (u) => (asked.push(String(u)), answer());
  for (const path of ["closures/52,-1", "live/12/2034/1350"]) assert.equal((await send(path, "wrong")).status, 401);
  assert.equal((await send("closures/40,-1")).status, 400);
  assert.equal(asked.length, 0);
  for (let i = 0; i < 5; i++) assert.deepEqual(await (await send("closures/52,-1")).json(), { incidents: [] });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /bbox=-1,52,0,53&/);
  // Thirteen hours later it is asked again; without an answer the old list serves, with its own time.
  const kept = kv.get("closures:52,-1");
  kept.m.at -= 13 * H;
  answer = () => new Response("no", { status: 503 });
  const old = await send("closures/52,-1");
  assert.deepEqual([old.status, Number(old.headers.get("x-checked-at")), asked.length], [200, kept.m.at, 2]);
  assert.equal((await send("closures/51,-1")).status, 502);
});
