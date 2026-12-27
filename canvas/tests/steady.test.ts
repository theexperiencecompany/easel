import assert from "node:assert/strict";
import { test } from "node:test";
import { Rhythm, Steady } from "../src/steady.ts";

/** Reports of an even movement, each heard of a little later than it happened, and the steps the frames make of them. */
function steps(frame: number, delay: (n: number) => number): number[] {
  const steady = new Steady(1);
  const reports = Array.from({ length: 240 }, (_, n) => ({ at: 100 + n * 8, heard: 100 + n * 8 + delay(n) }));
  const shown: number[] = [];
  for (let now = 100; now < 100 + 239 * 8; now += frame) {
    while (reports[0] && reports[0].heard <= now) steady.add((reports.shift() as { at: number }).at, [8]);
    shown.push(steady.read(now).values[0] as number);
  }
  return shown.slice(6).map((value, index, all) => value - (all[index - 1] ?? value)).slice(1);
}

for (const [display, frame] of [["120 Hz", 1000 / 120], ["60 Hz", 1000 / 60], ["50 Hz", 20]] as const) test(`an even hand is an even movement at ${display}`, () => {
  for (const step of steps(frame, (n) => (n * 7) % 6)) assert.ok(Math.abs(step - frame) < frame * 0.12, `${step} px in a frame of ${frame} ms`);
});

test("nothing is lost: it ends where the hand did", () => {
  const steady = new Steady(2);
  for (let n = 0; n < 30; n++) steady.add(1000 + n * 8, [3, -2]);
  assert.deepEqual(steady.read(2000), { values: [90, -60], isOver: true });
  steady.add(5000, [10, 0]);
  assert.deepEqual(steady.read(5100).values, [100, -60]);
});

test("after a pause it does not jump", () => {
  const steady = new Steady(1);
  steady.add(1000, [50]);
  steady.read(1100);
  steady.add(3000, [8]);
  assert.ok((steady.read(3001).values[0] as number) <= 58 && (steady.read(3001).values[0] as number) >= 50);
});

test("a wobbling clock becomes the display's even one, and a missed frame counts as two", () => {
  const rhythm = new Rhythm();
  const every = 1000 / 120;
  const wobble = [0, 3, -4, 2, -3, 4, -1, 0, 3, -2];
  const times = Array.from({ length: 100 }, (_, n) => rhythm.tick(1000 + n * every + (wobble[n % 10] as number), 120));
  for (const [n, time] of times.entries()) if (n > 40) assert.ok(Math.abs(time - (times[n - 1] as number) - every) < 0.6);
  const next = rhythm.tick(1000 + 102 * every, 120);
  assert.ok(Math.abs(next - (times.at(-1) as number) - 3 * every) < 0.8);
});
