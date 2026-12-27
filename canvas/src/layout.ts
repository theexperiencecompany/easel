import { type Arrow, layoutFlow, type Link } from "./flow.ts";

export type Theme = "dark" | "light";
export type Frame = { width: number; height: number | null; theme: Theme; label?: string; /** Set by the catalogue on what it added itself. */ made?: string; component?: { file: string; export: string; seed: number }; /** An image or video, not a design. */ media?: string };
/** `sharp` when it also exists at twice the size. */
export type Picture = { at: number; ratio: number; sharp: boolean };
export type Section = { title: string; group?: string; note?: string; columns: string[][] };
export type Comment = { n: number; /** A draft is held back until the person sends it. */ state: "draft" | "sent" | "taken" | "done"; frame: string | null; element: string | null; text: string; replies: { from: "you" | "agent"; text: string }[]; /** The words changed after an agent had it. */ changed: boolean; /** The person chose this design over the others of its section. */ pick: boolean };
export type Canvas = {
  id: string; title: string; api: string;
  sections: Section[];
  frames: Record<string, Frame>;
  links?: Link[];
  pictures: Record<string, Picture>;
  /** Frames whose picture is missing or old. */
  stale: string[];
  /** Why a frame could not be drawn. */
  failed: Record<string, string>;
  missing: Record<string, string[]>;
  /** When each design was last saved. A component's card is not here: it changes with the app. */
  saved: Record<string, number>;
  waiting: boolean;
  /** Who listened last, such as Claude, or empty. */
  agent: string;
  /** Goes up when it is time to ask for pictures again: all that were asked for are taken, or some became old. */
  round?: number;
  comments: Comment[];
  /** Comments go to the agent as they are written, instead of when the person sends them. */
  auto: boolean;
};
export type Rect = { x: number; y: number; width: number; height: number };
/** `unit` is how big the texts around the frames are. */
export type Box = Rect & { title: string; note?: string; unit: number };
export type Placed = { frames: Map<string, Rect & { unit: number }>; boxes: Box[]; groups: (Rect & { title: string })[]; arrows: Arrow[]; bounds: Rect };
export type View = { width: number; height: number };

const FRAME_GAP = 40;
export const LABEL = 32;
export const BOX_PADDING = 40;
export const BOX_TITLE = 56;
export const BOX_GAP = 64;
export const GROUP_TITLE = 140;
const GROUP_GAP = 240;
const UNMEASURED_HEIGHT = 320;
/** A component from the catalogue is cut off here. One endless list would push everything else out of sight. */
const COMPONENT_MOST = 1200;
/** Rows wrap so a canvas stays about this much wider than tall, which is how windows are. */
const SHAPE = 1.6;

type Block = { width: number; height: number };

/**
 * Turns groups, sections, columns and frames into positions. Nothing can overlap, whatever the sizes:
 * a section is a box around its variations, and boxes, like the columns inside them, run across and wrap.
 */
