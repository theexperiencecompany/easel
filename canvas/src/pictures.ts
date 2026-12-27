import { type Gpu, Shapes } from "./gpu.ts";
import { log } from "./log.ts";
import { type Answer, type Ask, LEVELS } from "./pictures.worker.ts";

/** A picture may be drawn this much bigger than it is before a sharper one is worth loading. */
const STRETCH = 1.25;
/** Small pictures in one request, and on one sheet: as many as the graphics chip can take in while a frame is made. */
const SMALL_TOGETHER = 64;
/** The others: fewer at a time while the canvas moves, because handing a big sheet to the graphics chip takes longer than a frame has. */
const MOVING = { pictures: 24, pixels: 0.7e6 };
const RESTING = { pictures: 64, pixels: 4e6 };
const PARALLEL = 2;
/** What the sheets that are not on screen may take. */
const KEEP_MOVING = 48e6;
const KEEP_RESTING = 16e6;

/** One image on the graphics chip with many pictures on it. */
type Sheet = { texture: WebGLTexture; bytes: number; level: number; names: string[]; live: number; usedAt: number; shapes: Shapes };
export type Piece = { sheet: Sheet; version: number; u0: number; v0: number; u1: number; v1: number; ratio: number };
type Wanted = { name: string; version: number; level: number; far: number; pixels: number };

/** The level that is sharp when `needed` screen pixels cover one of the design's. */
export function levelFor(needed: number): number {
  const found = LEVELS.findIndex(({ scale }) => needed <= scale * STRETCH);
  return found === -1 ? LEVELS.length - 1 : found;
}

/** Whether only the largest size is sharp when this many screen pixels cover one of the design's. */
export const needsSharp = (needed: number) => levelFor(needed) === LEVELS.length - 1;

/**
 * Every picture, on the graphics chip. The smallest size of all of them is always there, which is little.
 * Sharper ones are loaded for what is on screen, a sheet at a time, and go when they are out of sight.
 */
export class Pictures {
  readonly #project: string;
  readonly #gpu: Gpu;
  readonly #onLoad: () => void;
  readonly #levels = LEVELS.map(() => new Map<string, Piece>());
  /** The version of each picture that was asked for last. */
  readonly #asked = LEVELS.map(() => new Map<string, number>());
  readonly #sheets = new Set<Sheet>();
  readonly #worker = new Worker(new URL("./pictures.worker.ts", import.meta.url), { type: "module" });
  readonly #loading = new Map<number, Wanted[]>();
  #wanted: Wanted[] = [];
  #arrived: Answer[] = [];
  #count = 0;
  #frame = 0;

