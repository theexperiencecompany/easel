import { BOX_PADDING, BOX_TITLE, type Camera, type Canvas, GROUP_TITLE, LABEL, type Placed, type Rect } from "./layout.ts";
import { PictureCache } from "./pictures.ts";

const RADIUS = 12;
const BOX_RADIUS = 28;
/** Text is this share of the room the layout keeps for it, up to a full size, so it can never run into anything. */
const FONT = {
  label: { room: LABEL, share: 0.62, most: 13, weight: 400 },
  title: { room: BOX_TITLE, share: 0.56, most: 15, weight: 600 },
  link: { room: 32, share: 0.85, most: 13, weight: 500 },
  group: { room: GROUP_TITLE, share: 0.45, most: 26, weight: 700 },
} as const;
const ARROW_WIDTH = 3;
const ARROW_HEAD = 18;
const ARROW_BEND = 22;
const SMALLEST_TEXT = 6.5;
/** Far out only groups are named, at a size that can still be read. */
const FAR_TEXT = 11;
const FAR_MIN_WIDTH = 60;
/** How much further than the window is painted on each side, as a share of it. Moving inside that costs nothing. */
const MARGIN = 0.4;
/** With less than this left on a side, or this much stretched, painting the next surface begins. */
const MARGIN_LEFT = 0.25;
const STRETCH = 1.25;
/** Painting may take this much of each frame. At 120 frames a second there are 8 ms for everything. */
const SLICE_MS = 2.5;
const CHECK_EVERY = 6;
const FAMILY = "-apple-system, system-ui, sans-serif";

export type Scene = { canvas: Canvas; placed: Placed; focused: string | null; labels: boolean };

type View = { width: number; height: number };
type Surface = { element: HTMLCanvasElement; context: CanvasRenderingContext2D; camera: Camera | null; size: View };

/**
 * Draws every picture, name and outline.
 * There are two surfaces. The one on screen is only slid and scaled by the graphics chip, so moving costs nothing.
 * The other is painted a little in each frame, and takes its place once it is complete. Nothing ever waits for painting.
 */
export class Painter {
  readonly #pictures: PictureCache;
  readonly #textWidths = new Map<string, number>();
  readonly #colors: { ground: string; ink: string; quiet: string; accent: string; warning: string; edge: string; link: string };
  #shown: Surface;
  #hidden: Surface;
  #context: CanvasRenderingContext2D;
  #work: { steps: Generator<void>; camera: Camera } | null = null;
  #again = false;
  #frame = 0;
  #latest: { scene: () => Scene; camera: () => Camera; view: () => View };

  /** `latest` gives the scene, camera and window as they are at the moment of painting. */
  constructor(surfaces: [HTMLCanvasElement, HTMLCanvasElement], latest: { scene: () => Scene; camera: () => Camera; view: () => View }, onPicture: () => void) {
    const [first, second] = surfaces.map((element): Surface => {
      const context = element.getContext("2d", { alpha: false });
      if (!context) throw new Error("This web view cannot draw");
      element.style.visibility = "hidden";
      return { element, context, camera: null, size: { width: 0, height: 0 } };
    }) as [Surface, Surface];
    this.#shown = first;
    this.#hidden = second;
    this.#context = second.context;
    this.#latest = latest;
    this.#pictures = new PictureCache(onPicture);
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => style.getPropertyValue(name).trim();
    this.#colors = { ground: read("--ground"), ink: read("--ink"), quiet: read("--quiet"), accent: read("--accent"), warning: read("--warning"), edge: read("--edge"), link: read("--link") };
  }

  get busy(): boolean {
    return this.#pictures.busy || this.#work !== null;
  }

  dropWaiting() {
    this.#pictures.dropWaiting();
  }

