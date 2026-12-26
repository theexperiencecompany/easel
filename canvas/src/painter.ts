import { BOX_PADDING, BOX_TITLE, type Camera, type Canvas, GROUP_TITLE, LABEL, type Placed, type Rect } from "./layout.ts";
import { PictureCache } from "./pictures.ts";

const RADIUS = 12;
/** Room for the line around the chosen frame. */
const RING = 6;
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
/** Side of a tile on screen, when it is new. */
const TILE = 512;
/** A layer may be shown this much smaller or bigger while the camera moves. At rest there is always one at the exact zoom. */
const STRETCH = 2;
/** The camera is at rest this long after it last moved. */
const REST_MS = 110;
/** What painting may cost in one frame. Pictures are counted too: the graphics chip has to draw them, which no clock on this side shows. */
const SLICE_MS = 2.5;
const SLICE_PICTURES = 50;
/** At rest nothing on screen moves, so a longer frame cannot be seen, and filling the window soon can. */
const REST_SLICE_MS = 10;
const REST_SLICE_PICTURES = 600;
/** While the camera moves, tiles are painted with one pixel for each of the page's own. Nobody can see more then, and it is a quarter of the work and memory. */
const MOVING_RATIO = 1;
/** The whole canvas in one small image, under everything else, so there is never nothing to see. */
const OVERVIEW = 2048;
/** Canvases kept for the next tiles, so not every one is new memory. */
const MOST_SPARE = 4;
/** This much around the window is painted ahead, as a share of a tile. A tile on the page takes its memory twice, so not more than a slow pan needs. */
const AHEAD = 0.25;
/** Pictures that arrive within this time are painted together. Each round paints whole tiles again. */
const GATHER_MS = 200;
/** Tiles further out than this many windows are let go. */
const KEEP_WINDOWS = 0.2;
const FAMILY = "-apple-system, system-ui, sans-serif";

export type Scene = { canvas: Canvas; placed: Placed; focused: string | null; labels: boolean };

type View = { width: number; height: number };
/** A square of a layer. `names` are the frames on it. */
type Tile = { x: number; y: number; canvas: HTMLCanvasElement; names: string[]; isOld: boolean };
/** Everything as it looks at one zoom, in tiles that are painted when they are needed. */
type Layer = { zoom: number; side: number; ratio: number; element: HTMLElement; tiles: Map<string, Tile> };
/** A tile being painted. `isOld` when something on it changed meanwhile. */
type Work = { steps: Generator<void>; layer: Layer; names: string[]; isOld: boolean };
type Latest = { scene: () => Scene; camera: () => Camera; view: () => View };

/**
 * Draws every picture, name and outline, the way maps do.
 * What is painted once stays, in tiles, and moving or zooming only slides and scales them, which costs nothing.
 * New tiles are painted a little in each frame. Until they are there the layer below shows, and at the very bottom one image of everything.
 */
export class Painter {
  readonly #host: HTMLElement;
  readonly #latest: Latest;
  readonly #pictures: PictureCache;
  readonly #textWidths = new Map<string, number>();
  readonly #colors: { ground: string; ink: string; quiet: string; accent: string; warning: string; edge: string; link: string };
  readonly #spare: HTMLCanvasElement[] = [];
  #index: { of: Placed; cells: Map<string, string[]> } | null = null;
  #overview: Layer | null = null;
  #shown: Layer | null = null;
  /** The layer that takes over once it fills the window. */
  #next: Layer | null = null;
  #work: Work | null = null;
  #context!: CanvasRenderingContext2D;
  #movedAt = 0;
  #frame = 0;
  #drawn = 0;
  /** Pictures that arrived and are not painted yet. */
  #new = new Set<string>();
  #gathering: ReturnType<typeof setTimeout> | undefined;
  #gatheredAt = 0;
  #longest = 0;

  /** `latest` gives the scene, camera and window as they are at the moment of painting. */
  constructor(host: HTMLElement, latest: Latest) {
    this.#host = host;
    this.#latest = latest;
    this.#pictures = new PictureCache(latest.scene().canvas.id, (names) => this.#arrived(names));
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => style.getPropertyValue(name).trim();
    this.#colors = { ground: read("--ground"), ink: read("--ink"), quiet: read("--quiet"), accent: read("--accent"), warning: read("--warning"), edge: read("--edge"), link: read("--link") };
  }

  get busy(): boolean {
    return this.#pictures.busy || this.#frame !== 0 || this.#new.size > 0;
  }

  /** Lets go of every picture, as on the first visit. */
  forget() {
    this.#pictures.forget();
    this.refresh();
  }

