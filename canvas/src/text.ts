import { type Color, type Gpu, KIND, Shapes } from "./gpu.ts";

const SIDE = 2048;
const FAMILY = "-apple-system, system-ui, sans-serif";
/** Sizes words are drawn at, in pixels of the page. Those between are scaled from the next one up, so zooming does not draw each word again. */
const SIZES = [7, 8, 9.5, 11, 13, 15, 20, 26];
/** Room above the baseline and in all, as a share of the size. */
const ABOVE = 1;
const TALL = 1.35;
/** New words in one frame. */
const MOST_NEW = 40;

type Word = { x: number; y: number; width: number; height: number };

/** Words on one sheet, drawn once each and then only placed. */
export class Text {
  readonly shapes = new Shapes();
  readonly #gpu: Gpu;
  readonly #words = new Map<string, Word>();
  readonly #pen: OffscreenCanvasRenderingContext2D;
  #sheet: WebGLTexture;
  #x = 0;
  #y = 0;
  #row = 0;
  #new = 0;
  #isFull = false;

  constructor(gpu: Gpu) {
    const pen = new OffscreenCanvas(SIDE / 2, 96).getContext("2d", { willReadFrequently: true });
    if (!pen) throw new Error("This web view cannot draw");
    this.#pen = pen;
    this.#gpu = gpu;
    this.#sheet = gpu.makeTextSheet(SIDE);
  }

  get sheet(): WebGLTexture {
    return this.#sheet;
  }

  start() {
    this.shapes.count = 0;
    this.#new = 0;
    if (this.#isFull) this.#clear();
  }

  /** Whether some words have to wait for the next frame. */
  get isWaiting(): boolean {
    return this.#new > MOST_NEW || this.#isFull;
  }

  /** After the graphics chip was taken away and given back. */
  setUp() {
    this.#sheet = this.#gpu.makeTextSheet(SIDE);
    this.#clear();
  }

  #clear() {
    this.#words.clear();
    this.#x = this.#y = this.#row = 0;
    this.#isFull = false;
  }

  /** How wide it would be. 0 while it has to wait. */
  measure(text: string, size: number, ratio: number, weight: number): number {
    const drawn = sizeFor(size, ratio);
    return ((this.#word(text, weight, drawn)?.width ?? 0) * size) / drawn;
  }

  /** Writes at a baseline, in pixels of the screen, and fades out what does not fit in `room`. Returns the width it took. */
  write(text: string, x: number, y: number, room: number, size: number, ratio: number, weight: number, color: Color): number {
    const drawn = sizeFor(size, ratio);
    const word = this.#word(text, weight, drawn);
    if (!word) return 0;
    const scale = size / drawn;
    const width = Math.min(room, word.width * scale);
    const isCut = word.width * scale > room;
    this.shapes.add(KIND.text, x, y - ABOVE * size, width, word.height * scale, 0, isCut ? size * 1.5 : 0, color, word.x / SIDE, word.y / SIDE, (word.x + width / scale) / SIDE, (word.y + word.height) / SIDE);
    return width;
  }

  #word(text: string, weight: number, size: number): Word | null {
    const key = `${weight} ${size} ${text}`;
    const known = this.#words.get(key);
    if (known) return known;
    if (++this.#new > MOST_NEW || this.#isFull) return null;
    const pen = this.#pen;
    pen.font = `${weight} ${size}px ${FAMILY}`;
    const width = Math.min(pen.canvas.width, Math.ceil(pen.measureText(text).width) + 2);
    const height = Math.ceil(size * TALL);
    if (this.#x + width > SIDE) {
      this.#x = 0;
      this.#y += this.#row;
      this.#row = 0;
    }
    if (this.#y + height > SIDE) {
      this.#isFull = true;
      return null;
    }
    pen.clearRect(0, 0, width, height);
    pen.fillStyle = "#ffffff";
    pen.fillText(text, 0, Math.round(size * ABOVE));
    const { data } = pen.getImageData(0, 0, width, height);
    const pixels = new Uint8Array(width * height);
    for (let index = 0; index < pixels.length; index++) pixels[index] = data[index * 4 + 3] ?? 0;
    this.#gpu.writeText(this.#sheet, pixels, this.#x, this.#y, width, height);
    const word = { x: this.#x, y: this.#y, width, height };
    this.#words.set(key, word);
    this.#x += width + 1;
    this.#row = Math.max(this.#row, height + 1);
    return word;
  }
}

const sizeFor = (size: number, ratio: number) => Math.round((SIZES.find((each) => each * ratio >= size - 0.01) ?? 26) * ratio);