export function layout(canvas: Pick<Canvas, "sections" | "frames" | "links" | "pictures">, measured: Record<string, number>): Placed {
  const frames: Placed["frames"] = new Map();
  const boxes: Box[] = [];
  const groups: Placed["groups"] = [];
  const arrows: Arrow[] = [];
  const drawn = runs(canvas.sections).map((run) => {
    const inside = run.sections.map((section) => arrange(section, canvas, measured));
    const { places, width, height } = pack(inside, BOX_GAP);
    const title = run.group === undefined ? 0 : GROUP_TITLE;
    return { run, inside, places, title, width, height: height + title };
  });
  const { places: corners, width, height } = pack(drawn, GROUP_GAP);
  for (const [position, { run, inside, places, title, height: groupHeight, width: groupWidth }] of drawn.entries()) {
    const corner = corners[position] as { x: number; y: number };
    if (run.group !== undefined) groups.push({ title: run.group, x: corner.x, y: corner.y, width: groupWidth, height: groupHeight });
    for (const [index, { frames: own, arrows: ownArrows, unit, width: boxWidth, height: boxHeight }] of inside.entries()) {
      const at = places[index] as { x: number; y: number };
      const x = corner.x + at.x;
      const y = corner.y + title + at.y;
      const { title: name, note } = run.sections[index] as Section;
      boxes.push({ x, y, width: boxWidth, height: boxHeight, unit, title: name, ...(note && { note }) });
      const move = (point: { x: number; y: number }) => ({ x: x + point.x, y: y + point.y });
      for (const { points, label } of ownArrows) arrows.push({ unit, points: points.map(move), ...(label && { label: { ...label, at: move(label.at) } }) });
      for (const [frame, rect] of own) frames.set(frame, { ...rect, unit, x: x + rect.x, y: y + rect.y });
    }
  }
  for (const { from, to, label } of canvas.links ?? []) {
    const start = frames.get(from);
    const end = frames.get(to);
    if (start && end && sectionOf(canvas.sections, from) !== sectionOf(canvas.sections, to)) arrows.push(between(start, end, label));
  }
  return { frames, boxes, groups, arrows, bounds: { x: 0, y: 0, width: Math.max(width, 1), height: Math.max(height, 1) } };
}

const sectionOf = (sections: Section[], name: string) => sections.findIndex(({ columns }) => columns.some((column) => column.includes(name)));

/** An arrow between frames of different sections: straight across, or down and over. */
function between(start: Rect, end: Rect, text: string | undefined): Arrow {
  const right = end.x >= start.x + start.width;
  const from = { x: right ? start.x + start.width : start.x + start.width / 2, y: right ? start.y + start.height / 2 : end.y > start.y ? start.y + start.height : start.y };
  const to = { x: right ? end.x : end.x + end.width / 2, y: right ? end.y + end.height / 2 : end.y > start.y ? end.y : end.y + end.height };
  const middle = right ? { x: (from.x + to.x) / 2, y: 0 } : { x: 0, y: (from.y + to.y) / 2 };
  const corners = right ? [{ x: middle.x, y: from.y }, { x: middle.x, y: to.y }] : [{ x: from.x, y: middle.y }, { x: to.x, y: middle.y }];
  return { unit: unitOf(Math.max(start.width, end.width)), points: [from, ...corners, to], ...(text && { label: { text, at: { x: (corners[0]!.x + corners[1]!.x) / 2, y: (corners[0]!.y + corners[1]!.y) / 2 }, room: 200 } }) };
}

