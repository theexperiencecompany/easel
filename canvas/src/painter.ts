import { type Color, type Drawing, Gpu, KIND, readColor, Shapes } from "./gpu.ts";
import { BOX_GAP, BOX_PADDING, BOX_TITLE, type Camera, type Canvas, GROUP_TITLE, LABEL, type Placed, type Rect, type View } from "./layout.ts";
import { Pictures } from "./pictures.ts";
import { Text } from "./text.ts";

const RADIUS = 12;
/** Room for the line around the chosen frame. */
const RING = 3;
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
/** Straight pieces in the bend of an arrow. */
const BEND_PIECES = 6;
const SMALLEST_TEXT = 6.5;
/** Far out only groups are named, at a size that can still be read. */
const FAR_TEXT = 11;
const FAR_MIN_WIDTH = 60;
/** Such a name needs this much of its size between two boxes. */
const FAR_ROOM = 0.7;
/** The camera is at rest this long after it last moved. */
const REST_MS = 110;
/** After this long at rest, only what is on screen keeps its sharp pictures. */
const TIDY_MS = 4000;
/** Things are made ready for this share of the window on each side of it, and as long as the zoom stays within this factor. */
const AROUND = 0.5;
const ZOOM_KEEPS = 1.2;

export type Scene = { canvas: Canvas; placed: Placed; focused: string | null; labels: boolean };
type Latest = { scene: () => Scene; camera: () => Camera; view: () => View };
type Part = { text: string; color: Color };
/** What lies on the graphics chip, and the camera it was made for. */
type Made = Scene & Camera & { size: View; ratio: number; isMoving: boolean; words: Camera & { size: View } };

/**
 * Draws every picture, name and outline.
 * All of it lies on the graphics chip, so a frame mostly says where the camera is, however much there is to see.
 */
export class Painter {
  readonly #element = document.createElement("canvas");
  readonly #latest: Latest;
  readonly #gpu: Gpu;
  readonly #pictures: Pictures;
  readonly #text: Text;
  readonly #colors: Record<"ground" | "ink" | "quiet" | "accent" | "warning" | "edge" | "link", Color>;
  /** Under the pictures, and over them. */
  readonly #below = new Shapes();
  readonly #above = new Shapes();
  readonly #lines = new Shapes();
  readonly #marks = new Shapes();
  #still: Drawing;
  #moving: Drawing;
  #made: Made | null = null;
  #units: { of: Placed; largest: number } | null = null;
  readonly #resized = new ResizeObserver(() => this.#draw());
  readonly #stop = new AbortController();
  #movedAt = Number.NEGATIVE_INFINITY;
  #frame = 0;
  #rest: ReturnType<typeof setTimeout> | undefined;
  #longest = 0;

  /** `latest` gives the scene, camera and window as they are at the moment of painting. */
  constructor(host: HTMLElement, latest: Latest) {
    this.#latest = latest;
    host.append(this.#element);
    this.#gpu = new Gpu(this.#element);
    this.#pictures = new Pictures(latest.scene().canvas.id, this.#gpu, () => this.#wake());
    this.#text = new Text(this.#gpu);
    this.#still = this.#gpu.makeDrawing();
    this.#moving = this.#gpu.makeDrawing();
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => readColor(style.getPropertyValue(`--${name}`).trim());
    this.#colors = { ground: read("ground"), ink: read("ink"), quiet: read("quiet"), accent: read("accent"), warning: read("warning"), edge: read("edge"), link: read("link") };
    this.#resized.observe(host.parentElement ?? host);
    const { signal } = this.#stop;
    this.#element.addEventListener("webglcontextlost", (event) => event.preventDefault(), { signal });
    this.#element.addEventListener("webglcontextrestored", () => {
      this.#gpu.setUp();
      this.#text.setUp();
      this.#still = this.#gpu.makeDrawing();
      this.#moving = this.#gpu.makeDrawing();
      this.forget();
    }, { signal });
    // Also when the window goes to a screen with other pixels.
    window.addEventListener("resize", () => this.#wake(), { signal });
  }

