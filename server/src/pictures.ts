import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Hub } from "./events.ts";
import { type Frame, type Project, pictureFile, readCanvas, UserError } from "./projects.ts";
import { GALLERY, galleryJob, type Workspaces } from "./workspace.ts";

export const RENDERER = "renderer";
export const COVER = "cover";
const COVER_FRAME: Frame = { width: 1280, height: 800, theme: "dark" };
const TIMEOUT_MS = 40_000;

type Job = { id: string; project: Project; frame: string; finish: ((error: string | null) => void)[] };
type Taken = (project: Project, frame: string, error: string | null) => void;

/** Asks the app's hidden page for pictures, one at a time so the Mac stays responsive. */
export class Pictures {
  readonly #hub: Hub;
  readonly #workspaces: Workspaces;
  readonly #onTaken: Taken;
  /** Pictures an agent is waiting for. They go first. */
  readonly #asked: Job[] = [];
  /** Frames the person is looking at, nearest first, by project. Replaced whenever they move. */
  readonly #seen = new Map<string, { project: Project; frames: string[] }>();
  #current: Job | null = null;

  constructor(hub: Hub, workspaces: Workspaces, onTaken: Taken) {
    this.#hub = hub;
    this.#workspaces = workspaces;
    this.#onTaken = onTaken;
  }

  /** Takes one picture. Resolves with the design's error, or null when it drew fine. */
  take(project: Project, frame: string): Promise<string | null> {
    if (!this.#hub.has(RENDERER)) throw new UserError(503, "The Easel app is not running, and it takes the pictures");
    return new Promise((resolve) => {
      const waiting = this.#asked.find((job) => job.project.id === project.id && job.frame === frame);
      if (waiting) return void waiting.finish.push(resolve);
      this.#asked.push({ id: randomUUID(), project, frame, finish: [resolve] });
      this.#next();
    });
  }

  /** What the person sees without a picture. */
  want(project: Project, frames: string[]) {
    if (frames.length === 0) this.#seen.delete(project.id);
    else this.#seen.set(project.id, { project, frames });
    this.#next();
  }

  finished(id: string, error: string | null) {
    const job = this.#current;
    if (job?.id !== id) return;
    this.#current = null;
    this.#onTaken(job.project, job.frame, error);
    for (const finish of job.finish) finish(error);
    this.#next();
  }

  /** The renderer went away: nothing will answer what is waiting. */
  stopped() {
    if (this.#hub.has(RENDERER)) return;
    for (const job of [this.#current, ...this.#asked.splice(0)]) for (const finish of job?.finish ?? []) finish("The Easel app closed before it took this picture");
    this.#seen.clear();
    this.#current = null;
  }

  #next() {
    if (this.#current || !this.#hub.has(RENDERER)) return;
    const job = this.#asked.shift() ?? this.#nextSeen();
    if (!job) return;
    this.#current = job;
    this.#start(job).catch((error: unknown) => this.finished(job.id, error instanceof Error ? error.message : String(error)));
  }

  #nextSeen(): Job | null {
    for (const [id, { project, frames }] of this.#seen) {
      const frame = frames.shift();
      if (frame) return { id: randomUUID(), project, frame, finish: [] };
      this.#seen.delete(id);
    }
    return null;
  }

  async #start({ id, project, frame }: Job) {
    const file = pictureFile(project, frame);
    mkdirSync(path.dirname(file), { recursive: true });
    const settings = frame === COVER ? COVER_FRAME : readCanvas(project).frames[frame];
    if (!settings) return this.finished(id, `No frame ${frame}`);
    const { width, height, theme } = settings;
    const gallery = frame === COVER ? null : await galleryJob(this.#workspaces.open(project.root), frame, settings);
    const page = gallery ? GALLERY : frame;
    const url = frame === COVER ? `/canvas/${project.id}?cover` : `/frame/${project.id}/${page}?theme=${theme}`;
    this.#hub.send(RENDERER, { job: id, url, width, height, path: file, gallery });
    setTimeout(() => this.finished(id, `No picture after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS).unref();
  }
}
