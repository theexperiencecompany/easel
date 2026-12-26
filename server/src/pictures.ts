import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Hub } from "./events.ts";
import { type Frame, type Project, pictureFile, readCanvas, UserError } from "./projects.ts";
import { GALLERY, galleryItem, type Workspaces } from "./workspace.ts";

export const RENDERER = "renderer";
export const COVER = "cover";
const COVER_FRAME: Frame = { width: 1280, height: 800, theme: "dark" };
const TIMEOUT_MS = 40_000;
/** Components drawn at once. More gain little: by then most of the time is drawing them. */
const TOGETHER = 16;

type Wanted = { project: Project; frame: string; settings: Frame };
type Job = { id: string; startedAt: number; wanted: Wanted[]; png: boolean };
export type Result = { height: number } | { error: string };
type Results = Record<string, Result>;
type Taken = (project: Project, frame: string, result: Result, png: boolean) => void;
/** Whether a frame still needs a picture. A page may ask for one that was taken while it asked. */
type IsOld = (project: Project, frame: string, png: boolean) => boolean;

/** Asks the app's hidden page for pictures, one job at a time so the Mac stays responsive. */
export class Pictures {
  readonly #hub: Hub;
  readonly #workspaces: Workspaces;
  readonly #isOld: IsOld;
  readonly #onTaken: Taken;
  /** Pictures an agent is waiting for. They go first. */
  #asked: (Wanted & { finish: (error: string | null) => void })[] = [];
  /** Frames the person is looking at, nearest first, by project. Replaced whenever they move. */
  readonly #seen = new Map<string, { project: Project; frames: string[]; png: boolean }>();
  #current: Job | null = null;

  constructor(hub: Hub, workspaces: Workspaces, isOld: IsOld, onTaken: Taken) {
    this.#hub = hub;
    this.#workspaces = workspaces;
    this.#isOld = isOld;
    this.#onTaken = onTaken;
  }

