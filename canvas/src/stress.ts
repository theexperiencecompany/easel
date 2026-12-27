import type { Camera, Rect, View } from "./layout.ts";
import { fit, zoomAt } from "./layout.ts";
import { log } from "./log.ts";

type Stage = { bounds: Rect; view: View; move(camera: Camera, isFrame?: boolean): void; forget(): void; isBusy(): boolean; takeLongest(): number };
type Scene = { name: string; seconds: number; cold?: boolean; camera(at: number, stage: Stage): Camera };

const whole = ({ bounds, view }: Stage) => fit(bounds, view, 40);
const middle = ({ view }: Stage) => ({ x: view.width / 2, y: view.height / 2 });
/** 0 to 1 and back, `times` times. */
const wave = (at: number, times: number) => (1 - Math.cos(at * times * Math.PI * 2)) / 2;

/** What is hardest for the canvas. All of it starts with every design on screen. */
const SCENES: Scene[] = [
  { name: "zoom from everything to one design and back, 3 times", seconds: 6, camera: (at, stage) => zoomAt(whole(stage), middle(stage), (1 / whole(stage).zoom) ** wave(at, 3)) },
  { name: "pinch to and fro with everything in view", seconds: 4, camera: (at, stage) => zoomAt(whole(stage), middle(stage), 0.7 + wave(at, 6) * 1.6) },
  { name: "circle with everything in view", seconds: 4, camera: (at, stage) => { const camera = whole(stage); return { ...camera, x: camera.x + Math.cos(at * 25) * 260, y: camera.y + Math.sin(at * 25) * 200 }; } },
  { name: "flick across at a third of full size", seconds: 4, camera: (at, stage) => { const camera = zoomAt(whole(stage), middle(stage), 0.33 / whole(stage).zoom); return { ...camera, x: camera.x - wave(at, 1) * stage.bounds.width * 0.25, y: camera.y - wave(at, 2) * stage.view.height }; } },
  { name: "the same zoom with no picture loaded yet", seconds: 6, cold: true, camera: (at, stage) => zoomAt(whole(stage), middle(stage), (1 / whole(stage).zoom) ** wave(at, 3)) },
];

/** Drives the camera through the hard scenes and logs how each one ran. Moves every frame, as a trackpad does. */
export async function stress(stage: Stage, only = "") {
  stage.move(whole(stage));
  stage.forget();
  const from = performance.now();
  do await new Promise(requestAnimationFrame); while (stage.isBusy());
  log(`stress, everything in view with no picture loaded yet: complete after ${Math.round(performance.now() - from)} ms`);
  for (const { name, seconds, cold, camera } of SCENES.filter((scene) => scene.name.includes(only))) {
    if (cold) stage.forget();
    stage.move(camera(0, stage));
    if (!cold) await new Promise((resolve) => setTimeout(resolve, 1500));
    const times: number[] = [];
    stage.takeLongest();
    await new Promise<void>((resolve) => {
      let start = 0;
      let last = 0;
      const step = (now: number) => {
        start ||= now;
        if (last) times.push(now - last);
        last = now;
        const at = (now - start) / (seconds * 1000);
        if (at >= 1) return resolve();
        stage.move(camera(at, stage), true);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const sorted = times.toSorted((a, b) => a - b);
    const share = (part: number) => (sorted[Math.floor(sorted.length * part)] ?? 0).toFixed(1);
    const median = sorted[sorted.length >> 1] ?? 0;
    const total = times.reduce((sum, time) => sum + time, 0);
    log(`stress, ${name}: ${Math.round((times.length * 1000) / total)} fps, median ${share(0.5)} ms, slowest 1% ${share(0.99)} ms, worst ${share(0.9999)} ms, ${times.filter((time) => time > median * 1.5).length} of ${times.length} frames missed, longest painting ${stage.takeLongest().toFixed(1)} ms`);
  }
  log("stress, done");
}
