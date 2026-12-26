import { useEffect, useRef } from "react";
import { log } from "./log.ts";

const BARS = 90;
const BAR_WIDTH = 2;
const HEIGHT = 20;
/** The tallest bar. Anything slower is as bad as this. */
const TALLEST_MS = 33;
const REST_MS = 250;
const SMOOTH_MS = 12;
const WORTH_LOGGING = 30;
const WORTH_SHOWING = 10;

type Report = { fps: number; worst: number; over12ms: number; frames: number };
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

    const report = (): Report => {
      const total = times.reduce((sum, time) => sum + time, 0);
      return { fps: total ? Math.round((times.length * 1000) / total) : 0, worst: Math.round(Math.max(0, ...times) * 10) / 10, over12ms: times.filter((time) => time > SMOOTH_MS).length, frames: times.length };
    };
    const show = () => {
      const { fps, worst } = report();
      label.textContent = `${fps} fps, slowest ${worst} ms`;
      context.clearRect(0, 0, BARS * BAR_WIDTH, HEIGHT);
      for (const [index, time] of times.slice(-BARS).entries()) {
        const height = Math.max(1, (Math.min(time, TALLEST_MS) / TALLEST_MS) * HEIGHT);
        context.fillStyle = time > SMOOTH_MS * 1.5 ? "#ff6b60" : time > SMOOTH_MS ? "#f0a04b" : "#5fd27f";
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
        const { fps, worst, over12ms, frames } = report();
        if (frames >= WORTH_LOGGING) log(`moved at ${fps} fps, slowest frame ${worst} ms, ${over12ms} of ${frames} frames over ${SMOOTH_MS} ms`);
        return show();
      }
      if (times.length >= WORTH_SHOWING && times.length % 12 === 0) show();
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
