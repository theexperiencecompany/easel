import { useEffect, useRef } from "react";
import { log } from "./log.ts";

const BARS = 90;
const BAR_WIDTH = 2;
const HEIGHT = 20;
/** The tallest bar. Anything slower is as bad as this. */
const TALLEST_MS = 33;
const REST_MS = 250;
/** Screens differ: a frame is late when it took this much longer than most did. */
const LATE = 1.5;
const WORTH_LOGGING = 30;
const WORTH_SHOWING = 10;

type Report = { fps: number; worst: number; missed: number; frames: number };
declare global {
  interface Window {
    /** How smooth the last movement was. */
    easelFrames?: () => Report;
  }
}

/** Called for each step of the camera. */
let wake = () => {};
export const cameraMoved = () => wake();

/** How smooth the canvas is while it moves: frames a second, the slowest frame, and a bar for each. It sleeps when nothing moves. */
export function FrameMeter() {
  const surface = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const context = surface.current?.getContext("2d");
    if (!context || !surface.current || !text.current) return;
    const label = text.current;
    surface.current.width = BARS * BAR_WIDTH * devicePixelRatio;
    surface.current.height = HEIGHT * devicePixelRatio;
    context.scale(devicePixelRatio, devicePixelRatio);
    let times: number[] = [];
    let last = 0;
    let movedAt = 0;
    let running = 0;

    const usual = () => times.toSorted((a, b) => a - b)[times.length >> 1] ?? 0;
    const report = (): Report => {
      const total = times.reduce((sum, time) => sum + time, 0);
      return { fps: total ? Math.round((times.length * 1000) / total) : 0, worst: Math.round(Math.max(0, ...times) * 10) / 10, missed: times.filter((time) => time > usual() * LATE).length, frames: times.length };
    };
    const show = () => {
      const { fps, worst } = report();
      const normal = usual();
      label.textContent = `${fps} fps, slowest ${worst} ms`;
      context.clearRect(0, 0, BARS * BAR_WIDTH, HEIGHT);
      for (const [index, time] of times.slice(-BARS).entries()) {
        const height = Math.max(1, (Math.min(time, TALLEST_MS) / TALLEST_MS) * HEIGHT);
        context.fillStyle = time > normal * 2.5 ? "#ff6b60" : time > normal * LATE ? "#f0a04b" : "#5fd27f";
        context.fillRect(index * BAR_WIDTH, HEIGHT - height, BAR_WIDTH - 0.5, height);
      }
    };
    const tick = (now: number) => {
      if (last) times.push(now - last);
      last = now;
      if (now - movedAt > REST_MS) {
        running = 0;
        // The frames after the last movement say nothing about it.
        let resting = REST_MS;
        while (resting > 0 && times.length > 1) resting -= times.pop() ?? 0;
        // A single jump is not a movement.
        if (times.length < WORTH_SHOWING) return;
        const { fps, worst, missed, frames } = report();
        if (frames >= WORTH_LOGGING) log(`moved at ${fps} fps, slowest frame ${worst} ms, ${missed} of ${frames} frames missed`);
        return show();
      }
      // Nothing is shown before it stands still: drawing this bar took a fifth of the frames it was there to count.
      running = requestAnimationFrame(tick);
    };
    wake = () => {
      movedAt = performance.now();
      if (running) return;
      times = [];
      last = 0;
      running = requestAnimationFrame(tick);
    };
    window.easelFrames = report;
    return () => { cancelAnimationFrame(running); wake = () => {}; };
  }, []);

  return (
    <div className="meter">
      <canvas ref={surface} style={{ width: BARS * BAR_WIDTH, height: HEIGHT }} />
      <span ref={text}>Move the canvas to measure it</span>
    </div>
  );
}
