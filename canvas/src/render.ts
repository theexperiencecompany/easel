import { log } from "./log.ts";
import { listen } from "./listen.ts";
import { onDesignMessage } from "./messages.ts";
import { takeCover } from "./cover.ts";
import { heldMemory, resizeView, restartPage, snapPieces } from "./native.ts";

type Item = { frame: string; path: string; url: string };
/** `items` are components drawn together in a gallery page. Otherwise the job is one design with a page of its own. */
type Job = { job: string; url: string; width: number; height: number | null; frame: string; path: string; items: Item[] | null; /** Every file the items are made of. */ needs: string[]; png: boolean };
type Gallery = { load(items: Item[]): Promise<boolean>; preload?(urls: string[]): void; draw(items: Item[]): Promise<number>; pieces(): { pieces: { frame: string; y: number; height: number }[]; redo: string[]; failed: Record<string, string> } };
/** By frame: the height of what was drawn, or why it was not. */
type Results = Record<string, { height: number; late?: string[] } | { error: string }>;

/** The name of a project's own picture. The app draws that, there is no page to load. */
const COVER = "cover";
const VIEW_HEIGHT = 900;
const FIRST_HEIGHT = 400;
const MAX_HEIGHT = 8000;
/** Components together never fill more than this many pixels. The browser keeps all of it painted, four bytes each and more. */
const MAX_AREA = 1_900_000;
/** Components together are cut here each, so one endless list does not cost the others their place. */
const COMPONENT_MOST = 1600;
/** A gallery page is replaced after this many components, so what they leave behind cannot pile up. */
const GALLERY_USES = 400;
/** After this many, or with this many megabytes, the whole page starts over in a new process. Some components, maps most of all, leave a lot behind. */
const PAGE_USES = 320;
const PAGE_MEGABYTES = 240;

