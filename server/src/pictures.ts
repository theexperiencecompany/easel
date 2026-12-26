import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Hub } from "./events.ts";
import { type Project, pictureFile, readCanvas, UserError } from "./projects.ts";

export const RENDERER = "renderer";
export const COVER = "cover";
const COVER_SIZE = { width: 1280, height: 800 };
const TIMEOUT_MS = 40_000;

type Job = { id: string; project: Project; frame: string; finish(error: string | null): void };

/** Asks the app's hidden page for pictures, one at a time so the Mac stays responsive. */
export class Pictures {
  readonly #hub: Hub;
  readonly #queue: Job[] = [];
  #current: Job | null = null;

  constructor(hub: Hub) {
    this.#hub = hub;
  }

  /** Takes one picture. Resolves with the design's error, or null when it drew fine. Asking twice for a waiting picture takes it once. */
  take(project: Project, frame: string): Promise<string | null> {
    if (!this.#hub.has(RENDERER)) throw new UserError(503, "The Easel app is not running, and it takes the pictures");
    const waiting = this.#queue.find((job) => job.project.id === project.id && job.frame === frame);
    return new Promise((resolve) => {
      if (waiting) {
        const { finish } = waiting;
        waiting.finish = (error) => { finish(error); resolve(error); };
        return;
      }
      this.#queue.push({ id: randomUUID(), project, frame, finish: resolve });
      this.#next();
    });
  }

  finished(id: string, error: string | null) {
    if (this.#current?.id !== id) return;
    this.#current.finish(error);
    this.#current = null;
    this.#next();
  }

  /** The renderer went away: nothing will answer what is waiting. */
  stopped() {
    if (this.#hub.has(RENDERER)) return;
    for (const job of [this.#current, ...this.#queue.splice(0)]) job?.finish("The Easel app closed before it took this picture");
    this.#current = null;
  }

  #next() {
    if (this.#current) return;
    const job = this.#queue.shift();
    if (!job) return;
    this.#current = job;
    const file = pictureFile(job.project, job.frame);
    mkdirSync(path.dirname(file), { recursive: true });
    const cover = job.frame === COVER;
    const { width, height, theme } = cover ? { ...COVER_SIZE, theme: "dark" } : (readCanvas(job.project).frames[job.frame] ?? { width: 0, height: 0, theme: "dark" });
    const url = cover ? `/canvas/${job.project.id}?cover` : `/frame/${job.project.id}/${job.frame}?theme=${theme}`;
    this.#hub.send(RENDERER, { job: job.id, url, width, height, path: file });
    setTimeout(() => this.finished(job.id, `No picture after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS);
  }
}
