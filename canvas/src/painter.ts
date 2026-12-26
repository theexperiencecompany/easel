import type { Camera, Canvas, Placed, Rect } from "./layout.ts";
import { PictureCache } from "./pictures.ts";

const RADIUS = 12;
const LABEL_FONT = "13px -apple-system, system-ui, sans-serif";
const TITLE_FONT = "600 17px -apple-system, system-ui, sans-serif";
const LABEL_LIFT = 8;
const TITLE_LIFT = 36;
/** Frames narrower than this on screen have no room for a name. */
const LABEL_MIN_WIDTH = 72;
const PAPER = { dark: "#111111", light: "#ffffff" };

export type Scene = { canvas: Canvas; placed: Placed; focused: string | null; labels: boolean };

/**
 * Draws every picture, name and section title on one surface the size of the window.
 * The cost follows what is on screen, not how many designs the project has.
 */
export class Painter {
  readonly #surface: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #pictures: PictureCache;
  readonly #textWidths = new Map<string, number>();
  #colors = { ink: "", quiet: "", accent: "", warning: "" };

  constructor(surface: HTMLCanvasElement, onPicture: () => void) {
    const context = surface.getContext("2d");
    if (!context) throw new Error("This web view cannot draw");
    this.#surface = surface;
    this.#context = context;
    this.#pictures = new PictureCache(onPicture);
    this.readColors();
  }

  readColors() {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => style.getPropertyValue(name).trim();
    this.#colors = { ink: read("--ink"), quiet: read("--quiet"), accent: read("--accent"), warning: read("--warning") };
  }

  get busy(): boolean {
    return this.#pictures.busy;
  }

  dropWaiting() {
    this.#pictures.dropWaiting();
  }

  close() {
    this.#pictures.close();
  }

  draw({ canvas, placed, focused, labels }: Scene, camera: Camera) {
    const context = this.#context;
    const ratio = devicePixelRatio;
    const width = this.#surface.clientWidth;
    const height = this.#surface.clientHeight;
    if (this.#surface.width !== Math.round(width * ratio) || this.#surface.height !== Math.round(height * ratio)) {
      this.#surface.width = Math.round(width * ratio);
      this.#surface.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.imageSmoothingQuality = "medium";

    for (const [name, rect] of placed.frames) {
      const at = onScreen(rect, camera);
      if (at.x > width || at.y - TITLE_LIFT > height || at.x + at.width < 0 || at.y + at.height < 0) continue;
      this.#frame(canvas, name, at, camera.zoom, name === focused);
      if (labels && at.width >= LABEL_MIN_WIDTH) this.#label(name, canvas.missing[name], at, name === focused);
    }
    if (!labels) return;
    context.font = TITLE_FONT;
    context.fillStyle = this.#colors.ink;
    for (const { title, x, y } of placed.titles) context.fillText(title, x * camera.zoom + camera.x, y * camera.zoom + camera.y - (camera.zoom * this.#widest(placed, y) >= LABEL_MIN_WIDTH ? TITLE_LIFT : LABEL_LIFT));
  }

  #widest(placed: Placed, top: number): number {
    let widest = 0;
    for (const rect of placed.frames.values()) if (rect.y === top) widest = Math.max(widest, rect.width);
    return widest;
  }

  #frame(canvas: Canvas, name: string, at: Rect, zoom: number, focused: boolean) {
    const context = this.#context;
    const radius = RADIUS * zoom;
    const picture = canvas.pictures[name];
    const image = picture && this.#pictures.get(`/shots/${canvas.id}/${name}`, picture.at, zoom * devicePixelRatio);
    context.beginPath();
    context.roundRect(at.x, at.y, at.width, at.height, radius);
    context.fillStyle = PAPER[canvas.frames[name]?.theme ?? "dark"];
    context.fill();
    if (image) {
      // Small corners cannot be seen, and clipping hundreds of frames is the slowest part of a frame.
      const clipped = radius >= 1.5;
      if (clipped) { context.save(); context.clip(); }
      context.drawImage(image, at.x, at.y, at.width, at.height);
      if (clipped) context.restore();
    }
    if (!focused) return;
    context.beginPath();
    context.roundRect(at.x - 3, at.y - 3, at.width + 6, at.height + 6, radius + 3);
    context.strokeStyle = this.#colors.accent;
    context.lineWidth = 2;
    context.stroke();
  }

  #label(name: string, missing: string[] | undefined, at: Rect, focused: boolean) {
    const context = this.#context;
    context.font = LABEL_FONT;
    context.fillStyle = focused ? this.#colors.accent : this.#colors.quiet;
    const used = this.#text(name, at.x, at.y - LABEL_LIFT, at.width);
    const note = missingNote(missing);
    if (!note || at.width - used < LABEL_MIN_WIDTH) return;
    context.fillStyle = this.#colors.warning;
    this.#text(note, at.x + used + 10, at.y - LABEL_LIFT, at.width - used - 10);
  }

  /** Draws text cut to `room` with an ellipsis. Returns its width. */
  #text(text: string, x: number, y: number, room: number): number {
    const width = this.#width(text);
    if (width <= room) {
      this.#context.fillText(text, x, y);
      return width;
    }
    const kept = Math.max(1, Math.floor((text.length * (room - 10)) / width));
    this.#context.fillText(`${text.slice(0, kept)}…`, x, y);
    return room;
  }

  #width(text: string): number {
    let width = this.#textWidths.get(text);
    if (width === undefined) this.#textWidths.set(text, (width = this.#context.measureText(text).width));
    return width;
  }
}

export const missingNote = (missing: string[] | undefined) => (missing?.length ? `No sample data for ${missing.join(", ")}` : null);

export const onScreen = (rect: Rect, camera: Camera): Rect => ({
  x: rect.x * camera.zoom + camera.x, y: rect.y * camera.zoom + camera.y, width: rect.width * camera.zoom, height: rect.height * camera.zoom,
});

/** The frame at a point on screen, its name included, or null. */
export function frameAt(placed: Placed, camera: Camera, x: number, y: number): string | null {
  for (const [name, rect] of placed.frames) {
    const at = onScreen(rect, camera);
    if (x >= at.x && x <= at.x + at.width && y >= at.y - LABEL_LIFT - 14 && y <= at.y + at.height) return name;
  }
  return null;
}
