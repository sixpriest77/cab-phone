import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/truck.ts";
import { applyChanges } from "../src/lib/cab/shared.ts";
import { settle } from "../src/lib/cab/truck.ts";
import { EMPTY_LOG, cleanLog, putUnit, setTruckHeight, unitOf } from "../src/lib/cab/shift-log.ts";

test("the server gives one truck's height, and never a registration", async () => {
  const kept = new Map();
  const env = { TEAM_CODE: "abc", TRAILERS: { get: async (k) => JSON.parse(kept.get(k) ?? "null"), put: async (k, v) => void kept.set(k, v) } };
  const ask = async (body, code = "ABC", method = "POST") => {
    const r = await onRequest({ request: new Request("http://x/api/truck", { method, headers: { "x-team-code": code }, body: method === "POST" ? JSON.stringify(body) : undefined }), env });
    return { status: r.status, text: await r.text() };
  };
  assert.equal((await ask({ reg: "AB12CDE" }, "no")).status, 401);
  assert.equal((await ask(null, "abc", "GET")).status, 405);
  assert.equal((await ask({})).status, 400);
  assert.equal((await ask({ reg: "AB12CDE", feet: 9, inches: 3 })).status, 400);
  assert.equal((await ask({ reg: "AB12CDE", feet: 13 })).status, 400);
  assert.deepEqual(JSON.parse((await ask({ reg: "AB12CDE" })).text), { row: null });
  const set = await ask({ reg: "ab12 cde", feet: 13, inches: 4, name: "Colo" });
  // Another driver, typed another way.
  const got = await ask({ reg: "AB12CDE" }, "abc");
  const row = JSON.parse(got.text).row;
  assert.deepEqual([row.feet, row.inches], [13, 4]);
  const all = JSON.stringify([...kept]) + set.text + got.text;
  assert.ok(!/AB12|CDE|Colo/i.test(all.replace(/[0-9a-f]{64}/g, "")) && kept.size === 1);
  assert.match([...kept.keys()][0], /^truck:[0-9a-f]{64}$/);
  assert.equal(JSON.parse((await ask({ reg: "AB12CDE", feet: 13, inches: 6 })).text).row.inches, 6);
  assert.equal(kept.size, 1);
});

test("the newer height holds, and a lost one goes up again", () => {
  const row = { feet: 13, inches: 4, at: 1000 };
  assert.equal(settle(undefined, row, 2000), "take");
  assert.equal(settle({ feet: 13, inches: 1, at: 500 }, row, 2000), "take");
  // The server's copy lags behind this phone's own change.
  assert.equal(settle({ feet: 13, inches: 1, at: 1500 }, row, 2000), "");
  assert.equal(settle({ feet: 13, inches: 1, at: 1500 }, null, 2000), "");
  assert.equal(settle({ feet: 13, inches: 1, at: 1500 }, null, 1e6), "send");
  assert.equal(settle(undefined, null, 2000), "");
});

test("the height stays with its truck when the service form is saved and the app reopens", () => {
  let log = putUnit(EMPTY_LOG, { reg: "AB12CDE", checked: null, due: null, temp: false });
  log = setTruckHeight(log, "AB12CDE", { feet: 13, inches: 4, at: 5, hot: true });
  log = putUnit(log, { reg: "AB12CDE", checked: 7, due: null, temp: false });
  log = cleanLog(JSON.parse(JSON.stringify(log)));
  assert.deepEqual(unitOf(log, "AB12CDE").h, { feet: 13, inches: 4, at: 5, hot: true });
  assert.equal(cleanLog({ units: [{ reg: "AB12CDE", h: { feet: 9, inches: 4 } }] }).units[0].h, undefined);
});

test("a truck may be lower than 13 feet, a trailer on the shared list may not", () => {
  const list = {};
  applyChanges(list, [{ id: "1818", feet: 12, inches: 10 }], "x", 1);
  assert.deepEqual(list, {});
  assert.equal(cleanLog({ units: [{ reg: "AB12CDE", h: { feet: 12, inches: 10, at: 1 } }] }).units[0].h.feet, 12);
});
