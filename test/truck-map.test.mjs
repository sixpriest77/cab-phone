import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { onRequest } from "../functions/api/map.ts";
import { backwards, insertAt, limitOn, loadRoutes, storeRoutes, thin, tooLowFor, turnsBack } from "../src/lib/cab/truck-map.ts";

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

test("a route is asked for with the trailer height rounded up, and the key stays out of the answer", async () => {
  const asked = [];
  globalThis.fetch = async (u) => (asked.push(String(u)), Response.json(answer));
  const res = await draw({ points: ends, feet: 13, inches: 10 });
  const text = await res.text();
  assert.match(asked[0], /travelMode=truck&vehicleHeight=4\.22&/);
  assert.ok(!text.includes("secret-key"));
  const r = JSON.parse(text);
  assert.deepEqual([r.cuts, r.bad, r.feet, r.inches], [[2], [[2, 3]], 13, 10]);
});

test("a missing or impossible height, or a place abroad, is refused", async () => {
  globalThis.fetch = () => assert.fail("asked TomTom");
  for (const body of [{ points: ends }, { points: ends, feet: 12, inches: 0 }, { points: [[52, -1], [48.8, 2.3]], feet: 16, inches: 0 }, { points: [[52, -1]], feet: 16, inches: 0 }])
    assert.equal((await draw(body)).status, 400);
});

test("too many requests a second: waits and asks again", async () => {
  let n = 0;
  globalThis.fetch = async () => (n++ ? Response.json(answer) : Response.json({}, { status: 429 }));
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

test("a pulled point goes in driving order", () => {
  assert.equal(insertAt([52.01, -1], drawn), 0);
  assert.equal(insertAt([52.05, -1], drawn), 1);
  assert.equal(insertAt([52.09, -0.96], drawn), 2);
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

test("the reason for a red part comes from its own road, not the one beside it", () => {
  const at = (lon) => [[51.54, lon], [51.545, lon]];
  const roads = [{ limit: "7.5 t", line: at(-0.2001) }, { limit: "18 t, 12-7am", line: at(-0.2) }, { limit: "15'9\" bridge", line: [[51.542, -0.205], [51.542, -0.195]] }];
  assert.equal(limitOn(at(-0.20001), roads), "18 t, 12-7am");
  assert.equal(limitOn(at(-0.21), roads), "");
});
