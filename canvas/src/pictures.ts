import { SmallPictures } from "./small.ts";

/** Saved sizes of a picture, as a share of the design's own size. Written by the app beside every PNG. The smallest live on shared sheets. */
const SIZES = [
  { suffix: ".s.jpg", scale: 0.125 },
  { suffix: ".m.jpg", scale: 0.5 },
  { suffix: ".l.jpg", scale: 1 },
  { suffix: ".png", scale: 2 },
] as const;
/** A picture may be drawn this much bigger than it is before a sharper one is worth loading. */
const STRETCH = 1.25;
const MEMORY_LIMIT = 64e6;
const PARALLEL = 6;

/** Part of an image. The small pictures share a few big ones. */
export type Piece = { image: CanvasImageSource; x: number; y: number; width: number; height: number };
type Entry = { name: string; bitmap: ImageBitmap | null; usedAt: number };

/** Whether only the largest size is sharp when this many screen pixels cover one of the design's. */
export const needsSharp = (needed: number) => sizeFor(needed) === SIZES.length - 1;

/** The smallest saved size that is sharp when `needed` screen pixels cover one of the design's pixels. */
export function sizeFor(needed: number): number {
  const found = SIZES.findIndex(({ scale }) => needed <= scale * STRETCH);
  return found === -1 ? SIZES.length - 1 : found;
}

/** Decoded pictures, within a memory limit. Decodes away from the main thread and lets go of what was drawn longest ago. */
export class PictureCache {
  readonly #entries = new Map<string, Entry>();
  readonly #queue: string[] = [];
  readonly #small: SmallPictures;
  readonly #project: string;
  readonly #onLoad: (names: string[]) => void;
  #loading = 0;
  #bytes = 0;
  #clock = 0;

  /** `onLoad` hears which pictures became available. */
  constructor(project: string, onLoad: (names: string[]) => void) {
    this.#project = project;
    this.#onLoad = onLoad;
    this.#small = new SmallPictures(project, onLoad);
  }

  /** The best picture ready now: the wanted size, else the nearest one already decoded. */
  get(name: string, version: number, sharp: boolean, needed: number): Piece | null {
    const wanted = Math.min(sizeFor(needed), SIZES.length - (sharp ? 1 : 2));
    if (wanted > 0) {
      const exact = this.#use(this.#url(name, version, wanted));
      if (exact) return exact;
      this.#load(name, this.#url(name, version, wanted));
      for (const size of [wanted + 1, wanted - 1, wanted - 2]) {
        const near = size > 0 && size < SIZES.length ? this.#use(this.#url(name, version, size)) : null;
        if (near) return near;
      }
    }
    return this.#small.get(name, version);
  }

  /** Forgets waiting pictures, so a fast pan loads where it ends and not everything on the way. */
  dropWaiting() {
    for (const url of this.#queue.splice(0)) this.#entries.delete(url);
  }

  get busy(): boolean {
    return this.#loading > 0 || this.#queue.length > 0 || this.#small.busy;
  }

  close() {
    this.forget();
    this.#small.close();
  }

  /** Drops every picture, as before the first visit. */
  forget() {
    this.#small.forget();
    this.dropWaiting();
    for (const { bitmap } of this.#entries.values()) bitmap?.close();
    this.#entries.clear();
    this.#bytes = 0;
  }

  #url = (name: string, version: number, size: number) => `/shots/${this.#project}/${name}${SIZES[size]?.suffix}?${version}`;

  #use(url: string): Piece | null {
    const entry = this.#entries.get(url);
    if (!entry?.bitmap) return null;
    entry.usedAt = ++this.#clock;
    const { width, height } = entry.bitmap;
    return { image: entry.bitmap, x: 0, y: 0, width, height };
  }

  #load(name: string, url: string) {
    if (this.#entries.has(url)) return;
    this.#entries.set(url, { name, bitmap: null, usedAt: ++this.#clock });
    this.#queue.push(url);
    this.#next();
  }

  #next() {
    while (this.#loading < PARALLEL && this.#queue.length > 0) {
      const url = this.#queue.shift() as string;
      this.#loading++;
      void fetch(url)
        .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(`${url}: ${response.status}`))))
        .then(createImageBitmap)
        .then((bitmap) => {
          const entry = this.#entries.get(url);
          if (!entry) return bitmap.close();
          entry.bitmap = bitmap;
          this.#bytes += size(bitmap);
          this.#trim();
          this.#onLoad([entry.name]);
        })
        .catch((error: unknown) => console.warn("No picture", error))
        .finally(() => {
          this.#loading--;
          this.#next();
        });
    }
  }

  #trim() {
    if (this.#bytes <= MEMORY_LIMIT) return;
    const oldest = [...this.#entries].filter(([, entry]) => entry.bitmap).sort(([, a], [, b]) => a.usedAt - b.usedAt);
    for (const [url, { bitmap }] of oldest.slice(0, -1)) {
      if (this.#bytes <= MEMORY_LIMIT || !bitmap) return;
      this.#bytes -= size(bitmap);
      bitmap.close();
      this.#entries.delete(url);
    }
  }
}

const size = ({ width, height }: ImageBitmap) => width * height * 4;