  get busy(): boolean {
    return this.#pictures.busy || this.#frame !== 0;
  }

  /** Lets go of every picture, as on the first visit. */
  forget() {
    this.#pictures.forget();
    this.#made = null;
    this.#wake();
  }

  close() {
    cancelAnimationFrame(this.#frame);
    clearTimeout(this.#rest);
    this.#stop.abort();
    this.#resized.disconnect();
    this.#pictures.close();
    this.#gpu.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.#element.remove();
  }

  /** The camera moved. Called while the browser makes a frame, so it is drawn into that one: waiting for the next is a lag one can feel. */
  move() {
    this.#movedAt = performance.now();
    clearTimeout(this.#rest);
    this.#rest = setTimeout(() => this.#settle(), REST_MS);
    this.#paint();
  }

  /** The scene changed. */
  refresh() {
    this.#wake();
  }

  /** The longest this page itself painted without a break, since last asked. */
  takeLongest(): number {
    const longest = this.#longest;
    this.#longest = 0;
    return longest;
  }

  /** At rest everything goes on whole pixels, and later what is out of sight goes. */
  #settle() {
    this.#wake();
    this.#rest = setTimeout(() => this.#pictures.trim(0), TIDY_MS);
  }

  #wake() {
    this.#frame ||= requestAnimationFrame(() => this.#paint());
  }

  #paint() {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    const from = performance.now();
    this.#draw();
    this.#longest = Math.max(this.#longest, performance.now() - from);
  }

