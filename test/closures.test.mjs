import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { roadsFrom } from "../functions/api/map.ts";
import { check, onRequest } from "../functions/api/nh.ts";
import { daysOf, forTrip, fromNh, fromTfl, hoursText, nextTime, onRoute, tripFrom } from "../src/lib/cab/closures.ts";
import { roadNames, roadRows, watchLines, watchReport, watchVerdict } from "../src/lib/cab/watch.ts";

// Made-up places: a road straight north, 0.1 degree = 11 km.
const route = [[52, -1.005], [52.05, -1.005], [52.1, -1.005]];
let n = 0;
const inc = (line, more = {}) => ({ id: `i${n++}`, kind: "CLOSED", road: "M1", place: "", text: "", src: "NH", line, ...more });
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
  assert.equal(onRoute(route, [inc([[52.02, -1.005], [52.023, -1.005], [52.03, -1.002]], { slip: true })]).length, 0, "a shut exit the route passes");
  assert.equal(onRoute(route, [inc([[52.03, -1.005], [52.02, -1.005]], { both: true })]).length, 1, "both ways");
  assert.equal(onRoute(route, [inc([[52.02, -1.005]], { way: "n" })]).length, 1, "a spot, this way");
  assert.equal(onRoute(route, [inc([[52.02, -1.005]], { way: "s" })]).length, 0, "a spot, other way");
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
  assert.equal(on({ kind: "ACCIDENT" }), 0, "an accident now says nothing about tonight");
  assert.equal(forTrip([hit, { ...hit, id: "again" }], { startMs: now, endMs: now + 4 * H, planned: false }, now).length, 1, "same thing twice");
  const twice = forTrip([{ ...hit, startMs: now + 9 * H, endMs: now + 17 * H }, { ...hit, id: "b", startMs: now + 10 * H, endMs: now + 18 * H }], night, now);
  assert.deepEqual(twice.map((h) => [h.startMs, h.endMs]), [[now + 9 * H, now + 18 * H]]);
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

// The shape of the National Highways contract, with made-up content.
const nhRecord = (more = {}, lanes = "0", pos = "52.02 -1.005 52.03 -1.005") => ({
  sitRoadOrCarriagewayOrLaneManagement: {
    idG: "x1",
    source: { sourceIdentification: "roadworks" },
    validity: { validityStatus: "planned", validityTimeSpecification: { overallStartTime: "2027-01-07T22:00:00Z", overallEndTime: "2027-01-08T05:30:00Z" } },
    cause: { causeType: "roadMaintenance" },
    generalPublicComment: [{ comment: "M9 northbound J2 to J4 closed" }],
    roadOrCarriagewayOrLaneManagementType: { value: "other" },
    locationReference: {
      locLocationGroupByList: {
        locationContainedInGroup: [
          {
            locLinearLocation: {
              gmlLineString: { locGmlLineString: { posList: pos } },
              supplementaryPositionalDescription: {
                locationDescription: "M9 northbound between J2 and J4",
                carriageway: [{ carriagewayExtensionG: { impactOnCarriageway: { numberOfOperationalLanes: lanes } } }],
              },
            },
            locSingleRoadLinearLocation: { linearWithinLinearElement: [{ linearElement: { locLinearElementByCode: { roadName: "M9" } } }] },
          },
        ],
      },
    },
    ...more,
  },
});
const nh = (...records) => fromNh({ D2Payload: { situation: [{ situationRecord: records }] } });

test("a National Highways notice is read, and a wrong answer is an error, not an empty road", () => {
  const [i] = nh(nhRecord());
  assert.deepEqual([i.kind, i.road, i.place, i.line], ["CLOSED", "M9", "J2-J4", [[52.02, -1.005], [52.03, -1.005]]]);
  assert.equal(hoursText(i, now), "22:00 - 05:30");
  assert.equal(nh(nhRecord({}, "2"))[0].kind, "WORKS", "lanes still open");
  assert.equal(nh(nhRecord({ cause: { causeType: "accident" } }, "1"))[0].kind, "ACCIDENT");
  const months = { validity: { validityTimeSpecification: { overallStartTime: "2026-06-01T00:00:00Z", overallEndTime: "2027-06-01T00:00:00Z" } } };
  assert.equal(nh(nhRecord({ ...months, generalPublicComment: [{ comment: "lane 1 closure" }] }))[0].kind, "WORKS", "months of lane works");
  assert.equal(nh(nhRecord({ ...months, generalPublicComment: [{ comment: "carriageway closure, lane 1 and 2" }] }))[0].kind, "CLOSED");
  assert.equal(nh(nhRecord({ validity: { validityStatus: "suspended" } })).length, 0);
  assert.equal(nh(nhRecord({ generalPublicComment: [{ comment: "hardshoulder closure" }] }, "3")).length, 0);
  assert.equal(nh(nhRecord({}, "0", "52.02 x")).length, 0, "no usable position");
  for (const bad of [null, {}, { error: "x" }, []]) assert.throws(() => fromNh(bad));
  assert.deepEqual(fromNh({ D2Payload: {} }), []);
});

