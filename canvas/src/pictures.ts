/** Saved sizes of a picture, as a share of the design's own size. Written by the app beside every PNG. */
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

type Entry = { bitmap: ImageBitmap | null; usedAt: number };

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
  readonly #onLoad: () => void;
  #loading = 0;
  #bytes = 0;
  #clock = 0;

  constructor(onLoad: () => void) {
    this.#onLoad = onLoad;
  }

  /** The best picture ready now: the wanted size, else the nearest one already decoded. */
  get(base: string, version: number, sharp: boolean, needed: number): ImageBitmap | null {
    const wanted = Math.min(sizeFor(needed), SIZES.length - (sharp ? 1 : 2));
    const exact = this.#use(this.#url(base, version, wanted));
    if (exact) return exact;
    this.#load(this.#url(base, version, wanted));
    for (let step = 1; step < SIZES.length; step++) {
      for (const size of [wanted - step, wanted + step]) {
        const near = size >= 0 && size < SIZES.length ? this.#use(this.#url(base, version, size)) : null;
        if (near) return near;
      }
    }
    return null;
  }

  /** Forgets waiting pictures, so a fast pan loads where it ends and not everything on the way. */
  dropWaiting() {
    for (const url of this.#queue.splice(0)) this.#entries.delete(url);
  }

  get busy(): boolean {
    return this.#loading > 0 || this.#queue.length > 0;
  }

  close() {
    this.dropWaiting();
    for (const { bitmap } of this.#entries.values()) bitmap?.close();
    this.#entries.clear();
  }

  #url = (base: string, version: number, size: number) => `${base}${SIZES[size]?.suffix}?${version}`;

  #use(url: string): ImageBitmap | null {
    const entry = this.#entries.get(url);
    if (!entry?.bitmap) return null;
    entry.usedAt = ++this.#clock;
    return entry.bitmap;
  }

  #load(url: string) {
    if (this.#entries.has(url)) return;
    this.#entries.set(url, { bitmap: null, usedAt: ++this.#clock });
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
        })
        .catch((error: unknown) => console.warn("No picture", error))
        .finally(() => {
          this.#loading--;
          this.#next();
          this.#onLoad();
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
