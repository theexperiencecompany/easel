import { log } from "./log.ts";
import type { Piece } from "./pictures.ts";
import type { Answer, Ask } from "./small.worker.ts";

const SHEET = 2048;
/** Asked for in one request. A canvas with everything in view needs thousands, and one request each would take most of the time. */
const TOGETHER = 256;
/** Copying onto a sheet may take this much of a frame. */
const SLICE_MS = 1.5;
/** Empty pixels around each picture, or scaling one would mix in its neighbour. */
const GUTTER = 2;

type Sheet = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D; x: number; y: number; row: number };
type Place = Piece & { version: number };
type Arrived = { name: string; version: number; bitmap: ImageBitmap };

/**
 * The smallest size of every picture, on a few shared sheets.
 * Seen from afar thousands are on screen at once. Drawing them from one image is what a graphics chip is good at, and from thousands what it is not.
 */
export class SmallPictures {
  readonly #project: string;
  readonly #onLoad: (names: string[]) => void;
  readonly #sheets: Sheet[] = [];
  readonly #places = new Map<string, Place>();
  /** Wanted versions that are on their way. */
  readonly #asked = new Map<string, number>();
  #wanted = new Map<string, number>();
  readonly #arrived: Arrived[] = [];
  readonly #worker = new Worker(new URL("./small.worker.ts", import.meta.url), { type: "module" });
  readonly #answers = new Map<number, (answer: Answer) => void>();
  #count = 0;
  #loading = 0;
  #frame = 0;
  /** Goes up when everything is dropped, so answers from before do not come back in. */
  #round = 0;

  constructor(project: string, onLoad: (names: string[]) => void) {
    this.#project = project;
    this.#onLoad = onLoad;
    this.#worker.onmessage = ({ data }: MessageEvent<Answer>) => this.#answers.get(data.id)?.(data);
  }

  /** The picture, or an older one while the new one is on its way. */
  get(name: string, version: number): Piece | null {
    const place = this.#places.get(name);
    if (place?.version !== version && this.#asked.get(name) !== version) {
      if (this.#wanted.size === 0) queueMicrotask(() => this.#ask());
      this.#wanted.set(name, version);
    }
    return place ?? null;
  }

  get busy(): boolean {
    return this.#loading > 0 || this.#wanted.size > 0 || this.#arrived.length > 0;
  }

  /** For good: also ends the worker. */
  close() {
    this.forget();
    this.#worker.terminate();
  }

  /** Drops every picture. */
  forget() {
    this.#round++;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#places.clear();
    this.#asked.clear();
    this.#wanted.clear();
    for (const { bitmap } of this.#arrived.splice(0)) bitmap.close();
    this.#sheets.length = 0;
  }

  #ask() {
    const wanted = [...this.#wanted];
    this.#wanted = new Map();
    for (let from = 0; from < wanted.length; from += TOGETHER) this.#load(wanted.slice(from, from + TOGETHER), this.#round);
  }

  #load(wanted: [string, number][], round: number) {
    for (const [name, version] of wanted) this.#asked.set(name, version);
    this.#loading++;
    const id = ++this.#count;
    this.#answers.set(id, ({ pictures, done, error }) => {
      for (const { index, bitmap } of pictures) {
        const [name, version] = wanted[index] ?? ["", 0];
        if (round === this.#round) this.#arrived.push({ name, version, bitmap });
        else bitmap.close();
      }
      if (this.#arrived.length > 0) this.#frame ||= requestAnimationFrame(this.#place);
      if (error) log(error);
      if (!done) return;
      this.#answers.delete(id);
      this.#loading--;
    });
    this.#worker.postMessage({ id, project: this.#project, names: wanted.map(([name]) => name) } satisfies Ask);
  }

  /** Copies what arrived onto the sheets, a little in each frame. */
  readonly #place = () => {
    this.#frame = 0;
    const until = performance.now() + SLICE_MS;
    const names: string[] = [];
    while (this.#arrived.length > 0 && performance.now() < until) {
      const { name, version, bitmap } = this.#arrived.shift() as Arrived;
      const { width, height } = bitmap;
      const old = this.#places.get(name);
      const place = old?.width === width && old.height === Math.min(height, SHEET - GUTTER) ? old : this.#room(width, Math.min(height, SHEET - GUTTER));
      const context = (place.image as HTMLCanvasElement).getContext("2d");
      // First a little larger, so the gutter has the picture's own edge colours.
      context?.drawImage(bitmap, place.x - GUTTER / 2, place.y - GUTTER / 2, width + GUTTER, place.height + GUTTER);
      context?.drawImage(bitmap, place.x, place.y);
      bitmap.close();
      this.#places.set(name, { ...place, version });
      names.push(name);
    }
    if (names.length > 0) this.#onLoad(names);
    if (this.#arrived.length > 0) this.#frame = requestAnimationFrame(this.#place);
  };

  /** The next free place, in rows. */
  #room(width: number, height: number): Piece {
    let sheet = this.#sheets.at(-1);
    if (sheet && sheet.x + width > SHEET) {
      sheet.x = GUTTER / 2;
      sheet.y += sheet.row;
      sheet.row = 0;
    }
    if (!sheet || sheet.y + height > SHEET) {
      const canvas = Object.assign(document.createElement("canvas"), { width: SHEET, height: SHEET });
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("This web view cannot draw");
      sheet = { canvas, context, x: GUTTER / 2, y: GUTTER / 2, row: 0 };
      this.#sheets.push(sheet);
    }
    const place = { image: sheet.canvas, x: sheet.x, y: sheet.y, width, height };
    sheet.x += width + GUTTER;
    sheet.row = Math.max(sheet.row, height + GUTTER);
    return place;
  }
}
