import { BOX_PADDING, BOX_TITLE, type Camera, type Canvas, GROUP_TITLE, LABEL, type Placed, type Rect } from "./layout.ts";
import { PictureCache } from "./pictures.ts";

const RADIUS = 12;
const BOX_RADIUS = 28;
/** Text is this share of the room the layout keeps for it, up to a full size, so it can never run into anything. */
const FONT = {
  label: { room: LABEL, share: 0.5, most: 13, weight: 400 },
  title: { room: BOX_TITLE, share: 0.36, most: 15, weight: 600 },
  group: { room: GROUP_TITLE, share: 0.36, most: 26, weight: 700 },
} as const;
const SMALLEST_TEXT = 7;
/** Far out only groups are named, at a size that can still be read. */
const FAR_TEXT = 11;
const FAR_MIN_WIDTH = 60;
/** How much further than the window is painted on each side, as a share of it. Moving inside that costs nothing. */
const MARGIN = 0.35;
/** A painted picture may be shown this much smaller or bigger before it is painted again. */
const STRETCH = 1.7;
const FAMILY = "-apple-system, system-ui, sans-serif";

export type Scene = { canvas: Canvas; placed: Placed; focused: string | null; labels: boolean };

/**
 * Draws every picture, name and outline on one surface.
 * While the camera moves the surface is only slid and scaled by the graphics chip. It is painted again when it runs out, or at rest.
 */
export class Painter {
  readonly #surface: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #pictures: PictureCache;
  readonly #textWidths = new Map<string, number>();
  readonly #colors: { ink: string; quiet: string; accent: string; warning: string; edge: string };
  /** The camera the surface was last painted for. */
  #painted: Camera | null = null;
  #size = { width: 0, height: 0 };

