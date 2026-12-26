export type Theme = "dark" | "light";
export type Frame = { width: number; height: number | null; theme: Theme; label?: string; component?: { file: string; export: string; seed: number } };
/** `sharp` when it also exists at twice the size. */
export type Picture = { at: number; ratio: number; sharp: boolean };
export type Section = { title: string; group?: string; note?: string; columns: string[][] };
export type Comment = { n: number; state: "draft" | "sent" | "taken" | "done"; frame: string | null; text: string; replies: { from: "you" | "agent"; text: string }[] };
export type Canvas = {
  id: string; title: string; api: string;
  sections: Section[];
  frames: Record<string, Frame>;
  pictures: Record<string, Picture>;
  /** Frames whose picture is missing or old. */
  stale: string[];
  /** Why a frame could not be drawn. */
  failed: Record<string, string>;
  missing: Record<string, string[]>;
  waiting: boolean;
  comments: Comment[];
};
export type Rect = { x: number; y: number; width: number; height: number };
export type Box = Rect & { title: string; note?: string; group?: string };
export type Placed = { frames: Map<string, Rect>; boxes: Box[]; groups: { title: string; x: number; y: number }[]; bounds: Rect };
export type View = { width: number; height: number };

const FRAME_GAP = 40;
const LABEL = 32;
const BOX_PADDING = 40;
const BOX_TITLE = 56;
const BOX_GAP = 64;
const GROUP_TITLE = 140;
const GROUP_GAP = 240;
const UNMEASURED_HEIGHT = 320;
/** Rows wrap so a canvas stays about this much wider than tall, which is how windows are. */
const SHAPE = 1.6;

type Block = { width: number; height: number };

/**
 * Turns groups, sections, columns and frames into positions. Nothing can overlap, whatever the sizes:
 * a section is a box around its variations, and boxes, like the columns inside them, run across and wrap.
 */
export function layout(canvas: Pick<Canvas, "sections" | "frames" | "pictures">, measured: Record<string, number>): Placed {
  const frames = new Map<string, Rect>();
  const boxes: Box[] = [];
  const groups: Placed["groups"] = [];
  let y = 0;
  let right = 0;
  for (const run of runs(canvas.sections)) {
    if (run.group !== undefined) {
      groups.push({ title: run.group, x: 0, y });
      y += GROUP_TITLE;
    }
    const drawn = run.sections.map((section) => arrange(section, canvas, measured));
    const { places, width, height } = pack(drawn, BOX_GAP);
    for (const [index, { frames: inside, width: boxWidth, height: boxHeight }] of drawn.entries()) {
      const at = places[index] as { x: number; y: number };
      const { title, note, group } = run.sections[index] as Section;
      boxes.push({ x: at.x, y: y + at.y, width: boxWidth, height: boxHeight, title, ...(note && { note }), ...(group && { group }) });
      for (const [name, rect] of inside) frames.set(name, { ...rect, x: at.x + rect.x, y: y + at.y + rect.y });
    }
    right = Math.max(right, width);
    y += height + GROUP_GAP;
  }
  return { frames, boxes, groups, bounds: { x: 0, y: 0, width: Math.max(right, 1), height: Math.max(y - GROUP_GAP, 1) } };
}

/** Neighbouring sections of one group go together. A section without a group stands alone. */
function runs(sections: Section[]): { group?: string; sections: Section[] }[] {
  const found: { group?: string; sections: Section[] }[] = [];
  for (const section of sections) {
    const last = found.at(-1);
    if (section.group !== undefined && last?.group === section.group) last.sections.push(section);
    else found.push({ ...(section.group !== undefined && { group: section.group }), sections: [section] });
  }
  return found;
}