  /** Takes one picture. Resolves with the design's error, or null when it drew fine. */
  take(project: Project, frame: string): Promise<string | null> {
    if (!this.#hub.has(RENDERER)) throw new UserError(503, "The Easel app is not running, and it takes the pictures");
    const settings = frame === COVER ? COVER_FRAME : readCanvas(project).frames[frame];
    if (!settings) throw new UserError(404, `No frame ${frame}`);
    return new Promise((resolve) => {
      this.#asked.push({ project, frame, settings, finish: resolve });
      // Agents ask for many at once, and those can be drawn together.
      queueMicrotask(() => this.#next());
    });
  }

  /** What the person sees without a good picture. `png` when they are close enough to need the sharpest one. */
  want(project: Project, frames: string[], png: boolean) {
    if (frames.length === 0) this.#seen.delete(project.id);
    else this.#seen.set(project.id, { project, frames, png });
    this.#next();
  }

  finished(id: string, results: Results) {
    const job = this.#current;
    if (job?.id !== id) return;
    this.#current = null;
    const failed = job.wanted.filter(({ frame }) => "error" in (results[frame] ?? { error: "" })).length;
    console.log(`${job.wanted[0]?.project.slug}/${job.wanted[0]?.frame}: ${job.wanted.length} in ${Date.now() - job.startedAt} ms${failed ? `, ${failed} failed` : ""}`);
    for (const { project, frame } of job.wanted) {
      const result = results[frame] ?? { error: "The renderer did not answer for this one" };
      const error = "error" in result ? result.error : null;
      this.#onTaken(project, frame, result, job.png);
      for (const { finish } of this.#asked.filter((asked) => asked.project.id === project.id && asked.frame === frame)) finish(error);
      this.#asked = this.#asked.filter((asked) => asked.project.id !== project.id || asked.frame !== frame);
    }
    this.#next();
  }

  /** The renderer went away: nothing will answer what is waiting. */
  stopped() {
    if (this.#hub.has(RENDERER)) return;
    for (const { finish } of this.#asked.splice(0)) finish("The Easel app closed before it took this picture");
    this.#seen.clear();
    this.#current = null;
  }

  #next() {
    if (this.#current || !this.#hub.has(RENDERER)) return;
    const asked = together(this.#asked);
    const seen = asked ? null : this.#nextSeen();
    const wanted = asked ?? seen?.wanted;
    if (!wanted) return;
    // Agents look at the PNG. For the canvas the smaller ones do, and they are four times quicker to write.
    const job: Job = { id: randomUUID(), startedAt: Date.now(), wanted, png: seen?.png ?? true };
    this.#current = job;
    this.#start(job).catch((error: unknown) => this.#fail(job, error instanceof Error ? error.message : String(error)));
  }

  #fail = (job: Job, text: string) => this.finished(job.id, Object.fromEntries(job.wanted.map(({ frame }) => [frame, { error: text }])));

  #nextSeen(): { wanted: Wanted[]; png: boolean } | null {
    for (const [id, seen] of this.#seen) {
      const { frames } = readCanvas(seen.project);
      const wanted: Wanted[] = [];
      // Looks a little ahead for components of the same width, which can share a page.
      const ahead = seen.frames.slice(0, TOGETHER * 6).flatMap((frame) => {
        const settings = frames[frame];
        return settings ? [{ project: seen.project, frame, settings }] : [];
      });
      for (const each of together(ahead, Number.POSITIVE_INFINITY) ?? []) if (wanted.length < TOGETHER && this.#isOld(seen.project, each.frame, seen.png)) wanted.push(each);
      const considered = new Set(wanted.length > 0 ? wanted.map(({ frame }) => frame) : (together(ahead, Number.POSITIVE_INFINITY) ?? ahead).map(({ frame }) => frame));
      seen.frames = seen.frames.filter((frame) => !considered.has(frame) && frames[frame]);
      if (wanted.length > 0) return { wanted, png: seen.png };
      if (seen.frames.length === 0) this.#seen.delete(id);
      else return this.#nextSeen();
    }
    return null;
  }

  async #start(job: Job) {
    const [first] = job.wanted;
    if (!first) return;
    const { project, frame, settings } = first;
    const file = pictureFile(project, frame);
    mkdirSync(path.dirname(file), { recursive: true });
    const workspace = this.#workspaces.open(project.root);
    const items = [];
    const results: Results = {};
    if (settings.component) {
      for (const each of job.wanted) {
        // One component that is gone must not take the others with it.
        const item = await galleryItem(workspace, each.frame, each.settings).catch((error: unknown) => { results[each.frame] = { error: error instanceof Error ? error.message : String(error) }; return null; });
        if (item) items.push({ ...item, path: pictureFile(each.project, each.frame) });
      }
      if (items.length === 0) return this.finished(job.id, results);
      this.#broken.set(job.id, results);
    }
    const url = frame === COVER ? `/canvas/${project.id}?cover` : `/frame/${project.id}/${settings.component ? GALLERY : frame}?theme=${settings.theme}`;
    this.#hub.send(RENDERER, { job: job.id, url, frame, width: settings.width, height: settings.height, path: file, items: settings.component ? items : null, png: job.png });
    setTimeout(() => this.#fail(job, `No picture after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS).unref();
  }

  /** Frames of a job that could not even be sent. */
  readonly #broken = new Map<string, Results>();

  /** The renderer's answer, with what was never sent added. */
  answered(id: string, results: Results) {
    const broken = this.#broken.get(id);
    this.#broken.delete(id);
    this.finished(id, { ...results, ...broken });
  }
}

/** The first, and those after it that can be drawn in the same page. */
function together<T extends Wanted>(from: T[], most = TOGETHER): T[] | null {
  const [first] = from;
  if (!first) return null;
  if (!first.settings.component) return [first];
  const { width, height, theme } = first.settings;
  const found: T[] = [];
  const names = new Set<string>();
  for (const each of from) {
    if (found.length === most) break;
    const { settings, project, frame } = each;
    if (!settings.component || project.id !== first.project.id || settings.width !== width || settings.height !== height || settings.theme !== theme || names.has(frame)) continue;
    names.add(frame);
    found.push(each);
  }
  // A fixed height is a window of its own.
  return height === null ? found : [first];
}