test("a live sign counts until it is withdrawn, whatever end it names, but not for a later trip", () => {
  const sign = nhRecord({ validity: { validityStatus: "active", validityTimeSpecification: { overallStartTime: new Date(now - 3 * H).toISOString(), overallEndTime: new Date(now - 2.75 * H).toISOString() } } });
  const hits = onRoute(route, fromNh({ D2Payload: { situation: [{ situationRecord: [sign] }] } }, true));
  const [hit] = forTrip(hits, { startMs: now, endMs: now + 4 * H, planned: false }, now);
  assert.deepEqual([hit.kind, hoursText(hit, now)], ["CLOSED", "now"]);
  assert.equal(forTrip(hits, night, now).length, 0);
});

test("TfL: shut both ways warns, one way is only shown", () => {
  const item = (directions) => ({ id: "T1", category: "Works", location: "[A40] WESTERN AVENUE (W5)", startDateTime: "2027-01-07T20:00:00Z", endDateTime: "2027-01-08T05:00:00Z", currentUpdate: "Closed for works", point: "[-1.005,52.02]", streets: [{ name: "[A40] WESTERN AVENUE", closure: "Closed", directions, segments: [{ lineString: "[[-1.005,52.02],[-1.005,52.03]]" }] }] });
  const [both] = fromTfl([item("Both directions")]);
  assert.deepEqual([both.kind, both.road, both.place, both.line[0]], ["CLOSED", "A40", "WESTERN AVENUE", [52.02, -1.005]]);
  assert.equal(fromTfl([item("One direction")])[0].kind, "LANES");
  assert.equal(fromTfl([{ ...item(""), streets: [] }])[0].line.length, 1);
  assert.throws(() => fromTfl({ message: "x" }));
});

