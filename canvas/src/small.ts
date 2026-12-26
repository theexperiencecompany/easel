import { log } from "./log.ts";
import type { Piece } from "./pictures.ts";
import type { Answer, Ask } from "./small.worker.ts";

/** Asked for in one request, and packed onto one sheet. With everything in view thousands are needed, and one request each would take most of the time. */
const TOGETHER = 256;

type Sheet = { image: ImageBitmap; used: number };
type Place = Piece & { version: number; sheet: Sheet };

/**
 * The smallest size of every picture, on a few shared sheets.
 * Seen from afar thousands are on screen at once. Drawing them from a few images is what a graphics chip is good at, and from thousands what it is not.
 */
export class SmallPictures {
  readonly #project: string;
  readonly #onLoad: (names: string[]) => void;
  readonly #places = new Map<string, Place>();
  /** Wanted versions that are on their way. */
  readonly #asked = new Map<string, number>();
  #wanted = new Map<string, number>();
  readonly #worker = new Worker(new URL("./small.worker.ts", import.meta.url), { type: "module" });
  readonly #answers = new Map<number, (answer: Answer) => void>();
  #count = 0;

  constructor(project: string, onLoad: (names: string[]) => void) {
    this.#project = project;
    this.#onLoad = onLoad;
    this.#worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      const take = this.#answers.get(data.id);
      this.#answers.delete(data.id);
      if (take) take(data);
      else data.sheet?.close();
      if (data.error) log(data.error);
    };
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
    return this.#answers.size > 0 || this.#wanted.size > 0;
  }

  /** For good: also ends the worker. */
  close() {
    this.forget();
    this.#worker.terminate();
  }

  /** Drops every picture. What is still on its way is closed when it comes. */
  forget() {
    for (const { sheet } of this.#places.values()) sheet.image.close();
    this.#places.clear();
    this.#asked.clear();
    this.#wanted.clear();
    this.#answers.clear();
  }

  #ask() {
    const all = [...this.#wanted];
    this.#wanted = new Map();
    for (let from = 0; from < all.length; from += TOGETHER) {
      const wanted = all.slice(from, from + TOGETHER);
      for (const [name, version] of wanted) this.#asked.set(name, version);
      const id = ++this.#count;
      this.#answers.set(id, (answer) => this.#take(wanted, answer));
      this.#worker.postMessage({ id, project: this.#project, names: wanted.map(([name]) => name) } satisfies Ask);
    }
  }

  #take(wanted: [string, number][], { sheet: image, spots }: Answer) {
    if (!image) return;
    const sheet: Sheet = { image, used: spots.length };
    const names: string[] = [];
    for (const { index, ...spot } of spots) {
      const [name, version] = wanted[index] ?? ["", 0];
      const old = this.#places.get(name);
      this.#places.set(name, { ...spot, image, sheet, version });
      // A sheet goes once every picture on it has a newer one elsewhere.
      if (old && --old.sheet.used === 0) old.sheet.image.close();
      names.push(name);
    }
    this.#onLoad(names);
  }
}
