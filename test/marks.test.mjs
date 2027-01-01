import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/marks.ts";
import { MARK_TEXT, MAX_MARKS, allMarks, applyMarks, goodMark, markText, marksOn, unsent } from "../src/lib/cab/marks.ts";

const mark = (id, more = {}) => ({ id, at: [51.79, -0.13], kind: "Tree", text: "left side", road: "A414", t: 0, made: 5, ...more });

test("the shared warnings need the team code, and keep only what makes sense", async () => {
  const kept = new Map();
  const env = { TEAM_CODE: "abc", TRAILERS: { get: async (k) => JSON.parse(kept.get(k) ?? "null"), put: async (k, v) => void kept.set(k, v) } };
  const ask = (code, changes) => onRequest({ request: new Request("http://x/api/marks", { method: changes ? "POST" : "GET", headers: { "x-team-code": code }, body: changes ? JSON.stringify({ changes }) : undefined }), env });
  assert.equal((await ask("no")).status, 401);
  const { list } = await (await ask("ABC", [mark("aaaaaa"), mark("bbbbbb", { at: [10, 10] }), mark("cccccc", { kind: "Joke" }), { id: "../x" }, null])).json();
  assert.deepEqual(Object.keys(list), ["aaaaaa"]);
  assert.ok(list.aaaaaa.t > 0);
  assert.deepEqual((await (await ask("abc")).json()).list, list);
  // Nothing else in the storage is touched: the trailer list lies in the same one.
  assert.deepEqual([...kept.keys()], ["marks"]);
  const long = goodMark(mark("dddddd", { text: `<b>${"x".repeat(200)}\n` }));
  assert.ok(long.text.length <= MARK_TEXT && !/[<>\n]/.test(long.text));
});

test("a deleted warning stays deleted, a lost one is sent again, and a full list says so", () => {
  const list = {};
  applyMarks(list, [mark("aaaaaa")], 100);
  applyMarks(list, [mark("aaaaaa", { gone: true })], 200);
  applyMarks(list, [mark("aaaaaa", { text: "again" })], 300);
  assert.ok(list.aaaaaa.gone);
  assert.deepEqual(allMarks(list, {}), []);
  // Taken once (t set), then written over by another phone: missing from the list.
  const mine = { bbbbbb: mark("bbbbbb", { t: 150 }) };
  assert.equal(unsent(mine, list).length, 1);
  assert.equal(allMarks(list, mine).length, 1);
  // Changed by another driver after that: theirs holds.
  assert.equal(unsent(mine, { bbbbbb: mark("bbbbbb", { t: 400 }) }).length, 0);
  const many = Object.fromEntries(Array.from({ length: MAX_MARKS }, (_, i) => [`m${100000 + i}`, mark(`m${100000 + i}`, { t: 1 })]));
  assert.ok(applyMarks(many, [mark("zzzzzz")], 9).full && !many.zzzzzz);
  applyMarks(list, [], 200 + 91 * 86_400_000);
  assert.ok(!list.aaaaaa);
});

test("a warning counts on the way it is on, either side of a wide road, in driving order", () => {
  const line = [[51.7, -0.1], [51.75, -0.1], [51.8, -0.1]];
  const hits = marksOn(line, [mark("farther", { at: [51.79, -0.1] }), mark("nearer", { at: [51.71, -0.1003] }), mark("beside", { at: [51.73, -0.102] })]);
  assert.deepEqual(hits.map((h) => h.id), ["nearer", "farther"]);
  assert.equal(markText(hits[1]), "Tree: left side. A414, after 6 mi.");
  assert.equal(markText(mark("aaaaaa", { text: "" })), "Tree. A414.");
});
