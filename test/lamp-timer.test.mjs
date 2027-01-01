import assert from "node:assert/strict";
import { test } from "node:test";
import { TIMER_OFF, cleanTimer, nextSwitches, planBody, sunOn } from "../src/lib/cab/lamp-timer.ts";

const hinckley = { lat: 52.5, lon: -1.4 };
const at = (...a) => new Date(...a).getTime();
const utc = (ms) => new Date(ms).toISOString().slice(11, 16);
const near = (ms, hhmm, min = 4) => {
  const [h, m] = hhmm.split(":").map(Number);
  const got = new Date(ms).getUTCHours() * 60 + new Date(ms).getUTCMinutes();
  assert.ok(Math.abs(got - (h * 60 + m)) <= min, `${utc(ms)} is not near ${hhmm}`);
};

test("sunrise and sunset agree with Greenwich's known times", () => {
  const g = { lat: 51.48, lon: 0 };
  const winter = sunOn(2026, 11, 21, g);
  near(winter.rise, "08:04");
  near(winter.set, "15:53");
  const summer = sunOn(2026, 5, 21, g);
  near(summer.rise, "03:43");
  near(summer.set, "20:21");
  assert.equal(sunOn(2026, 5, 21, { lat: 80, lon: 0 }), null);
});

test("a week of switches, in order, never ending with the light on", () => {
  const t = { ...TIMER_OFF, on: "time", off: "time" };
  for (const h of [3, 12, 20]) {
    const now = at(2027, 0, 4, h, 30);
    const { ledPlan, now: lit } = JSON.parse(planBody(t, null, now));
    assert.ok(ledPlan.length <= 14 && ledPlan.length >= 13, String(ledPlan.length));
    assert.equal(ledPlan.at(-1)[1], 0);
    assert.ok(ledPlan.every(([s], i) => s >= 1 && s <= 7 * 86400 && (!i || s > ledPlan[i - 1][0])));
    assert.ok(ledPlan.every(([, on], i) => !i || on !== ledPlan[i - 1][1]));
    assert.equal(lit, h === 12 ? 0 : 1);
  }
  assert.deepEqual(JSON.parse(planBody(t, null, at(2027, 0, 4, 12, 30))).ledPlan[0], [5.5 * 3600, 1]);
});

test("only on, only off, and the same time for both", () => {
  const now = at(2027, 0, 4, 12, 0);
  assert.ok(JSON.parse(planBody({ ...TIMER_OFF, on: "time" }, null, now)).ledPlan.every(([, on]) => on === 1));
  assert.equal(JSON.parse(planBody({ ...TIMER_OFF, off: "time" }, null, now)).now, 0);
  const same = JSON.parse(planBody({ ...TIMER_OFF, on: "time", off: "time", onAt: "06:00" }, null, now));
  assert.deepEqual(same.ledPlan.slice(0, 2).map(([, on]) => on), [1, 0]);
  assert.equal(same.now, 0);
});

test("the sun needs a place, and nothing is guessed without one", () => {
  const t = { ...TIMER_OFF, on: "sun", off: "sun" };
  const now = at(2027, 0, 4, 12, 0);
  assert.equal(planBody(t, null, now), "");
  assert.deepEqual(nextSwitches(t, null, now), { on: undefined, off: undefined });
  const next = nextSwitches(t, hinckley, now);
  near(next.on, "16:04");
  near(next.off, "08:16");
  assert.equal(planBody(TIMER_OFF, hinckley, now), "");
});

test("what is stored badly becomes no timer", () => {
  assert.deepEqual(cleanTimer(undefined), TIMER_OFF);
  assert.deepEqual(cleanTimer({ on: "x", onAt: "25:00", off: "sun", offAt: 7 }), { ...TIMER_OFF, off: "sun" });
});