  #draw() {
    const { width, height } = this.#latest.view();
    if (width === 0 || height === 0 || this.#gpu.gl.isContextLost()) return;
    const ratio = devicePixelRatio;
    const isMoving = performance.now() - this.#movedAt < REST_MS;
    const scene = this.#latest.scene();
    const { x, y, zoom } = this.#latest.camera();
    // From here on everything is in pixels of the screen.
    const camera = { x: x * ratio, y: y * ratio, zoom: zoom * ratio };
    const size = { width: Math.round(width * ratio), height: Math.round(height * ratio) };

    // Moving only slides what lies on the graphics chip already. Going through thousands of designs for each frame is what made it stutter.
    const made = this.#made;
    const isSame = made !== null && made.ratio === ratio && made.canvas === scene.canvas && made.placed === scene.placed && made.focused === scene.focused && made.labels === scene.labels;
    const holds = isSame && isMoving === made.isMoving && !this.#pictures.hasNews && !this.#text.isWaiting && covers(made, camera, size);
    let waits = false;
    if (!holds) waits = this.#makePictures(scene, camera, size, ratio, isMoving);
    if (!holds || made.words.zoom !== camera.zoom || !covers(made.words, camera, size)) this.#makeWords(scene, camera, size, ratio);

    const words = (this.#made as Made).words;
    this.#gpu.begin(camera, { x: camera.x - words.x, y: camera.y - words.y }, size, this.#colors.ground, !isMoving);
    this.#gpu.paint(this.#still, 0, 1);
    this.#gpu.paint(this.#moving, 0, 1);
    this.#gpu.paint(this.#still, 1, this.#still.parts.length);
    this.#gpu.paint(this.#moving, 1, 3);
    if (waits || this.#text.isWaiting) this.#wake();
  }

  /** What only has a place on the canvas: outlines and pictures, for the window and some way around it. Whether more waits for the next frame. */
  #makePictures(scene: Scene, camera: Camera, size: View, ratio: number, isMoving: boolean): boolean {
    const { canvas, placed } = scene;
    this.#below.count = this.#above.count = 0;
    this.#pictures.start(isMoving);
    const room = around(size);
    for (const box of placed.boxes) if (inside(onScreen(box, camera), size, room)) this.#below.add(KIND.ring, box.x, box.y, box.width, box.height, BOX_RADIUS, ratio, this.#colors.edge);
    const middle = { x: size.width / 2, y: size.height / 2 };
    for (const [name, rect] of placed.frames) {
      const at = onScreen(rect, camera);
      if (inside(at, size, room)) this.#picture(canvas, name, rect, at, camera.zoom, ratio, Math.hypot(at.x + at.width / 2 - middle.x, at.y + at.height / 2 - middle.y));
    }
    this.#gpu.fill(this.#still, [{ shapes: this.#below, sheet: null }, ...this.#pictures.sheets.map(({ shapes, texture }) => ({ shapes, sheet: texture })), { shapes: this.#above, sheet: null }]);
    this.#made = { ...scene, ...camera, size, ratio, isMoving, words: this.#made?.words ?? { ...camera, size } };
    return this.#pictures.end(isMoving);
  }

  /** What has a size on the screen, whatever the zoom: arrows, words and the line around the chosen design. */
  #makeWords(scene: Scene, camera: Camera, size: View, ratio: number) {
    const { canvas, placed, focused, labels } = scene;
    const zoom = camera.zoom / ratio;
    this.#lines.count = this.#marks.count = 0;
    this.#text.start();
    this.#arrows(placed, camera, size, ratio);
    const chosen = focused === null ? undefined : placed.frames.get(focused);
    if (chosen) this.#marks.add(KIND.ring, chosen.x - RING / zoom, chosen.y - RING / zoom, chosen.width + (RING * 2) / zoom, chosen.height + (RING * 2) / zoom, RADIUS + RING / zoom, 2 * ratio, this.#colors.accent);
    if (labels && textSize("label", zoom * this.#largest(placed))) this.#labels(canvas, placed, focused, camera, zoom, size, ratio);
    if (labels) this.#titles(placed, camera, zoom, size, ratio);
    this.#gpu.fill(this.#moving, [{ shapes: this.#lines, sheet: null }, { shapes: this.#marks, sheet: null }, { shapes: this.#text.shapes, sheet: this.#text.sheet }]);
    (this.#made as Made).words = { ...camera, size };
  }

  #largest(placed: Placed): number {
    if (this.#units?.of !== placed) this.#units = { of: placed, largest: Math.max(1, ...placed.boxes.map(({ unit }) => unit)) };
    return this.#units.largest;
  }

  #labels(canvas: Canvas, placed: Placed, focused: string | null, camera: Camera, zoom: number, size: View, ratio: number) {
    const room = around(size);
    for (const [name, rect] of placed.frames) {
      const label = textSize("label", zoom * rect.unit) * ratio;
      if (!label) continue;
      const at = onScreen(rect, camera);
      if (!inside({ ...at, y: at.y - LABEL * rect.unit * camera.zoom, height: at.height + LABEL * rect.unit * camera.zoom }, size, room)) continue;
      const note = missingNote(canvas.missing[name]);
      this.#line(at.x, at.y - label * 0.7, at.width, label, ratio, [
        { text: canvas.frames[name]?.label ?? name, color: name === focused ? this.#colors.accent : this.#colors.quiet },
        ...(note ? [{ text: note, color: this.#colors.warning }] : []),
      ], FONT.label.weight);
      const failed = canvas.pictures[name] ? undefined : canvas.failed[name];
      if (failed) this.#line(at.x + 12 * zoom, at.y + label * 2, at.width - 24 * zoom, label, ratio, [{ text: `Could not draw: ${failed.split("\n")[0]}`, color: this.#colors.warning }], 400);
    }
  }

  #picture(canvas: Canvas, name: string, rect: Rect, at: Rect, zoom: number, ratio: number, far: number) {
    const picture = canvas.pictures[name];
    const piece = picture && this.#pictures.get(name, picture.at, picture.sharp, zoom, far, rect.width * rect.height);
    if (piece) {
      // The layout may not know the picture's height yet, so it keeps its own shape and is cut off below.
      const full = rect.width * piece.ratio;
      const height = Math.min(full, rect.height);
      piece.sheet.shapes.add(KIND.picture, rect.x, rect.y, rect.width, height, RADIUS, 0, undefined, piece.u0, piece.v0, piece.u1, piece.v0 + (piece.v1 - piece.v0) * (height / full));
      // A screen that has the canvas's own colour would have no edge. Components do better without.
      if (!canvas.frames[name]?.made) this.#above.add(KIND.ring, rect.x, rect.y, rect.width, rect.height, RADIUS, ratio, this.#colors.edge);
      return;
    }
    if (at.width <= 6 * ratio) return;
    this.#above.add(KIND.ring, rect.x, rect.y, rect.width, rect.height, RADIUS, ratio, this.#colors.edge);
  }

  #arrows({ arrows }: Placed, camera: Camera, size: View, ratio: number) {
    const color = this.#colors.link;
    const near = around(size);
    for (const { points, label, unit } of arrows) {
      const xs = points.map(({ x }) => x);
      const ys = points.map(({ y }) => y);
      const [left, top] = [Math.min(...xs), Math.min(...ys)];
      if (!inside(onScreen({ x: left - ARROW_HEAD * unit, y: top - ARROW_HEAD * unit, width: Math.max(...xs) - left + ARROW_HEAD * unit * 2, height: Math.max(...ys) - top + ARROW_HEAD * unit * 2 }, camera), size, near)) continue;
      const wide = Math.max(ratio, ARROW_WIDTH * camera.zoom * unit);
      const path = bend(points, ARROW_BEND * unit);
      for (const [index, to] of path.entries()) {
        const from = path[index - 1];
        if (from) this.#lines.add(KIND.line, from.x, from.y, to.x, to.y, wide, 0, color);
      }
      const [before, last] = [path.at(-2), path.at(-1)];
      if (!before || !last) continue;
      const angle = Math.atan2(last.y - before.y, last.x - before.x);
      const head = Math.max((6 * ratio) / camera.zoom, ARROW_HEAD * unit);
      for (const side of [-0.6, 0.6]) this.#lines.add(KIND.line, last.x, last.y, last.x - Math.cos(angle + side) * head, last.y - Math.sin(angle + side) * head, wide, 0, color);

      const text = textSize("link", (camera.zoom / ratio) * unit) * ratio;
      if (!label || !text) continue;
      const middle = { x: label.at.x * camera.zoom + camera.x, y: label.at.y * camera.zoom + camera.y };
      const width = Math.min(label.room * camera.zoom, this.#text.measure(label.text, text, ratio, FONT.link.weight));
      const isLevel = points.some((to, index) => index > 0 && points[index - 1]?.y === to.y && to.y === label.at.y);
      // Above the arrow. Where it runs up or down the words stand on it, with the ground behind them.
      if (!isLevel) this.#lines.add(KIND.fill, middle.x - width / 2 - text / 2, middle.y - text, width + text, text * 2, 0, 0, this.#colors.ground);
      this.#line(middle.x - width / 2, isLevel ? middle.y - wide / 2 - text * 0.55 : middle.y + text * 0.35, width + 1, text, ratio, [{ text: label.text, color: this.#colors.ink }], FONT.link.weight);
    }
  }

  #titles(placed: Placed, camera: Camera, zoom: number, size: View, ratio: number) {
    const { ink, quiet } = this.#colors;
    // The gaps between boxes follow the largest of them.
    const largest = this.#largest(placed);
    const room = around(size);
    for (const { title: text, note, unit, ...box } of placed.boxes) {
      const title = textSize("title", zoom * unit) * ratio;
      const at = onScreen(box, camera);
      // Too far out for its own title, and nobody else names it: above the box, while there is room between the boxes.
      if (!title && placed.groups.length === 0 && at.width >= FAR_MIN_WIDTH * ratio && BOX_GAP * camera.zoom * largest >= FAR_TEXT * ratio * FAR_ROOM && inside({ ...at, y: at.y - FAR_TEXT * ratio * 2, height: at.height + FAR_TEXT * ratio * 2 }, size, room)) this.#line(at.x, at.y - 4 * ratio, at.width, FAR_TEXT * ratio, ratio, [{ text, color: ink }], FONT.title.weight);
      if (!title || !inside(at, size, room)) continue;
      const inset = BOX_PADDING * camera.zoom * unit;
      this.#line(at.x + inset, at.y + BOX_TITLE * camera.zoom * unit * 0.66, at.width - inset * 2, title, ratio, [{ text, color: ink }, ...(note ? [{ text: note, color: quiet }] : [])], FONT.title.weight);
    }
    const group = textSize("group", zoom) * ratio;
    for (const { title: text, ...rect } of placed.groups) {
      const at = onScreen(rect, camera);
      if (!inside({ ...at, y: at.y - FAR_TEXT * ratio * 2, height: at.height + FAR_TEXT * ratio * 2 }, size, room)) continue;
      if (group) this.#line(at.x, at.y + GROUP_TITLE * camera.zoom * 0.7, Math.max(at.width, 240 * ratio), group, ratio, [{ text, color: ink }], FONT.group.weight);
      else if (at.width >= FAR_MIN_WIDTH * ratio) this.#line(at.x, at.y - 4 * ratio, at.width, FAR_TEXT * ratio, ratio, [{ text, color: ink }], FONT.title.weight);
    }
  }

  /** Writes parts after each other on one line, cut to `room`. */
  #line(x: number, y: number, room: number, size: number, ratio: number, parts: Part[], weight: number) {
    let from = x;
    for (const [index, { text, color }] of parts.entries()) {
      const left = x + room - from;
      if (left < size * 3) return;
      from += this.#text.write(text, from, y, left, size, ratio, index === 0 ? weight : 400, color) + size * 0.8;
    }
  }
}

/** The corners of a line, rounded. */
function bend(points: { x: number; y: number }[], radius: number): { x: number; y: number }[] {
  return points.flatMap((corner, index) => {
    const [before, after] = [points[index - 1], points[index + 1]];
    if (!before || !after) return [corner];
    const far = (to: { x: number; y: number }) => Math.hypot(to.x - corner.x, to.y - corner.y);
    const cut = Math.min(radius, far(before) / 2, far(after) / 2);
    if (cut === 0) return [corner];
    const towards = (to: { x: number; y: number }) => ({ x: corner.x + ((to.x - corner.x) * cut) / far(to), y: corner.y + ((to.y - corner.y) * cut) / far(to) });
    const [start, end] = [towards(before), towards(after)];
    return Array.from({ length: BEND_PIECES + 1 }, (_, piece) => {
      const share = piece / BEND_PIECES;
      const mix = (a: number, b: number, c: number) => (1 - share) ** 2 * a + 2 * (1 - share) * share * b + share ** 2 * c;
      return { x: mix(start.x, corner.x, end.x), y: mix(start.y, corner.y, end.y) };
    });
  });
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

/** How far around the window things are made ready, so moving there needs nothing new. */
const around = ({ width, height }: View): View => ({ width: width * AROUND, height: height * AROUND });
const inside = ({ x, y, width, height }: Rect, view: View, room: View) => x < view.width + room.width && y < view.height + room.height && x + width > -room.width && y + height > -room.height;

/** Whether what was made for one camera has all another one sees, at nearly the same size. */
function covers(made: Camera & { size: View }, camera: Camera, size: View): boolean {
  const change = camera.zoom / made.zoom;
  if (change > ZOOM_KEEPS || change < 1 / ZOOM_KEEPS) return false;
  const room = around(made.size);
  // The window's corners, as pixels of the screen it was made for.
  const [left, top] = [(0 - camera.x) / change + made.x, (0 - camera.y) / change + made.y];
  return left >= -room.width && top >= -room.height && left + size.width / change <= made.size.width + room.width && top + size.height / change <= made.size.height + room.height;
}

/** The frame at a point on screen, its name included, or null. */
export function frameAt(placed: Placed, camera: Camera, x: number, y: number): string | null {
  for (const [name, rect] of placed.frames) {
    const at = onScreen(rect, camera);
    if (x >= at.x && x <= at.x + at.width && y >= at.y - LABEL * camera.zoom && y <= at.y + at.height) return name;
  }
  return null;
}