  close() {
    cancelAnimationFrame(this.#frame);
    this.#pictures.close();
  }

  /** The camera moved. Slides what is painted, and starts on the next surface before this one runs out. */
  move(camera: Camera) {
    const { camera: painted, size, element } = this.#shown;
    if (!painted) return this.refresh();
    const view = this.#latest.view();
    const scale = camera.zoom / painted.zoom;
    const left = camera.x - painted.x * scale - size.width * MARGIN * scale;
    const top = camera.y - painted.y * scale - size.height * MARGIN * scale;
    element.style.transform = `translate3d(${left}px, ${top}px, 0) scale(${scale})`;
    if (this.#work) return;
    const right = left + size.width * (1 + MARGIN * 2) * scale - view.width;
    const bottom = top + size.height * (1 + MARGIN * 2) * scale - view.height;
    const least = Math.min(-left / view.width, -top / view.height, right / view.width, bottom / view.height);
    if (least < MARGIN_LEFT || scale > STRETCH || scale < 1 / STRETCH) this.refresh();
  }

  /** Paints everything as it is now, in slices, and shows it when it is done. */
  refresh() {
    if (this.#work) {
      this.#again = true;
      return;
    }
    const view = this.#latest.view();
    if (view.width === 0 || view.height === 0) return;
    const camera = this.#latest.camera();
    this.#context = this.#hidden.context;
    this.#work = { camera, steps: this.#paint(this.#hidden, this.#latest.scene(), camera, view) };
    // The very first time there is nothing to look at meanwhile.
    if (!this.#shown.camera) while (this.#step(Number.POSITIVE_INFINITY)) {}
    else this.#frame = requestAnimationFrame(this.#slice);
  }

  #slice = () => {
    if (this.#step(SLICE_MS)) this.#frame = requestAnimationFrame(this.#slice);
  };

  /** Paints for `budget` ms. True while there is more to do. */
  #step(budget: number): boolean {
    if (!this.#work) return false;
    const until = performance.now() + budget;
    do {
      if (this.#work.steps.next().done) {
        this.#swap(this.#work.camera);
        return false;
      }
    } while (performance.now() < until);
    return true;
  }

  #swap(camera: Camera) {
    const next = this.#hidden;
    this.#hidden = this.#shown;
    this.#shown = next;
    next.camera = camera;
    this.#work = null;
    this.move(this.#latest.camera());
    next.element.style.visibility = "visible";
    this.#hidden.element.style.visibility = "hidden";
    if (!this.#again) return;
    this.#again = false;
    this.refresh();
  }

  *#paint(surface: Surface, { canvas, placed, focused, labels }: Scene, camera: Camera, view: View): Generator<void> {
    const { context, element } = surface;
    const ratio = devicePixelRatio;
    const left = view.width * MARGIN;
    const top = view.height * MARGIN;
    const width = view.width + left * 2;
    const height = view.height + top * 2;
    if (surface.size.width !== view.width || surface.size.height !== view.height) {
      surface.size = { ...view };
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
    }
    const shifted = { zoom: camera.zoom, x: camera.x + left, y: camera.y + top };
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = this.#colors.ground;
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "medium";

    this.#outlines(placed, shifted, width, height);
    yield;
    this.#arrows(placed, shifted, width, height);
    yield;
    let drawn = 0;
    for (const [name, rect] of placed.frames) {
      const at = onScreen(rect, shifted);
      if (!touches(at, width, height)) continue;
      const label = textSize("label", camera.zoom * rect.unit);
      this.#draw(canvas, name, at, camera.zoom, name === focused, label);
      if (labels && label) {
        const note = missingNote(canvas.missing[name]);
        this.#line(at.x, at.y - label * 0.7, at.width, label, [
          { text: canvas.frames[name]?.label ?? name, color: name === focused ? this.#colors.accent : this.#colors.quiet },
          ...(note ? [{ text: note, color: this.#colors.warning }] : []),
        ], 400);
      }
      if (++drawn % CHECK_EVERY === 0) yield;
    }
    if (labels) yield* this.#titles(placed, shifted, width, height);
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

  #arrows({ arrows }: Placed, camera: Camera, width: number, height: number) {
    const context = this.#context;
    const { zoom } = camera;
    const toScreen = ({ x, y }: { x: number; y: number }) => ({ x: x * zoom + camera.x, y: y * zoom + camera.y });
    context.strokeStyle = this.#colors.link;
    context.fillStyle = this.#colors.link;
    context.lineCap = "round";
    const labels: { text: string; size: number; x: number; y: number; room: number }[] = [];
    for (const { points, label, unit } of arrows) {
      const head = Math.max(6, ARROW_HEAD * zoom * unit);
      const text = textSize("link", zoom * unit);
      context.lineWidth = Math.max(1, ARROW_WIDTH * zoom * unit);
      const corners = points.map(toScreen);
      const xs = corners.map(({ x }) => x);
      const ys = corners.map(({ y }) => y);
      const around = { x: Math.min(...xs) - 1, y: Math.min(...ys) - 1, width: Math.max(...xs) - Math.min(...xs) + 2, height: Math.max(...ys) - Math.min(...ys) + 2 };
      const [first, last, before] = [corners[0], corners.at(-1), corners.at(-2)];
      if (!first || !last || !before || !touches(around, width, height)) continue;
      const angle = Math.atan2(last.y - before.y, last.x - before.x);
      context.beginPath();
      context.moveTo(first.x, first.y);
      for (const [index, corner] of corners.slice(1, -1).entries()) {
        const next = corners[index + 2] ?? corner;
        context.arcTo(corner.x, corner.y, next.x, next.y, ARROW_BEND * zoom * unit);
      }
      context.lineTo(last.x - Math.cos(angle) * head * 0.7, last.y - Math.sin(angle) * head * 0.7);
      context.stroke();
      context.beginPath();
      context.moveTo(last.x, last.y);
      for (const side of [-1, 1]) context.lineTo(last.x - Math.cos(angle + side * 0.42) * head, last.y - Math.sin(angle + side * 0.42) * head);
      context.closePath();
      context.fill();
      if (label && text) labels.push({ text: label.text, size: text, ...toScreen(label.at), room: label.room * zoom });
    }
    for (const { text: said, size: text, x, y, room } of labels) {
      context.font = `500 ${text}px ${FAMILY}`;
      const used = Math.min(room, context.measureText(said).width + text);
      // On the line, with the ground behind it so the line does not run through the words.
      context.fillStyle = this.#colors.ground;
      context.fillRect(x - used / 2, y - text, used, text * 2);
      this.#line(x - used / 2 + text / 2, y + text * 0.35, used - text / 2, text, [{ text: said, color: this.#colors.ink }], FONT.link.weight);
    }
  }

  *#titles(placed: Placed, camera: Camera, width: number, height: number): Generator<void> {
    let drawn = 0;
    for (const { title: text, note, unit, ...box } of placed.boxes) {
      const at = onScreen(box, camera);
      const title = textSize("title", camera.zoom * unit);
      if (title && touches(at, width, height)) {
        const inset = BOX_PADDING * camera.zoom * unit;
        this.#line(at.x + inset, at.y + BOX_TITLE * camera.zoom * unit * 0.66, at.width - inset * 2, title, [{ text, color: this.#colors.ink }, ...(note ? [{ text: note, color: this.#colors.quiet }] : [])], FONT.title.weight);
        if (++drawn % (CHECK_EVERY * 4) === 0) yield;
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

  #draw(canvas: Canvas, name: string, at: Rect, zoom: number, focused: boolean, text: number) {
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
      // A screen that has the canvas's own colour would have no edge. Components do better without.
      if (!canvas.frames[name]?.made) this.#edge(at, radius);
    } else if (at.width > 6) {
      this.#edge(at, radius);
      if (failed && text) this.#line(at.x + 12 * zoom, at.y + text * 2, at.width - 24 * zoom, text, [{ text: `Could not draw: ${failed.split("\n")[0]}`, color: this.#colors.warning }], 400);
    }
    if (!focused) return;
    context.beginPath();
    context.roundRect(at.x - 3, at.y - 3, at.width + 6, at.height + 6, radius + 3);
    context.strokeStyle = this.#colors.accent;
    context.lineWidth = 2;
    context.stroke();
  }

  #edge(at: Rect, radius: number) {
    const context = this.#context;
    context.beginPath();
    context.roundRect(at.x, at.y, at.width, at.height, radius);
    context.strokeStyle = this.#colors.edge;
    context.lineWidth = 1;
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
