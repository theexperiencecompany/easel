import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Hub } from "./events.ts";
import { type Frame, type Project, pictureFile, readCanvas, UserError } from "./projects.ts";
import { GALLERY, galleryItems, type Workspaces } from "./workspace.ts";

export const RENDERER = "renderer";
const NEVER_CAME_BACK = "It never finished drawing";
export const COVER = "cover";
const COVER_FRAME: Frame = { width: 1280, height: 800, theme: "dark" };
const TIMEOUT_MS = 15_000;
/** Components never need long. One that hangs stops all others until it is given up. */
const COMPONENTS_TIMEOUT_MS = 5000;
/** Components drawn at once. More gain little: by then most of the time is drawing them. */
const TOGETHER = 16;
/** One job is drawn while the next one loads. */
const AT_ONCE = 2;

type Wanted = { project: Project; frame: string; settings: Frame };
type Job = { id: string; startedAt: number; /** When it was ready to send, after the server's own share. */ sentAt: number; workedOnFrom: number; wanted: Wanted[]; png: boolean; broken: Results; /** The picture page it was sent to. */ page: number };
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
  readonly #onThrough: (project: Project) => void;
  /** Pictures an agent is waiting for. They go first. */
  #asked: (Wanted & { finish: (error: string | null) => void })[] = [];
  /** Frames the person is looking at, nearest first, by project. Replaced whenever they move. */
  readonly #seen = new Map<string, { project: Project; frames: string[]; png: boolean }>();
  #running: Job[] = [];
  /** Counts the picture pages that connected. The newest one gets the work. */
  #page = 0;
  /** The page is about to start over, and takes no new work. */
  #isLeaving = process.env.EASEL_PICTURES === "off";
  /** Frames whose batch never came back. Each is drawn by itself, to find the one that is to blame. */
  readonly #suspects = new Set<string>();

  constructor(hub: Hub, workspaces: Workspaces, isOld: IsOld, onTaken: Taken, onThrough: (project: Project) => void) {
    this.#onThrough = onThrough;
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
    const job = this.#running.find((candidate) => candidate.id === id);
    if (!job) return;
    this.#running = this.#running.filter((other) => other !== job);
    if (this.#retryAlone(job, results)) return this.#next();
    const failed = job.wanted.filter(({ frame }) => "error" in (results[frame] ?? { error: "" })).length;
    console.log(`${job.wanted[0]?.project.slug}/${job.wanted[0]?.frame}: ${job.wanted.length} in ${Date.now() - job.startedAt} ms, ${job.sentAt - job.startedAt} of it here${failed ? `, ${failed} failed` : ""}`);
    for (const { project, frame } of job.wanted) {
      this.#suspects.delete(`${project.id}/${frame}`);
      const result = results[frame] ?? { error: "The renderer did not answer for this one" };
      const error = "error" in result ? result.error : null;
      try {
        this.#onTaken(project, frame, result, job.png);
      } catch (error) {
        // Such as a project whose folder is gone. The others still get their pictures.
        console.error(frame, error);
      }
      for (const { finish } of this.#asked.filter((asked) => asked.project.id === project.id && asked.frame === frame)) finish(error);
      this.#asked = this.#asked.filter((asked) => asked.project.id !== project.id || asked.frame !== frame);
    }
    const seen = job.wanted[0] && this.#seen.get(job.wanted[0].project.id);
    if (seen?.frames.length === 0 && this.#running.length === 0) {
      this.#seen.delete(seen.project.id);
      this.#onThrough(seen.project);
    }
    this.#next();
  }

  /** A component can loop for ever and take its whole batch with it. True when the batch is drawn again, one by one. */
  #retryAlone(job: Job, results: Results): boolean {
    const lost = job.wanted.length > 1 && job.wanted.every(({ frame }) => { const result = results[frame]; return result && "error" in result && result.error.startsWith(NEVER_CAME_BACK); });
    if (!lost) return false;
    for (const { project, frame } of job.wanted) this.#suspects.add(`${project.id}/${frame}`);
    const seen = job.wanted[0] && this.#seen.get(job.wanted[0].project.id);
    seen?.frames.unshift(...job.wanted.map(({ frame }) => frame));
    console.log(`${job.wanted[0]?.project.slug}/${job.wanted[0]?.frame}: ${job.wanted.length} never came back, drawing each alone`);
    return true;
  }

  /** The renderer went away: nothing will answer what is waiting. */
  stopped(page: number) {
    // The page was restarted because it hung, or the app closed. Either way what it was drawing did not finish.
    // A new page is often there before the old one's end is noticed, so what counts is whose work it was.
    const lost = this.#running.filter((job) => job.page === page);
    this.#running = this.#running.filter((job) => job.page !== page);
    for (const job of lost) this.#lost(job);
    if (this.#hub.has(RENDERER)) return this.#next();
    // What was asked for and what the person is looking at stays, for when it is back.
    for (const { finish } of this.#asked.splice(0)) finish("The Easel app closed before it took this picture");
  }

  /** The page has drawn enough and starts over in a new process, to give its memory back. */
  leaving() {
    this.#isLeaving = true;
  }

  /** A picture page connected. Returns its number, for when it goes. */
  started(): number {
    this.#page++;
    this.#isLeaving = false;
    this.#next();
    return this.#page;
  }

  #lost(job: Job) {
    this.#running.push(job);
    this.#fail(job, NEVER_CAME_BACK);
  }

  #next() {
    if (this.#isLeaving || this.#running.length >= AT_ONCE || !this.#hub.has(RENDERER)) return;
    const waiting = this.#asked.filter((each) => !this.#isRunning(each.project, each.frame));
    const suspect = waiting.find((each) => this.#suspects.has(`${each.project.id}/${each.frame}`));
    const asked = suspect ? [suspect] : together(waiting);
    const seen = asked ? null : this.#nextSeen();
    const wanted = asked ?? seen?.wanted;
    if (!wanted) return;
    // Agents look at the PNG. For the canvas the smaller ones do, and they are four times quicker to write.
    const job: Job = { id: randomUUID(), startedAt: Date.now(), sentAt: 0, workedOnFrom: Date.now(), wanted, png: seen?.png ?? true, broken: {}, page: this.#page };
    this.#running.push(job);
    this.#start(job).catch((error: unknown) => this.#fail(job, error instanceof Error ? error.message : String(error)));
    this.#next();
  }

  /** Gives a job up when it takes too long. The clock runs from when the page can work on it, not while it waits behind another. */
  #watch(job: Job) {
    const limit = job.wanted[0]?.settings.component ? COMPONENTS_TIMEOUT_MS : TIMEOUT_MS;
    const check = () => {
      if (!this.#running.includes(job)) return;
      if (this.#running[0] !== job) job.workedOnFrom = Date.now();
      if (Date.now() - job.workedOnFrom >= limit) return this.#fail(job, `${NEVER_CAME_BACK}, after ${limit / 1000} s`);
      setTimeout(check, 250).unref();
    };
    check();
  }

  /** Whether everything asked for is done. */
  get isIdle(): boolean {
    return this.#running.length === 0 && this.#asked.length === 0 && this.#seen.size === 0;
  }

  #isRunning = (project: Project, frame: string) => this.#running.some(({ wanted }) => wanted.some((other) => other.project.id === project.id && other.frame === frame));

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
      const alone = (frame: string) => this.#suspects.has(`${seen.project.id}/${frame}`);
      for (const each of together(ahead, Number.POSITIVE_INFINITY) ?? []) if (wanted.length < (wanted[0] && alone(wanted[0].frame) ? 1 : TOGETHER) && !(wanted.length > 0 && alone(each.frame)) && !this.#isRunning(seen.project, each.frame) && this.#isOld(seen.project, each.frame, seen.png)) wanted.push(each);
      const considered = new Set(wanted.length > 0 ? wanted.map(({ frame }) => frame) : (together(ahead, Number.POSITIVE_INFINITY) ?? ahead).map(({ frame }) => frame));
      seen.frames = seen.frames.filter((frame) => !considered.has(frame) && frames[frame]);
      if (wanted.length > 0) return { wanted, png: seen.png };
      if (seen.frames.length > 0) return this.#nextSeen();
      // Still in the list until the last job is back, which is when the page hears about it.
      if (this.#running.length === 0) {
        this.#seen.delete(id);
        this.#onThrough(seen.project);
      }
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
    const drawn = await galleryItems(workspace, job.wanted.flatMap(({ frame: name, settings: { component } }) => (component ? [{ frame: name, component }] : [])));
    // One component that is gone must not take the others with it.
    const broken: Results = Object.fromEntries(drawn.flatMap((item) => ("error" in item ? [[item.frame, { error: item.error ?? "" }]] : [])));
    const items = drawn.flatMap((item) => ("error" in item ? [] : [{ ...item, path: pictureFile(project, item.frame) }]));
    if (drawn.length > 0 && items.length === 0) return this.finished(job.id, broken);
    job.broken = broken;
    const needs = await workspace.still.needs(job.wanted.flatMap(({ settings: { component } }) => (component ? [path.join(project.root, component.file)] : [])));
    const url = frame === COVER ? `/canvas/${project.id}?cover` : `/frame/${project.id}/${settings.component ? GALLERY : frame}?theme=${settings.theme}&still`;
    job.sentAt = job.workedOnFrom = Date.now();
    this.#hub.send(RENDERER, { job: job.id, url, frame, width: settings.width, height: settings.height, path: file, items: settings.component ? items : null, needs, png: job.png });
    this.#watch(job);
  }

  /** The renderer's answer, with what was never sent added. */
  answered(id: string, results: Results) {
    this.finished(id, { ...results, ...this.#running.find((job) => job.id === id)?.broken });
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