/** Leaves out components that were put on the canvas by the catalogue and cannot be drawn on their own. Designs always stay: their error is news. */
export function drawable(sections: Section[], frames: Canvas["frames"], failed: Canvas["failed"]): Section[] {
  return sections.flatMap((section) => {
    const columns = section.columns.map((column) => column.filter((name) => !(failed[name] && frames[name]?.made))).filter((column) => column.length > 0);
    return columns.length > 0 ? [{ ...section, columns }] : [];
  });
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

function arrange({ columns }: Section, canvas: Pick<Canvas, "frames" | "links" | "pictures">, measured: Record<string, number>): Block & { frames: [string, Rect][]; arrows: Arrow[]; unit: number } {
  const unit = unitOf(Math.max(0, ...columns.flat().map((name) => canvas.frames[name]?.width ?? 0)));
  const [padding, titleRoom, labelRoom, gap] = [BOX_PADDING * unit, BOX_TITLE * unit, LABEL * unit, FRAME_GAP * unit] as const;
  const heightOf = (name: string, { width, height, made }: Frame) => {
    const picture = canvas.pictures[name];
    const own = height ?? measured[name] ?? (picture ? Math.round(width * picture.ratio) : UNMEASURED_HEIGHT);
    return made ? Math.min(own, COMPONENT_MOST) : own;
  };
  const names = columns.flat().filter((name) => canvas.frames[name]);
  const links = (canvas.links ?? []).filter(({ from, to }) => from !== to && names.includes(from) && names.includes(to));
  if (links.length > 0) {
    const sizes = new Map(names.map((name) => { const frame = canvas.frames[name] as Frame; return [name, { width: frame.width, height: heightOf(name, frame) }]; }));
    const flow = layoutFlow(names, sizes, links, labelRoom, unit);
    const move = ({ x, y }: { x: number; y: number }) => ({ x: x + padding, y: y + titleRoom });
    return {
      frames: [...flow.places].map(([name, at]) => [name, { ...move(at), ...(sizes.get(name) as Block) }]),
      unit,
      arrows: flow.arrows.map(({ points, label }) => ({ unit, points: points.map(move), ...(label && { label: { ...label, at: move(label.at) } }) })),
      width: flow.width + padding * 2, height: titleRoom + flow.height + padding,
    };
  }
  const stacks = columns.map((column) => {
    const inside: [string, Rect][] = [];
    let y = 0;
    let width = 0;
    for (const name of column) {
      const frame = canvas.frames[name];
      if (!frame) continue;
      const height = heightOf(name, frame);
      inside.push([name, { x: 0, y: y + labelRoom, width: frame.width, height }]);
      y += labelRoom + height + gap;
      width = Math.max(width, frame.width);
    }
    return { inside, width, height: Math.max(0, y - gap) };
  }).filter(({ inside }) => inside.length > 0);
  const { places, width, height } = pack(stacks, gap);
  const frames = stacks.flatMap(({ inside }, index) => inside.map(([name, rect]): [string, Rect] => {
    const at = places[index] as { x: number; y: number };
    return [name, { ...rect, x: padding + at.x + rect.x, y: titleRoom + at.y + rect.y }];
  }));
  return { frames, arrows: [], unit, width: Math.max(width, 320) + padding * 2, height: titleRoom + height + padding };
}

/** Around big screens everything is bigger: seen whole, a desktop screen is three times as far away as a card. */
const unitOf = (width: number) => Math.min(3, Math.max(1, width / 480));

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
const MIN_ZOOM = 0.01;

/** The camera that shows all of `rect` in the part of the view not covered at the left and top, never above full size. */
export function fit(rect: Rect, view: View, padding: number, covered = { left: 0, top: 0 }): Camera {
  const width = view.width - covered.left;
  const height = view.height - covered.top;
  const zoom = Math.min(1, Math.max(MIN_ZOOM, Math.min((width - padding * 2) / rect.width, (height - padding * 2) / rect.height)));
  return { zoom, x: covered.left + (width - rect.width * zoom) / 2 - rect.x * zoom, y: covered.top + (height - rect.height * zoom) / 2 - rect.y * zoom };
}

/** How far a frame is from the middle of the view, in screen pixels. */
function distance(rect: Rect, camera: Camera, view: View): number {
  const left = rect.x * camera.zoom + camera.x;
  const top = rect.y * camera.zoom + camera.y;
  const dx = Math.max(left - view.width / 2, 0, view.width / 2 - left - rect.width * camera.zoom);
  const dy = Math.max(top - view.height / 2, 0, view.height / 2 - top - rect.height * camera.zoom);
  return Math.hypot(dx, dy);
}

/** The frames on screen, nearest the middle first. */
export function inView(frames: Map<string, Rect>, camera: Camera, view: View): string[] {
  const visible = [...frames].filter(([, rect]) => {
    const left = rect.x * camera.zoom + camera.x;
    const top = rect.y * camera.zoom + camera.y;
    return left <= view.width && top <= view.height && left + rect.width * camera.zoom >= 0 && top + rect.height * camera.zoom >= 0;
  });
  return nearestFirst(visible.map(([name]) => name), frames, camera, view);
}

/** Sorts names by how near their frames are. Names that are not on the canvas are left out. */
export function nearestFirst(names: string[], frames: Map<string, Rect>, camera: Camera, view: View): string[] {
  return names.flatMap((name) => {
    const rect = frames.get(name);
    return rect ? [{ name, far: distance(rect, camera, view) }] : [];
  }).sort((a, b) => a.far - b.far).map(({ name }) => name);
}