  dropWaiting() {
    this.#pictures.dropWaiting();
  }

  close() {
    cancelAnimationFrame(this.#frame);
    clearTimeout(this.#gathering);
    this.#pictures.close();
    for (const layer of [this.#overview, this.#shown, this.#next]) layer?.element.remove();
  }

  /** The camera moved. */
  move(camera: Camera) {
    this.#movedAt = performance.now();
    for (const layer of [this.#overview, this.#shown, this.#next]) if (layer) place(layer, camera);
    this.#wake();
  }

  /** The scene changed: everything, or only these frames. */
  refresh(names?: string[]) {
    const layers = [this.#overview, this.#shown, this.#next].filter((layer) => layer !== null);
    if (names) return this.#changed(new Set(names));
    if (this.#work) this.#work.isOld = true;
    this.#overview?.element.remove();
    this.#overview = null;
    for (const layer of layers) for (const tile of layer.tiles.values()) tile.isOld = true;
    this.#wake();
  }

  /** Pictures are there. They wait a little for others, unless these were the last. */
  #arrived(names: string[]) {
    for (const name of names) this.#new.add(name);
    clearTimeout(this.#gathering);
    this.#gathering = undefined;
    const wait = this.#pictures.busy ? GATHER_MS - (performance.now() - this.#gatheredAt) : 0;
    if (wait > 0) return void (this.#gathering = setTimeout(() => this.#arrived([]), wait));
    this.#gatheredAt = performance.now();
    const all = this.#new;
    this.#new = new Set();
    this.#changed(all);
  }

  /** These frames look different now. */
  #changed(names: Set<string>) {
    for (const layer of [this.#overview, this.#shown, this.#next]) if (layer) markOld(layer, names);
    if (this.#work?.names.some((name) => names.has(name))) this.#work.isOld = true;
    this.#wake();
  }

  #wake() {
    this.#frame ||= requestAnimationFrame(this.#tick);
  }

  /** The longest this page itself painted without a break, since last asked. */
  takeLongest(): number {
    const longest = this.#longest;
    this.#longest = 0;
    return longest;
  }

  readonly #tick = () => {
    const from = performance.now();
    this.#paintSome();
    this.#longest = Math.max(this.#longest, performance.now() - from);
  };

  #paintSome() {
    this.#frame = 0;
    this.#drawn = 0;
    const isMoving = performance.now() - this.#movedAt < REST_MS;
    const until = performance.now() + (isMoving ? SLICE_MS : REST_SLICE_MS);
    const most = isMoving ? SLICE_PICTURES : REST_SLICE_PICTURES;
    do {
      this.#work ??= this.#findWork();
      if (!this.#work) {
        // Still moving: the camera may come to rest without another word, and then the exact zoom is due.
        if (performance.now() - this.#movedAt < REST_MS) this.#wake();
        return;
      }
      if (this.#work.steps.next().done) this.#work = null;
    } while (performance.now() < until && this.#drawn < most);
    this.#wake();
  }

  /** The most useful tile to paint now, or null when all is well. */
  #findWork(): Work | null {
    const camera = this.#latest.camera();
    const view = this.#latest.view();
    if (view.width === 0 || view.height === 0) return null;
    if (!this.#overview) {
      const { bounds } = this.#latest.scene().placed;
      const zoom = Math.min(1, OVERVIEW / Math.max(bounds.width, bounds.height) / devicePixelRatio);
      this.#overview = this.#makeLayer(zoom, OVERVIEW / devicePixelRatio, camera, "first");
    }
    const isMoving = performance.now() - this.#movedAt < REST_MS;
    const fits = (layer: Layer | null) => layer !== null && (isMoving ? camera.zoom / layer.zoom < STRETCH && layer.zoom / camera.zoom < STRETCH : layer.ratio === devicePixelRatio && Math.abs(camera.zoom / layer.zoom - 1) < 0.001);
    if (fits(this.#shown)) this.#drop("#next");
    else if (!fits(this.#next)) {
      this.#drop("#next");
      this.#next = this.#makeLayer(camera.zoom, TILE, camera, "last", isMoving ? MOVING_RATIO : devicePixelRatio);
    }

    const layer = this.#next ?? this.#shown;
    if (layer) {
      const missing = nearest(layer, camera, view, 0, (tile) => !tile);
      if (missing) return this.#paintTile(layer, missing);
      if (layer === this.#next) {
        // It covers the window, so what is below it has done its part.
        this.#drop("#shown");
        this.#shown = layer;
        this.#next = null;
      }
      const old = nearest(layer, camera, view, 0, (tile) => tile?.isOld === true);
      if (old) return this.#paintTile(layer, old);
    }
    const overview = nearest(this.#overview, camera, view, Number.POSITIVE_INFINITY, (tile) => !tile || (tile.isOld && !isMoving));
    if (overview && !(isMoving && this.#overview.tiles.size > 0)) return this.#paintTile(this.#overview, overview);
    if (!layer) return null;
    this.#letGo(layer, camera, view);
    // The ring around the window, for where the camera goes next.
    const around = nearest(layer, camera, view, TILE * AHEAD, (tile) => !tile || tile.isOld);
    return around ? this.#paintTile(layer, around) : null;
  }

  #makeLayer(zoom: number, side: number, camera: Camera, at: "first" | "last", ratio = devicePixelRatio): Layer {
    const element = document.createElement("div");
    element.className = "layer";
    if (at === "first") this.#host.prepend(element);
    else this.#host.append(element);
    const layer = { zoom, side, ratio, element, tiles: new Map() };
    place(layer, camera);
    return layer;
  }

  #drop(which: "#shown" | "#next") {
    const layer = which === "#shown" ? this.#shown : this.#next;
    if (!layer) return;
    if (this.#work?.layer === layer) this.#work = null;
    for (const { canvas } of layer.tiles.values()) this.#release(canvas);
    layer.element.remove();
    if (which === "#shown") this.#shown = null;
    else this.#next = null;
  }

  #release(canvas: HTMLCanvasElement) {
    canvas.remove();
    if (this.#spare.length < MOST_SPARE) return void this.#spare.push(canvas);
    // An empty canvas gives its memory back now, and not whenever the browser cleans up.
    canvas.width = canvas.height = 0;
  }

  #letGo(layer: Layer, camera: Camera, view: View) {
    const scale = camera.zoom / layer.zoom;
    for (const [key, tile] of layer.tiles) {
      const left = tile.x * layer.side * scale + camera.x;
      const top = tile.y * layer.side * scale + camera.y;
      const side = layer.side * scale;
      if (left < view.width * (1 + KEEP_WINDOWS) && top < view.height * (1 + KEEP_WINDOWS) && left + side > -view.width * KEEP_WINDOWS && top + side > -view.height * KEEP_WINDOWS) continue;
      layer.tiles.delete(key);
      this.#release(tile.canvas);
    }
  }

  /** The frames that touch a tile, from an index of the canvas that is made once for each layout. */
  #framesOn({ zoom, side }: Layer, x: number, y: number): string[] {
    const { placed } = this.#latest.scene();
    if (this.#index?.of !== placed) this.#index = { of: placed, cells: indexOf(placed) };
    const [left, right, top, bottom] = [x * side, (x + 1) * side, y * side, (y + 1) * side].map((edge) => edge / zoom) as [number, number, number, number];
    const names = new Set<string>();
    for (let column = Math.floor(left / CELL); column <= Math.floor(right / CELL); column++) for (let row = Math.floor(top / CELL); row <= Math.floor(bottom / CELL); row++) {
      for (const name of this.#index.cells.get(`${column},${row}`) ?? []) {
        const rect = placed.frames.get(name);
        if (rect && rect.x - RING < right && rect.x + rect.width + RING > left && rect.y - LABEL * rect.unit - RING < bottom && rect.y + rect.height + RING > top) names.add(name);
      }
    }
    return [...names];
  }

  #paintTile(layer: Layer, { x, y }: { x: number; y: number }): Work {
    const names = this.#framesOn(layer, x, y);
    return { layer, names, isOld: false, steps: this.#paint(layer, x, y, names) };
  }

  *#paint(layer: Layer, x: number, y: number, names: string[]): Generator<void> {
    const { side, zoom, ratio } = layer;
    const key = `${x},${y}`;
    const pixels = Math.round(side * ratio);
    const fitting = this.#spare.findIndex(({ width }) => width === pixels);
    const canvas = (fitting === -1 ? undefined : this.#spare.splice(fitting, 1)[0]) ?? document.createElement("canvas");
    if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
    canvas.style.cssText = `left:${x * side}px;top:${y * side}px;width:${side}px;height:${side}px`;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("This web view cannot draw");
    const { canvas: project, placed, focused, labels } = this.#latest.scene();
    const camera = { zoom, x: -x * side, y: -y * side };
    const isOverview = layer === this.#overview;

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = this.#colors.ground;
    context.fillRect(0, 0, side, side);
    context.imageSmoothingQuality = "medium";
    this.#context = context;
    this.#outlines(placed, camera, side, side);
    this.#arrows(placed, camera, side, side);
    yield;
    for (const name of names) {
      const rect = placed.frames.get(name);
      if (!rect) continue;
      this.#context = context;
      const at = onScreen(rect, camera);
      const label = isOverview ? 0 : textSize("label", zoom * rect.unit);
      this.#draw(project, name, at, zoom, ratio, name === focused, label);
      if (labels && label) {
        const note = missingNote(project.missing[name]);
        this.#line(at.x, at.y - label * 0.7, at.width, label, [
          { text: project.frames[name]?.label ?? name, color: name === focused ? this.#colors.accent : this.#colors.quiet },
          ...(note ? [{ text: note, color: this.#colors.warning }] : []),
        ], 400);
      }
      this.#drawn++;
      yield;
    }
    this.#context = context;
    if (labels && !isOverview) this.#titles(placed, camera, side, side);
    yield;

    // Shown only when it is complete, in place of the one before it.
    const before = layer.tiles.get(key);
    layer.element.append(canvas);
    if (before) this.#release(before.canvas);
    layer.tiles.set(key, { x, y, canvas, names, isOld: this.#work?.isOld ?? false });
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

  #titles(placed: Placed, camera: Camera, width: number, height: number) {
    for (const { title: text, note, unit, ...box } of placed.boxes) {
      const at = onScreen(box, camera);
      const title = textSize("title", camera.zoom * unit);
      if (title && touches(at, width, height)) {
        const inset = BOX_PADDING * camera.zoom * unit;
        this.#line(at.x + inset, at.y + BOX_TITLE * camera.zoom * unit * 0.66, at.width - inset * 2, title, [{ text, color: this.#colors.ink }, ...(note ? [{ text: note, color: this.#colors.quiet }] : [])], FONT.title.weight);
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

  #draw(canvas: Canvas, name: string, at: Rect, zoom: number, ratio: number, focused: boolean, text: number) {
    const context = this.#context;
    const radius = RADIUS * zoom;
    const picture = canvas.pictures[name];
    const image = picture && this.#pictures.get(name, picture.at, picture.sharp, zoom * ratio);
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
      context.drawImage(image.image, image.x, image.y, image.width, Math.min(image.height, (image.height * at.height) / height), at.x, at.y, at.width, Math.min(height, at.height));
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

/** Side of a cell of the index, in canvas pixels. */
const CELL = 4000;

function indexOf({ frames }: Placed): Map<string, string[]> {
  const cells = new Map<string, string[]>();
  for (const [name, rect] of frames) {
    const top = rect.y - LABEL * rect.unit - RING;
    for (let column = Math.floor((rect.x - RING) / CELL); column <= Math.floor((rect.x + rect.width + RING) / CELL); column++) for (let row = Math.floor(top / CELL); row <= Math.floor((rect.y + rect.height + RING) / CELL); row++) {
      const names = cells.get(`${column},${row}`);
      if (names) names.push(name);
      else cells.set(`${column},${row}`, [name]);
    }
  }
  return cells;
}

/** Slides and scales a layer to where the camera wants it. */
function place({ element, zoom }: Layer, camera: Camera) {
  element.style.transform = `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom / zoom})`;
}

function markOld(layer: Layer, names: Set<string>) {
  for (const tile of layer.tiles.values()) if (!tile.isOld && tile.names.some((name) => names.has(name))) tile.isOld = true;
}

/** The place of a tile that `wants` picks, nearest the middle of the window, up to `beyond` pixels outside it. */
function nearest(layer: Layer, camera: Camera, view: View, beyond: number, wants: (tile: Tile | undefined) => boolean): { x: number; y: number } | null {
  if (beyond === Number.POSITIVE_INFINITY) return wants(layer.tiles.get("0,0")) ? { x: 0, y: 0 } : null;
  const side = layer.side * (camera.zoom / layer.zoom);
  const [left, right] = [-beyond, view.width + beyond].map((x) => Math.floor((x - camera.x) / side)) as [number, number];
  const [top, bottom] = [-beyond, view.height + beyond].map((y) => Math.floor((y - camera.y) / side)) as [number, number];
  let best: { x: number; y: number } | null = null;
  let least = Number.POSITIVE_INFINITY;
  for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
    if (!wants(layer.tiles.get(`${x},${y}`))) continue;
    const far = Math.hypot((x + 0.5) * side + camera.x - view.width / 2, (y + 0.5) * side + camera.y - view.height / 2);
    if (far < least) { least = far; best = { x, y }; }
  }
  return best;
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
