import assert from "node:assert/strict";
import { test } from "node:test";
import { type Canvas, type Frame, layout, zoomAt } from "../src/layout.ts";
import { levelFor } from "../src/pictures.ts";

/** Repeatable random numbers, so a failure can be run again. */
function random(seed: number) {
  return (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
}

function randomCanvas(seed: number): { canvas: Canvas; measured: Record<string, number> } {
  const pick = random(seed);
  const frames: Record<string, Frame> = {};
  const measured: Record<string, number> = {};
  const sections = Array.from({ length: 1 + pick(4) }, (_s, s) => ({
    title: `S${s}`,
    ...(pick(2) && { group: `G${Math.floor(s / 2)}` }),
    columns: Array.from({ length: pick(6) }, (_c, c) => Array.from({ length: 1 + pick(4) }, (_f, f) => {
      const name = `s${s}c${c}f${f}`;
      frames[name] = { width: 100 + pick(1400), height: pick(2) ? null : 50 + pick(1500), theme: "dark" };
      if (pick(2)) measured[name] = 10 + pick(3000);
      return name;
    })),
  }));
  const names = Object.keys(frames);
  // Any links at all: circles, repeats, across sections.
  const links = Array.from({ length: names.length > 1 ? pick(8) : 0 }, () => ({ from: names[pick(names.length)] as string, to: names[pick(names.length)] as string }));
  return { canvas: { id: "x", links, title: "x", api: "sample", sections, frames, pictures: {}, stale: [], failed: {}, missing: {}, waiting: false, comments: [] }, measured };
}

function assertApart(rects: { x: number; y: number; width: number; height: number }[], seed: number) {
  for (const [index, a] of rects.entries()) {
    for (const b of rects.slice(index + 1)) {
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      assert.ok(apart, `seed ${seed}: ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
    }
  }
}

test("nothing overlaps, every frame is placed and stays inside its section's outline", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const { canvas, measured } = randomCanvas(seed);
    const { frames, boxes } = layout(canvas, measured);
    const rects = [...frames.values()];
    for (const [index, { columns }] of canvas.sections.entries()) {
      const box = boxes[index] as (typeof boxes)[number];
      for (const rect of columns.flat().map((name) => frames.get(name) as (typeof rects)[number])) assert.ok(rect.x > box.x && rect.y > box.y && rect.x + rect.width < box.x + box.width && rect.y + rect.height < box.y + box.height, `seed ${seed}: a frame leaves its box`);
    }
    assertApart(boxes, seed);
    assert.equal(rects.length, Object.keys(canvas.frames).length);
    assertApart(rects, seed);
  }
});

const step = (name: string) => ({ width: 200, height: 400, theme: "dark" as const, label: name });
function flow(links: [string, string][], names: string[]) {
  const { frames, arrows } = layout({ sections: [{ title: "Flow", columns: names.map((name) => [name]) }], frames: Object.fromEntries(names.map((name) => [name, step(name)])), links: links.map(([from, to]) => ({ from, to })), pictures: {} }, {});
  return { at: (name: string) => frames.get(name) as { x: number; y: number; width: number; height: number }, frames, arrows };
}

test("a flow runs left to right by who leads to whom, whatever order the frames were added in", () => {
  const { at, arrows } = flow([["login", "home"], ["home", "done"]], ["done", "home", "login"]);
  assert.ok(at("login").x < at("home").x && at("home").x < at("done").x);
  assert.equal(at("login").y, at("done").y);
  assert.deepEqual(arrows.map(({ points }) => points.length), [2, 2]);
});

test("branches stack in one column, and a way back does not push anything forward", () => {
  const { at } = flow([["login", "home"], ["login", "signup"], ["signup", "login"]], ["login", "home", "signup"]);
  assert.equal(at("home").x, at("signup").x);
  assert.ok(at("login").x < at("home").x);
});

test("arrows never run through a screen", () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  for (let seed = 1; seed <= 300; seed++) {
    const pick = random(seed);
    const links = Array.from({ length: 1 + pick(9) }, () => [names[pick(6)], names[pick(6)]] as [string, string]).filter(([from, to]) => from !== to);
    const { frames, arrows } = flow(links, names);
    for (const { points } of arrows) {
      for (const [index, from] of points.slice(0, -1).entries()) {
        const to = points[index + 1] as { x: number; y: number };
        for (const [name, { x, y, width, height }] of frames) {
          const crosses = Math.max(from.x, to.x) > x + 1 && Math.min(from.x, to.x) < x + width - 1 && Math.max(from.y, to.y) > y + 1 && Math.min(from.y, to.y) < y + height - 1;
          assert.ok(!crosses, `seed ${seed}: ${JSON.stringify(links)} an arrow crosses ${name}`);
        }
      }
    }
  }
});

test("zooming keeps the point under the pointer still", () => {
  const before = { x: -300, y: 120, zoom: 0.7 };
  const at = { x: 412, y: 88 };
  const after = zoomAt(before, at, 1.6);
  assert.ok(Math.abs((at.x - before.x) / before.zoom - (at.x - after.x) / after.zoom) < 1e-9);
  assert.ok(Math.abs((at.y - before.y) / before.zoom - (at.y - after.y) / after.zoom) < 1e-9);
});

test("the picture size follows the zoom", () => {
  assert.deepEqual([0.1, 0.3, 0.6, 1.2, 2].map(levelFor), [0, 1, 2, 3, 4]);
});