test("a trip over midnight asks for both days", () => {
  const at = (h) => Date.UTC(2027, 0, 7, h);
  assert.deepEqual(daysOf({ startMs: at(22), endMs: at(29), planned: true }), ["2027-01-07", "2027-01-08"]);
  assert.deepEqual(daysOf({ startMs: at(8), endMs: at(12), planned: true }), ["2027-01-07"]);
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

const way = (id, feet = 16) => ({ id, plan: {}, drawn: { line: route, cuts: [], bad: [], roads: [{ road: "M1", from: 0 }], metres: 11_000, seconds: 900, feet, inches: 0, checked: feet * 12 } });
const shut = () => onRoute(route, [inc([[52.02, -1.005], [52.03, -1.005]], { road: "", startMs: night.startMs, endMs: night.startMs + 7 * H })]);
const all = { planned: false, live: false, london: false };
const fine = { checking: false, missing: all, at: now, fault: "" };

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

test("the phone's picture says where and when, one row for one notice, and never hides missing data", () => {
  const one = { id: "r", name: "x", pick: "b", choices: [way("b")] };
  const piece = (place, from) => ({ ...shut()[0], id: place, place, from });
  const hits = [piece("J9-J10", 16093), piece("between J10 and J11", 24140)];
  const rows = roadRows(watchReport(one, { b: hits }, null, false, now), fine);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.deepEqual([rows[0].road, rows[0].what, rows[0].when, rows[0].where], ["M1", "CLOSED", "22:00-05:00", "J9 to J10, J10 to J11 \u00b7 after 10 mi"]);
  const blind = roadRows(watchReport(one, {}, null, false, now), { ...fine, missing: { ...all, planned: true } });
  assert.deepEqual([blind[0].road, blind[0].hot], ["NO DATA", true]);
});

test("a spare drawn for a lower trailer is never offered, and an old route is not called clear", () => {
  const saved = { id: "r", name: "x", pick: "b", choices: [way("a", 13), way("b")] };
  const now16 = { feet: 16, inches: 0 };
  assert.equal(watchReport(saved, { b: shut() }, now16, false, now).allBlocked, true);
  const low = { ...saved, pick: "a" };
  const report = watchReport(low, {}, now16, false, now);
  assert.match(watchVerdict(low, report, { ...fine, fault: "lower" }, now16).head, /DRAWN FOR 13'0"/);
  for (const w of [{ ...fine, fault: "lower" }, { ...fine, missing: { ...all, planned: true } }]) {
    assert.equal(watchLines(report, w)[0].road, "NO");
    assert.notEqual(watchVerdict(low, report, w, now16).tone, "ok");
  }
});

test("a saved route under a sign of just the trailer's height is never called clear, nor offered as a spare", () => {
  const now16 = { feet: 16, inches: 0 };
  const low = way("a");
  low.drawn.low = { low: 192, road: "Upper Thames Street" };
  const never = way("c");
  delete never.drawn.checked;
  const saved = { id: "r", name: "x", pick: "b", choices: [low, never, way("b")] };
  assert.equal(watchReport(saved, { b: shut() }, now16, false, now).allBlocked, true);
  const mine = { ...saved, pick: "a" };
  const report = watchReport(mine, {}, now16, false, now);
  const w = { ...fine, fault: "low", low: low.drawn.low };
  assert.deepEqual([watchVerdict(mine, report, w, now16).tone, watchVerdict(mine, report, w, now16).head], ["hot", "LOW BRIDGE 16'0\" ON UPPER THAMES STREET"]);
  assert.equal(watchLines(report, w)[0].road, "LOW");
  assert.equal(watchVerdict(mine, report, { ...fine, fault: "unchecked" }, now16).tone, "hot");
});

test("what could not be read is named, and a known closure still shows", () => {
  const saved = { id: "r", name: "x", pick: "b", choices: [way("b")] };
  const gap = { ...fine, missing: { ...all, planned: true, london: true } };
  const hit = watchReport(saved, { b: shut() }, null, false, now);
  const v = watchVerdict(saved, hit, gap, null);
  assert.match(v.head, /M1 CLOSED/);
  assert.match(v.sub, /NOT checked: planned closures, London/);
  const none = watchReport(saved, {}, null, false, now);
  assert.equal(watchVerdict(saved, none, { ...fine, missing: { ...all, live: true } }, null).tone, "warn");
  assert.ok(watchLines(none, gap).some((l) => l.where === "LONDON NOT CHECKED"));
});

test("National Highways is asked by the server, with the key kept there", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const env = { TEAM_CODE: "team", NH_KEY: "secret-key" };
  const send = (path, code = "team", e = env) => onRequest({ env: e, request: new Request(`https://app/api/nh/${path}`, { headers: { "x-team-code": code } }) });
  const asked = [];
  let answer = () => Response.json({ D2Payload: {} }, { headers: { "x-next": "https://x/closures?pageCursor=77" } });
  globalThis.fetch = async (u, o) => (asked.push([new URL(u), o.headers]), answer());
  assert.equal((await send("unplanned", "wrong")).status, 401);
  assert.equal((await send("unplanned", "team", { TEAM_CODE: "team" })).status, 503);
  for (const path of ["planned/2027-13-45", "planned/1999-01-01", "other", "unplanned?page=a%26b"]) assert.equal((await send(path)).status, 400, path);
  assert.equal(asked.length, 0);
  const res = await send(`planned/${day}?page=5`);
  assert.deepEqual([res.status, res.headers.get("x-next-page"), await res.json()], [200, "77", { D2Payload: {} }]);
  const [url, headers] = asked[0];
  assert.equal(headers["Ocp-Apim-Subscription-Key"], "secret-key");
  assert.ok(!url.href.includes("secret-key"));
  assert.deepEqual(["closureType", "startDateTime", "endDateTime", "pageCursor"].map((k) => url.searchParams.get(k)), ["planned", `${day}T00:00:00`, `${day}T23:59:59`, "5"]);
  answer = () => new Response("no", { status: 429 });
  assert.equal((await send("unplanned")).status, 429);
  answer = () => new Response("no", { status: 401 });
  assert.deepEqual(await (await send("unplanned")).json(), { error: "bad-key" });
});

test("the setup check gives counts, never a key", async () => {
  globalThis.fetch = async () => Response.json({ D2Payload: { situation: [{ situationRecord: [nhRecord()] }] } });
  const env = { TEAM_CODE: "team", NH_KEY: "secret-key" };
  const live = await (await check(env, undefined, false)).json();
  assert.deepEqual([live.status, live.pieces, live.closed, live.roads], [200, 1, 1, ["M9"]]);
  assert.equal((await (await check(env, undefined, true)).json()).notices, 1);
  globalThis.fetch = async () => new Response("secret-key", { status: 401 });
  const bad = JSON.stringify(await (await check(env, undefined, false)).json());
  assert.match(bad, /bad-key/);
  assert.ok(!bad.includes("secret-key") && !bad.includes("team"));
});
