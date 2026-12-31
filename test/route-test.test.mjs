import test from "node:test";
import assert from "node:assert/strict";
import { CASES, HEIGHTS_M, distanceTo, onRequestGet } from "../functions/api/route-test.ts";

const store = () => {
  const kept = {};
  return { get: async (k) => (kept[k] ? JSON.parse(kept[k]) : null), put: async (k, v) => void (kept[k] = v) };
};

test("distance to a line", () => {
  assert.equal(distanceTo([52, -1], [[52, -1.01], [52, -0.99]]), 0);
  assert.ok(Math.abs(distanceTo([52.01, -1], [[52, -1.01], [52, -0.99]]) - 1113) < 2);
});

test("fixed routes, kept answer, key never shown", async () => {
  const real = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return Response.json({ routes: [{ summary: { lengthInMeters: 1 }, legs: [{ points: [{ latitude: 52.531, longitude: -1.403 }] }] }] });
  };
  try {
    assert.equal((await onRequestGet({ env: { TRAILERS: store() } })).status, 503);
    const env = { TOMTOM_KEY: "sekret", TRAILERS: store() };
    const first = await (await onRequestGet({ env })).text();
    assert.equal(urls.length, CASES.length * HEIGHTS_M.length);
    assert.ok(urls.every((u) => u.includes("travelMode=truck") && u.includes("key=sekret")));
    assert.ok(!first.includes("sekret"));
    assert.equal(JSON.parse(first).results[0].metresFromBridge, 0);
    assert.equal(await (await onRequestGet({ env })).text(), first);
    assert.equal(urls.length, CASES.length * HEIGHTS_M.length);
  } finally {
    globalThis.fetch = real;
  }
});
