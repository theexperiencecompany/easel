import assert from "node:assert/strict";
import { test } from "node:test";
import { lookedAt, newsOf } from "../src/news.ts";

test("what was saved or added since it was looked at is news, and at first nothing is", () => {
  assert.deepEqual(newsOf({ a: 5, b: 7 }, null), []);
  assert.deepEqual(newsOf({ a: 5, b: 7, c: 0 }, { a: 5, b: 6 }), ["b", "c"]);
  assert.deepEqual(newsOf({}, { gone: 3 }), []);
});

test("a design was looked at when it was big enough and mostly in sight", () => {
  const frames = new Map([["near", { x: 0, y: 0, width: 400, height: 600, unit: 1 }], ["far", { x: 5000, y: 0, width: 400, height: 600, unit: 1 }], ["long", { x: 500, y: 0, width: 400, height: 9000, unit: 1 }]]);
  const names = [...frames.keys()], view = { width: 1200, height: 800 };
  assert.deepEqual(lookedAt(names, frames, { x: 0, y: 0, zoom: 1 }, view), ["near", "long"]);
  // Zoomed out they are all there, and nobody can read them.
  assert.deepEqual(lookedAt(names, frames, { x: 0, y: 0, zoom: 0.2 }, view), []);
  // Half of it has gone out at the left.
  assert.deepEqual(lookedAt(names, frames, { x: -260, y: 0, zoom: 1 }, view), ["long"]);
});