function arrange({ columns }: Section, canvas: Pick<Canvas, "frames" | "pictures">, measured: Record<string, number>): Block & { frames: [string, Rect][] } {
  const stacks = columns.map((column) => {
    const inside: [string, Rect][] = [];
    let y = 0;
    let width = 0;
    for (const name of column) {
      const frame = canvas.frames[name];
      if (!frame) continue;
      const picture = canvas.pictures[name];
      const height = frame.height ?? measured[name] ?? (picture ? Math.round(frame.width * picture.ratio) : UNMEASURED_HEIGHT);
      inside.push([name, { x: 0, y: y + LABEL, width: frame.width, height }]);
      y += LABEL + height + FRAME_GAP;
      width = Math.max(width, frame.width);
    }
    return { inside, width, height: Math.max(0, y - FRAME_GAP) };
  }).filter(({ inside }) => inside.length > 0);
  const { places, width, height } = pack(stacks, FRAME_GAP);
  const frames = stacks.flatMap(({ inside }, index) => inside.map(([name, rect]): [string, Rect] => {
    const at = places[index] as { x: number; y: number };
    return [name, { ...rect, x: BOX_PADDING + at.x + rect.x, y: BOX_TITLE + at.y + rect.y }];
  }));
  return { frames, width: Math.max(width, 320) + BOX_PADDING * 2, height: BOX_TITLE + height + BOX_PADDING };
}

/** Places blocks in rows, in order. */
function pack(blocks: Block[], gap: number): Block & { places: { x: number; y: number }[] } {
  const area = blocks.reduce((sum, { width, height }) => sum + (width + gap) * (height + gap), 0);
  const limit = Math.max(Math.sqrt(area * SHAPE), ...blocks.map(({ width }) => width));
  const places: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let row = 0;
  let widest = 0;
  for (const { width, height } of blocks) {
    if (x > 0 && x + width > limit) {
      x = 0;
      y += row + gap;
      row = 0;
    }
    places.push({ x, y });
    x += width + gap;
    row = Math.max(row, height);
    widest = Math.max(widest, x - gap);
  }
  return { places, width: widest, height: y + row };
}

export type Camera = { x: number; y: number; zoom: number };
export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 4;

/** The camera that shows all of `rect` in the part of the view not covered at the left and top, never above full size. */
export function fit(rect: Rect, view: View, padding: number, covered = { left: 0, top: 0 }): Camera {
  const width = view.width - covered.left;
  const height = view.height - covered.top;
  const zoom = Math.min(1, Math.max(MIN_ZOOM, Math.min((width - padding * 2) / rect.width, (height - padding * 2) / rect.height)));
  return { zoom, x: covered.left + (width - rect.width * zoom) / 2 - rect.x * zoom, y: covered.top + (height - rect.height * zoom) / 2 - rect.y * zoom };
}

/** Zooms while keeping the canvas point under `at` still. */
export function zoomAt(camera: Camera, at: { x: number; y: number }, factor: number): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor));
  const change = zoom / camera.zoom;
  return { zoom, x: at.x - (at.x - camera.x) * change, y: at.y - (at.y - camera.y) * change };
}

/** The frames on screen, nearest the middle first. */
export function inView(frames: Map<string, Rect>, camera: Camera, view: View): string[] {
  const found: { name: string; distance: number }[] = [];
  for (const [name, rect] of frames) {
    const left = rect.x * camera.zoom + camera.x;
    const top = rect.y * camera.zoom + camera.y;
    const right = left + rect.width * camera.zoom;
    const bottom = top + rect.height * camera.zoom;
    if (left > view.width || right < 0 || top > view.height || bottom < 0) continue;
    const dx = Math.max(left - view.width / 2, 0, view.width / 2 - right);
    const dy = Math.max(top - view.height / 2, 0, view.height / 2 - bottom);
    found.push({ name, distance: Math.hypot(dx, dy) });
  }
  return found.sort((a, b) => a.distance - b.distance).map(({ name }) => name);
}

const LIVE_ZOOM = 0.5;
const LIVE_LIMIT = 2;

/** The frames worth running: big enough to use, nearest the middle. The rest are pictures until the pointer reaches them. */
export const chooseLive = (visible: string[], camera: Camera) => (camera.zoom < LIVE_ZOOM ? [] : visible.slice(0, LIVE_LIMIT));
