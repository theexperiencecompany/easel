import assert from "node:assert/strict";
import { test } from "node:test";
import { type Canvas, chooseLive, fit, type Frame, layout, zoomAt } from "../src/layout.ts";
import { sizeFor } from "../src/pictures.ts";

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
    columns: Array.from({ length: pick(6) }, (_c, c) => Array.from({ length: 1 + pick(4) }, (_f, f) => {
      const name = `s${s}c${c}f${f}`;
      frames[name] = { width: 100 + pick(1400), height: pick(2) ? null : 50 + pick(1500), theme: "dark" };
      if (pick(2)) measured[name] = 10 + pick(3000);
      return name;
    })),
  }));
  return { canvas: { id: "x", title: "x", api: "sample", sections, frames, pictures: {}, missing: {}, waiting: false, comments: [] }, measured };
}

test("frames never overlap, and every frame is placed", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const { canvas, measured } = randomCanvas(seed);
    const rects = [...layout(canvas, measured).frames.values()];
    assert.equal(rects.length, Object.keys(canvas.frames).length);
    for (const [index, a] of rects.entries()) {
      for (const b of rects.slice(index + 1)) {
        const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        assert.ok(apart, `seed ${seed}: ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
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

test("only a few designs run however many are on screen, and none when zoomed far out", () => {
  const frames = new Map(Array.from({ length: 400 }, (_, i) => [`f${i}`, { x: (i % 20) * 200, y: Math.floor(i / 20) * 200, width: 180, height: 180 }]));
  const view = { width: 1600, height: 1000 };
  assert.equal(chooseLive(frames, { x: 0, y: 0, zoom: 1 }, view).length, 3);
  assert.deepEqual(chooseLive(frames, fit({ x: 0, y: 0, width: 4000, height: 4000 }, view, 80), view), []);
});

test("the picture size follows the zoom", () => {
  assert.deepEqual([0.1, 0.4, 0.9, 2].map(sizeFor), [0, 1, 2, 3]);
});
