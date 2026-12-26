import type { Box, Camera, Canvas, Placed, Rect } from "./layout.ts";
import { PictureCache } from "./pictures.ts";

const RADIUS = 12;
const BOX_RADIUS = 28;
const LABEL_FONT = "13px -apple-system, system-ui, sans-serif";
const TITLE_FONT = "600 15px -apple-system, system-ui, sans-serif";
const GROUP_FONT = "700 24px -apple-system, system-ui, sans-serif";
const LABEL_LIFT = 8;
/** A title sits inside the top of its box while there is room, above it when zoomed far out. */
const TITLE_INSET = 18;
const TITLE_MIN_HEIGHT = 40;
const GROUP_LIFT = 14;
/** Boxes narrower than this on screen have no room for a title. */
const TITLE_MIN_WIDTH = 56;
/** Frames narrower than this on screen have no room for a name. */
const LABEL_MIN_WIDTH = 72;
const BOX_TITLE_ROOM = 56;
const BOX_TITLE_INSET = 40;
const GROUP_ROOM = 140;
const GROUP_MIN_HEIGHT = 6;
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
  readonly #colors: { ink: string; quiet: string; accent: string; warning: string; box: string; edge: string };

  constructor(surface: HTMLCanvasElement, onPicture: () => void) {
    const context = surface.getContext("2d");
    if (!context) throw new Error("This web view cannot draw");
    this.#surface = surface;
    this.#context = context;
    this.#pictures = new PictureCache(onPicture);
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => style.getPropertyValue(name).trim();
    this.#colors = { ink: read("--ink"), quiet: read("--quiet"), accent: read("--accent"), warning: read("--warning"), box: read("--box"), edge: read("--edge") };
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

    for (const box of placed.boxes) {
      const at = onScreen(box, camera);
      if (!touches(at, width, height)) continue;
      this.#box(at, camera.zoom);
      if (labels) this.#title(box, at, camera.zoom);
    }
    for (const [name, rect] of placed.frames) {
      const at = onScreen(rect, camera);
      if (!touches(at, width, height)) continue;
      this.#frame(canvas, name, at, camera.zoom, name === focused);
      if (labels && at.width >= LABEL_MIN_WIDTH) this.#label(canvas.frames[name]?.label ?? name, canvas.missing[name], at, name === focused);
    }
    if (!labels) return;
    context.font = GROUP_FONT;
    context.fillStyle = this.#colors.ink;
    for (const { title, x, y } of placed.groups) {
      const at = onScreen({ x, y, width: 0, height: GROUP_ROOM }, camera);
      if (at.height >= GROUP_MIN_HEIGHT) context.fillText(title, at.x, at.y + at.height - GROUP_LIFT);
    }
  }

  /** The outline that holds one thing's variations together. */
  #box(at: Rect, zoom: number) {
    const context = this.#context;
    context.beginPath();
    context.roundRect(at.x, at.y, at.width, at.height, BOX_RADIUS * zoom);
    context.fillStyle = this.#colors.box;
    context.fill();
    context.strokeStyle = this.#colors.edge;
    context.lineWidth = 1;
    context.stroke();
  }

  #title({ title, note }: Box, at: Rect, zoom: number) {
    if (at.width < TITLE_MIN_WIDTH || BOX_TITLE_ROOM * zoom < TITLE_MIN_HEIGHT / 2) return;
    const context = this.#context;
    const x = at.x + Math.max(TITLE_INSET, BOX_TITLE_INSET * zoom);
    const y = at.y + Math.max(TITLE_INSET + 4, BOX_TITLE_ROOM * zoom * 0.62);
    const room = at.width - (x - at.x) * 2;
    context.font = TITLE_FONT;
    context.fillStyle = this.#colors.ink;
    const used = this.#text(title, x, y, room);
    if (!note || room - used < LABEL_MIN_WIDTH) return;
    context.font = LABEL_FONT;
    context.fillStyle = this.#colors.quiet;
    this.#text(note, x + used + 10, y, room - used - 10);
  }

  #frame(canvas: Canvas, name: string, at: Rect, zoom: number, focused: boolean) {
    const context = this.#context;
    const radius = RADIUS * zoom;
    const picture = canvas.pictures[name];
    const image = picture && this.#pictures.get(`/shots/${canvas.id}/${name}`, picture.at, picture.sharp, zoom * devicePixelRatio);
    context.beginPath();
    context.roundRect(at.x, at.y, at.width, at.height, radius);
    context.fillStyle = PAPER[canvas.frames[name]?.theme ?? "dark"];
    context.fill();
    if (image) {
      // Small corners cannot be seen, and clipping hundreds of frames is the slowest part of a frame.
      const clipped = radius >= 1.5;
      if (clipped) { context.save(); context.clip(); }
      // The layout may not know the picture's height yet, so it keeps its own shape and is cut off below.
      const height = at.width * (image.height / image.width);
      context.drawImage(image, 0, 0, image.width, Math.min(image.height, (image.height * at.height) / height), at.x, at.y, at.width, Math.min(height, at.height));
      if (clipped) context.restore();
    }
    const failed = canvas.failed[name];
    if (failed && at.width >= LABEL_MIN_WIDTH) {
      context.font = LABEL_FONT;
      context.fillStyle = this.#colors.warning;
      this.#text(`Could not draw: ${failed.split("\n")[0]}`, at.x + 12, at.y + 24, at.width - 24);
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
    let width = this.#textWidths.get(`${this.#context.font}${text}`);
    if (width === undefined) this.#textWidths.set(`${this.#context.font}${text}`, (width = this.#context.measureText(text).width));
    return width;
  }
}

export const missingNote = (missing: string[] | undefined) => (missing?.length ? `No sample data for ${missing.join(", ")}` : null);

export const onScreen = (rect: Rect, camera: Camera): Rect => ({
  x: rect.x * camera.zoom + camera.x, y: rect.y * camera.zoom + camera.y, width: rect.width * camera.zoom, height: rect.height * camera.zoom,
});

const touches = ({ x, y, width, height }: Rect, right: number, bottom: number) => x < right && y < bottom && x + width > 0 && y + height > 0;

/** The frame at a point on screen, its name included, or null. */
export function frameAt(placed: Placed, camera: Camera, x: number, y: number): string | null {
  for (const [name, rect] of placed.frames) {
    const at = onScreen(rect, camera);
    if (x >= at.x && x <= at.x + at.width && y >= at.y - LABEL_LIFT - 14 && y <= at.y + at.height) return name;
  }
  return null;
}