/** The hidden page: draws designs and has the app take their pictures. */
export function startRenderer(root: HTMLElement) {
  document.body.style.background = "transparent";
  const pages = new Pages(root);
  let last: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  let drawn = 0;
  let leaving = false;
  listen("renderer", (message) => {
    const job = message as Job;
    // The next job arrives while one is being drawn. Loading its files meanwhile uses time that would go to waiting.
    // Loading a design is mostly waiting, so the next ones load while one is drawn.
    if (job.items) pages.preload(job.url, job.needs);
    else if (job.frame !== COVER) pages.begin(job);
    waiting++;
    last = last.then(() => run(job));
  });

  const explain = (error: unknown) => {
    pages.clear();
    return { error: error instanceof Error ? error.message : String(error) };
  };

  /** Together, and when that fails as a whole each on its own: one can take the page away from all, or it is not their fault at all. */
  async function drawAll(job: Job, items: Item[]): Promise<Results> {
    const attempt = (some: Item[]) => pages.whileOpen((isFirst) => drawTogether(pages, job, some, isFirst));
    try {
      return await attempt(items);
    } catch (error) {
      log(`a batch of ${items.length} is drawn one by one: ${explain(error).error}`);
    }
    const results: Results = {};
    for (const item of items) Object.assign(results, await attempt([item]).catch((error: unknown) => ({ [item.frame]: explain(error) })));
    return results;
  }

  async function run(job: Job) {
    const results = job.items ? await drawAll(job, job.items) : { [job.frame]: await drawAlone(pages, job).catch(explain) };
    waiting--;
    drawn += job.items?.length ?? 1;
    // The server is told first, so it sends nothing more, and the page only goes once it has nothing left to do.
    // Once said it stays so, also when the memory falls again: the server waits for the new page.
    leaving ||= drawn >= PAGE_USES || heldMemory > PAGE_MEGABYTES;
    await fetch(`/api/jobs/${job.job}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ results, leaving }) });
    if (leaving && waiting === 0) restartPage();
  }
}

async function drawTogether(pages: Pages, { job, url, width, height, png, needs }: Job, items: Item[], isFirst: boolean): Promise<Results> {
  const started = performance.now();
  const frame = await pages.gallery(url, items.length);
  // After a new build of the packages these are the addresses of the old one, and loading both is what must not happen.
  if (isFirst) pages.preload(url, needs);
  const { __EASEL__: gallery } = frame.contentWindow as unknown as { __EASEL__: Gallery };
  // The largest JPEG is at 1x. Painting at 2x for it would take four times the memory for nothing.
  const scale = png ? 2 : 1;
  const results: Results = {};
  /** Where the time of a batch goes, for the log. */
  const spent = { page: performance.now() - started, load: 0, draw: 0, size: 0, snap: 0 };
  const timed = async <T>(what: keyof typeof spent, work: Promise<T>) => { const from = performance.now(); const result = await work; spent[what] += performance.now() - from; return result; };
  const queue = [items];
  for (let batch = queue.shift(); batch; batch = queue.shift()) {
    await size(frame, width, height ?? VIEW_HEIGHT, scale);
    if (!(await timed("load", gallery.load(batch)))) throw new PageReloaded();
    const full = await timed("draw", gallery.draw(batch));
    const most = Math.min(MAX_HEIGHT, Math.max(COMPONENT_MOST, MAX_AREA / width));
    if (full > most && batch.length > 1) {
      queue.unshift(batch.slice(0, batch.length >> 1), batch.slice(batch.length >> 1));
      continue;
    }
    const tall = Math.min(full, batch.length > 1 ? most : COMPONENT_MOST);
    if (height === null) await timed("size", size(frame, width, tall, scale));
    await timed("size", onScreen());
    const { pieces: found, redo, failed } = gallery.pieces();
    // The page can grow once more after it was measured. What is not fully inside it now gets the page to itself.
    const pieces = found.filter(({ y, height: piece }) => batch.length === 1 || (y >= 0 && y + piece <= tall));
    for (const { frame: name } of found) if (!pieces.some((piece) => piece.frame === name)) redo.push(name);
    for (const [name, error] of Object.entries(failed)) results[name] = { error };
    const paths = new Map(batch.map((item) => [item.frame, item.path]));
    if (pieces.length > 0) {
      const cut = pieces.map(({ frame: name, y, height: piece }) => ({ y, height: height ?? Math.max(1, Math.min(piece, tall - y, COMPONENT_MOST)), path: paths.get(name) ?? "" }));
      const error = await timed("snap", snapPieces(`${job}/${queue.length}`, width, tall, cut, png));
      for (const [index, { frame: name }] of pieces.entries()) results[name] = error ? { error } : { height: cut[index]?.height ?? 1 };
    }
    if (batch.length > 1) for (const name of redo) queue.push(batch.filter((item) => item.frame === name));
    else for (const name of redo) results[name] = { error: "The component's file does not load" };
  }
  log(`batch of ${items.length}: ${Object.entries(spent).map(([what, ms]) => `${what} ${Math.round(ms)}`).join(", ")} ms`);
  return results;
}

async function drawAlone(pages: Pages, job: Job): Promise<Results[string]> {
  const { width, height, path, png } = job;
  if (job.frame === COVER) {
    const error = await takeCover(job.job, job.url.split("/")[2]?.split("?")[0] ?? "", width, height ?? width, path);
    return error ? { error } : { height: height ?? width };
  }
  const started = performance.now();
  const { frame, answered } = pages.begin(job);
  try {
    const { error, late } = await answered;
    if (error !== null) return { error };
    const loaded = performance.now();
    // Measured now and not when it said it was ready: it may have waited for others since, and grown.
    const { __EASEL__: design } = frame.contentWindow as unknown as { __EASEL__?: { height?(): number } };
    const full = height ?? Math.min(MAX_HEIGHT, Math.max(1, design?.height?.() ?? FIRST_HEIGHT));
    pages.clear();
    pages.show(frame);
    await size(frame, width, full, png ? 2 : 1);
    await onScreen();
    const drawn = performance.now();
    const failed = await snapPieces(job.job, width, full, [{ y: 0, height: full, path }], png);
    log(`${job.frame}: waited ${Math.round(loaded - started)}, drew ${Math.round(drawn - loaded)}, saved ${Math.round(performance.now() - drawn)} ms`);
    return failed ? { error: failed } : { height: full, late };
  } finally {
    pages.end(job);
  }
}

const DRAWN_MS = 60;
/** Two frames: one for a change to reach the design, one for it to be drawn. A page nobody sees may get none, and then a moment has to do. */
const onScreen = () => new Promise<void>((resolve) => {
  setTimeout(resolve, DRAWN_MS);
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
});

let viewSize = "";
async function size(frame: HTMLIFrameElement, width: number, height: number, scale: 1 | 2) {
  frame.style.width = `${width}px`;
  frame.style.height = `${height}px`;
  const wanted = `${width}x${height}@${scale}`;
  if (viewSize === wanted) return;
  viewSize = wanted;
  await resizeView(width, height, scale);
}

/** Waits for a page to say `type`, and for the height of its content. */
function answer(frame: HTMLIFrameElement, type: "ready" | "gallery"): Promise<{ error: string | null; late: string[] }> {
  return new Promise((resolve) => {
    const stop = onDesignMessage((message, source) => {
      if (source !== frame.contentWindow) return;
      if (message.type === type || message.type === "error") {
        stop();
        resolve({ error: message.type === "error" ? message.text : null, late: message.type === "ready" ? (message.late ?? []) : [] });
      }
    });
  });
}

/** Times a batch is tried when its page keeps starting over. */
const ATTEMPTS = 5;
class PageReloaded extends Error {
  override message = "The page started over again and again while this was drawn";
}

/** The page being drawn in. Designs get a new one each. Components share a gallery page while it stays the same one. */
class Pages {
  readonly #root: HTMLElement;
  #gallery: { url: string; frame: HTMLIFrameElement; uses: number } | null = null;
  /** Designs that load, or are drawn, by job. */
  readonly #designs = new Map<string, { frame: HTMLIFrameElement; answered: ReturnType<typeof answer> }>();

  #onReload: ((error: Error) => void) | null = null;

  constructor(root: HTMLElement) {
    this.#root = root;
  }

  /** Runs `work`, and again when the page it was drawing in started over: a save, or a new package, reloads it. At first several can follow each other. */
  async whileOpen<T>(work: (isFirst: boolean) => Promise<T>): Promise<T> {
    const attempt = (isFirst: boolean) => Promise.race([work(isFirst), new Promise<never>((_resolve, reject) => { this.#onReload = reject; })]).finally(() => { this.#onReload = null; });
    for (let left = ATTEMPTS; ; left--) {
      try {
        return await attempt(left === ATTEMPTS);
      } catch (error) {
        this.clear();
        if (!(error instanceof PageReloaded) || left <= 1) throw error;
      }
    }
  }

  async gallery(url: string, uses: number): Promise<HTMLIFrameElement> {
    const known = this.#gallery;
    if (known?.url === url && known.uses < GALLERY_USES) {
      known.uses += uses;
      this.show(known.frame);
      return known.frame;
    }
    const frame = this.fresh(url);
    const { error } = await answer(frame, "gallery");
    if (error) throw new Error(error);
    this.#gallery = { url, frame, uses };
    // Before anything on it fails because it is going away.
    frame.contentWindow?.addEventListener("pagehide", () => {
      if (this.#gallery?.frame !== frame) return;
      this.#gallery = null;
      this.#onReload?.(new PageReloaded());
    }, { once: true });
    return frame;
  }

  preload(url: string, needs: string[]) {
    if (this.#gallery?.url !== url) return;
    // It may be starting over at this very moment.
    const { __EASEL__: gallery } = this.#gallery.frame.contentWindow as unknown as { __EASEL__?: Gallery };
    gallery?.preload?.(needs);
  }

  /** Starts loading a design under what is drawn now, unless it does already. */
  begin(job: Job): { frame: HTMLIFrameElement; answered: ReturnType<typeof answer> } {
    const known = this.#designs.get(job.job);
    if (known) return known;
    const frame = document.createElement("iframe");
    // At the same place as all others, so it is in view for whatever waits to be seen.
    frame.style.cssText = `position:absolute;top:0;left:0;border:0;opacity:0;width:${job.width}px;height:${job.height ?? FIRST_HEIGHT}px`;
    frame.src = job.url;
    const design = { frame, answered: answer(frame, "ready") };
    this.#designs.set(job.job, design);
    this.#root.append(frame);
    return design;
  }

  /** Has only this page on screen. */
  show(frame: HTMLIFrameElement) {
    for (const each of this.#root.children) (each as HTMLElement).style.opacity = each === frame ? "1" : "0";
  }

  end({ job }: Job) {
    this.#designs.get(job)?.frame.remove();
    this.#designs.delete(job);
  }

  fresh(url: string): HTMLIFrameElement {
    const frame = document.createElement("iframe");
    frame.style.cssText = `display:block;border:0;width:480px;height:${VIEW_HEIGHT}px`;
    frame.src = url;
    let loads = 0;
    frame.onload = () => { if (++loads > 1) this.#onReload?.(new PageReloaded()); };
    this.clear();
    this.#root.append(frame);
    this.show(frame);
    return frame;
  }

  clear() {
    const gallery = this.#gallery;
    // First forgotten, so its leaving is not taken for a page that started over.
    this.#gallery = null;
    gallery?.frame.remove();
    // What is left loads for a job of its own.
    for (const each of [...this.#root.children]) if (![...this.#designs.values()].some(({ frame }) => frame === each)) each.remove();
  }
}