  constructor(surface: HTMLCanvasElement, onPicture: () => void) {
    const context = surface.getContext("2d", { alpha: false });
    if (!context) throw new Error("This web view cannot draw");
    this.#surface = surface;
    this.#context = context;
    this.#pictures = new PictureCache(onPicture);
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => style.getPropertyValue(name).trim();
    this.#colors = { ink: read("--ink"), quiet: read("--quiet"), accent: read("--accent"), warning: read("--warning"), edge: read("--edge") };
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

  /** Shows the scene from a moving camera, painting only when what is painted no longer covers the window. */
  move(scene: Scene, camera: Camera, view: { width: number; height: number }) {
    const painted = this.#painted;
    if (painted && this.#size.width === view.width && this.#size.height === view.height) {
      const scale = camera.zoom / painted.zoom;
      const left = camera.x - painted.x * scale - view.width * MARGIN * scale;
      const top = camera.y - painted.y * scale - view.height * MARGIN * scale;
      const right = left + view.width * (1 + MARGIN * 2) * scale;
      const bottom = top + view.height * (1 + MARGIN * 2) * scale;
      if (scale < STRETCH && scale > 1 / STRETCH && left <= 0 && top <= 0 && right >= view.width && bottom >= view.height) {
        this.#surface.style.transform = `translate(${left}px, ${top}px) scale(${scale})`;
        return;
      }
    }
    this.paint(scene, camera, view);
  }

  /** Paints the scene for this camera. */
  paint({ canvas, placed, focused, labels }: Scene, camera: Camera, view: { width: number; height: number }) {
    if (view.width === 0 || view.height === 0) return;
    const context = this.#context;
    const ratio = devicePixelRatio;
    const left = Math.round(view.width * MARGIN);
    const top = Math.round(view.height * MARGIN);
    const width = view.width + left * 2;
    const height = view.height + top * 2;
    if (this.#size.width !== view.width || this.#size.height !== view.height) {
      this.#size = { ...view };
      this.#surface.width = width * ratio;
      this.#surface.height = height * ratio;
      this.#surface.style.width = `${width}px`;
      this.#surface.style.height = `${height}px`;
    }
    this.#painted = camera;
    this.#surface.style.transform = `translate(${-left}px, ${-top}px)`;
    const shifted = { zoom: camera.zoom, x: camera.x + left, y: camera.y + top };

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = getComputedStyle(document.documentElement).backgroundColor;
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "medium";

    this.#outlines(placed, shifted, width, height);
    const label = textSize("label", camera.zoom);
    for (const [name, rect] of placed.frames) {
      const at = onScreen(rect, shifted);
      if (!touches(at, width, height)) continue;
      this.#frame(canvas, name, at, camera.zoom, name === focused, label);
      if (!labels || !label) continue;
      const note = missingNote(canvas.missing[name]);
      this.#line(at.x, at.y - label * 0.7, at.width, label, [
        { text: canvas.frames[name]?.label ?? name, color: name === focused ? this.#colors.accent : this.#colors.quiet },
        ...(note ? [{ text: note, color: this.#colors.warning }] : []),
      ], 400);
    }
    if (labels) this.#titles(placed, shifted, width, height);
  }

  /** One hairline around each section. All in one stroke, however many there are. */
  #outlines(placed: Placed, camera: Camera, width: number, height: number) {
    const context = this.#context;
    context.beginPath();
    for (const box of placed.boxes) {
      const at = onScreen(box, camera);
      if (touches(at, width, height)) context.roundRect(at.x, at.y, at.width, at.height, BOX_RADIUS * camera.zoom);
    }
    context.strokeStyle = this.#colors.edge;
    context.lineWidth = 1;
    context.stroke();
  }

  #titles(placed: Placed, camera: Camera, width: number, height: number) {
    const title = textSize("title", camera.zoom);
    if (title) {
      for (const { title: text, note, ...box } of placed.boxes) {
        const at = onScreen(box, camera);
        if (!touches(at, width, height)) continue;
        const inset = BOX_PADDING * camera.zoom;
        this.#line(at.x + inset, at.y + BOX_TITLE * camera.zoom * 0.66, at.width - inset * 2, title, [{ text, color: this.#colors.ink }, ...(note ? [{ text: note, color: this.#colors.quiet }] : [])], FONT.title.weight);
      }
    }
    const group = textSize("group", camera.zoom);
    for (const { title: text, ...rect } of placed.groups) {
      const at = onScreen(rect, camera);
      if (!touches(at, width, height)) continue;
      if (group) this.#line(at.x, at.y + GROUP_TITLE * camera.zoom * 0.7, Math.max(at.width, 240), group, [{ text, color: this.#colors.ink }], FONT.group.weight);
      else if (at.width >= FAR_MIN_WIDTH) this.#line(at.x, at.y - 4, at.width, FAR_TEXT, [{ text, color: this.#colors.ink }], FONT.title.weight);
    }
  }

  #frame(canvas: Canvas, name: string, at: Rect, zoom: number, focused: boolean, text: number) {
    const context = this.#context;
    const radius = RADIUS * zoom;
    const picture = canvas.pictures[name];
    const image = picture && this.#pictures.get(`/shots/${canvas.id}/${name}`, picture.at, picture.sharp, zoom * devicePixelRatio);
    const failed = canvas.failed[name];
    if (image) {
      // Small corners cannot be seen, and clipping hundreds of frames would be the slowest part.
      const clipped = radius >= 3;
      if (clipped) {
        context.save();
        context.beginPath();
        context.roundRect(at.x, at.y, at.width, at.height, radius);
        context.clip();
      }
      // The layout may not know the picture's height yet, so it keeps its own shape and is cut off below.
      const height = at.width * (image.height / image.width);
      context.drawImage(image, 0, 0, image.width, Math.min(image.height, (image.height * at.height) / height), at.x, at.y, at.width, Math.min(height, at.height));
      if (clipped) context.restore();
    } else if (at.width > 6) {
      context.beginPath();
      context.roundRect(at.x, at.y, at.width, at.height, radius);
      context.strokeStyle = this.#colors.edge;
      context.lineWidth = 1;
      context.stroke();
      if (failed && text) this.#line(at.x + 12 * zoom, at.y + text * 2, at.width - 24 * zoom, text, [{ text: `Could not draw: ${failed.split("\n")[0]}`, color: this.#colors.warning }], 400);
    }
    if (!focused) return;
    context.beginPath();
    context.roundRect(at.x - 3, at.y - 3, at.width + 6, at.height + 6, radius + 3);
    context.strokeStyle = this.#colors.accent;
    context.lineWidth = 2;
    context.stroke();
  }

  /** Writes parts after each other on one line, cut to `room`. */
  #line(x: number, y: number, room: number, size: number, parts: { text: string; color: string }[], weight: number) {
    const context = this.#context;
    let from = x;
    for (const [index, { text, color }] of parts.entries()) {
      const left = x + room - from;
      if (left < size * 3) return;
      context.font = `${index === 0 ? weight : 400} ${size}px ${FAMILY}`;
      context.fillStyle = color;
      // Widths are kept for one size and scaled, so zooming does not measure everything again.
      const key = `${index === 0 ? weight : 400} ${text}`;
      let share = this.#textWidths.get(key);
      if (share === undefined) this.#textWidths.set(key, (share = context.measureText(text).width / size));
      const width = share * size;
      if (width <= left) context.fillText(text, from, y);
      else context.fillText(`${text.slice(0, Math.max(1, Math.floor((text.length * (left - size)) / width)))}…`, from, y);
      from += Math.min(width, left) + size * 0.8;
    }
  }
}

/** The size of a kind of text at this zoom, or 0 when it would be too small to read. */
function textSize(kind: keyof typeof FONT, zoom: number): number {
  const { room, share, most } = FONT[kind];
  const size = Math.min(most, room * zoom * share);
  return size < SMALLEST_TEXT ? 0 : size;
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
    if (x >= at.x && x <= at.x + at.width && y >= at.y - LABEL * camera.zoom && y <= at.y + at.height) return name;
  }
  return null;
}