  /** `onLoad` hears when there is something new to draw. */
  constructor(project: string, gpu: Gpu, onLoad: () => void) {
    this.#project = project;
    this.#gpu = gpu;
    this.#onLoad = onLoad;
    this.#worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      if (!this.#loading.has(data.id)) return;
      this.#arrived.push(data);
      this.#onLoad();
    };
    this.#worker.onerror = ({ message }) => log(`pictures: ${message}`);
  }

  get busy(): boolean {
    return this.#loading.size > 0;
  }

  /** Whether pictures came that are not drawn yet. */
  get hasNews(): boolean {
    return this.#arrived.length > 0;
  }

  /** The sheets with something to draw this time. */
  get sheets(): Sheet[] {
    return [...this.#sheets].filter(({ shapes }) => shapes.count > 0);
  }

  /** Before drawing. Takes in what arrived, one sheet at a time while the canvas moves. */
  start(isMoving: boolean) {
    this.#frame++;
    for (const { shapes } of this.#sheets) shapes.count = 0;
    this.#wanted = [];
    for (const answer of this.#arrived.splice(0, isMoving ? 1 : this.#arrived.length)) this.#take(answer);
  }

  /** The best piece there is now. What would be better is noted, and loaded after this frame. */
  get(name: string, version: number, hasSharp: boolean, needed: number, far: number, pixels: number): Piece | null {
    const level = Math.min(levelFor(needed), LEVELS.length - (hasSharp ? 1 : 2));
    if (this.#levels[0]?.get(name)?.version !== version) this.#want(name, version, 0, far, 0);
    const best = this.#levels[level]?.get(name);
    if (best?.version === version) return this.#use(best);
    if (level > 0) this.#want(name, version, level, far, pixels * (LEVELS[level]?.scale ?? 1) ** 2);
    let found: Piece | undefined;
    for (let away = 1; away < LEVELS.length; away++) {
      for (const near of [level + away, level - away]) {
        const piece = this.#levels[near]?.get(name);
        if (piece?.version === version) return this.#use(piece);
        found ??= piece;
      }
    }
    // An older picture, while the new one is on its way.
    return best || found ? this.#use((best ?? found) as Piece) : null;
  }

  #use(piece: Piece): Piece {
    piece.sheet.usedAt = this.#frame;
    return piece;
  }

  #want(name: string, version: number, level: number, far: number, pixels: number) {
    if (this.#asked[level]?.get(name) !== version) this.#wanted.push({ name, version, level, far, pixels });
  }

  /** After drawing. Loads what was missing, nearest first, and lets go of what is out of sight. Whether more has to wait for the next frame. */
  end(isMoving: boolean): boolean {
    const small = this.#wanted.filter(({ level }) => level === 0);
    for (let from = 0; from < small.length; from += SMALL_TOGETHER) this.#ask(0, small.slice(from, from + SMALL_TOGETHER));
    const sharper = this.#wanted.filter(({ level }) => level > 0).sort((a, b) => a.far - b.far);
    const most = isMoving ? MOVING : RESTING;
    while (sharper.length > 0 && [...this.#loading.values()].filter(([first]) => first?.level !== 0).length < PARALLEL) {
      const level = sharper[0]?.level ?? 1;
      const together: Wanted[] = [];
      let pixels = 0;
      for (let index = 0; index < sharper.length && together.length < most.pictures; ) {
        const next = sharper[index] as Wanted;
        if (next.level !== level) { index++; continue; }
        if (together.length > 0 && pixels + next.pixels > most.pixels) break;
        pixels += next.pixels;
        together.push(next);
        sharper.splice(index, 1);
      }
      this.#ask(level, together);
    }
    this.trim(isMoving ? KEEP_MOVING : KEEP_RESTING);
    return this.#arrived.length > 0;
  }

  /** Lets go of sheets that were not drawn last time, oldest first, until only this many bytes of them are left. */
  trim(keep: number) {
    const unused = [...this.#sheets].filter((sheet) => sheet.level > 0 && sheet.usedAt < this.#frame).sort((a, b) => b.usedAt - a.usedAt);
    let bytes = 0;
    for (const sheet of unused) {
      bytes += sheet.bytes;
      if (bytes > keep) this.#drop(sheet);
    }
  }

  /** Drops every picture, as before the first visit. */
  forget() {
    for (const sheet of this.#sheets) this.#gpu.gl.deleteTexture(sheet.texture);
    this.#sheets.clear();
    this.#loading.clear();
    this.#arrived = [];
    for (const each of [...this.#levels, ...this.#asked]) each.clear();
  }

  /** For good: also ends the worker. */
  close() {
    this.forget();
    this.#worker.terminate();
  }

  #ask(level: number, wanted: Wanted[]) {
    const id = ++this.#count;
    for (const { name, version } of wanted) this.#asked[level]?.set(name, version);
    this.#loading.set(id, wanted);
    this.#worker.postMessage({ id, project: this.#project, level, pictures: wanted.map(({ name, version }) => ({ name, version })), mostSide: Math.min(this.#gpu.mostSide, 8192) } satisfies Ask);
  }

  #take({ id, pixels, width, height, spots, errors }: Answer) {
    const wanted = this.#loading.get(id);
    this.#loading.delete(id);
    for (const error of errors) log(`no picture, ${error}`);
    if (!wanted || !pixels) return;
    const level = wanted[0]?.level ?? 0;
    const sheet: Sheet = { texture: this.#gpu.makeSheet(pixels, width, height, level === 0), bytes: width * height * 4, level, names: [], live: 0, usedAt: this.#frame, shapes: new Shapes() };
    this.#sheets.add(sheet);
    const pieces = this.#levels[level] as Map<string, Piece>;
    for (const { index, x, y, width: wide, height: high } of spots) {
      const each = wanted[index];
      if (!each) continue;
      const old = pieces.get(each.name);
      pieces.set(each.name, { sheet, version: each.version, u0: x / width, v0: y / height, u1: (x + wide) / width, v1: (y + high) / height, ratio: high / wide });
      sheet.names.push(each.name);
      sheet.live++;
      // A sheet goes once every picture on it has a newer one elsewhere.
      if (old && --old.sheet.live === 0) this.#drop(old.sheet);
    }
  }

  #drop(sheet: Sheet) {
    this.#gpu.gl.deleteTexture(sheet.texture);
    this.#sheets.delete(sheet);
    const pieces = this.#levels[sheet.level];
    for (const name of sheet.names) if (pieces?.get(name)?.sheet === sheet) {
      pieces.delete(name);
      this.#asked[sheet.level]?.delete(name);
    }
  }
}
