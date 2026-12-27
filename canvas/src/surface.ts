import type { Room } from "./native.ts";
import type { Camera, Canvas, Placed, Rect } from "./layout.ts";
import { markOf, pickOf } from "./comments.ts";
import { send } from "./native.ts";

/** What the app needs to draw the canvas. Lists, not objects: there can be thousands of designs. The order is that of scene.m. */
export type Told = {
  project: string; focused: string | null; labels: boolean; bounds: number[];
  frames: (string | number | boolean | null)[][]; boxes: (string | number | null)[][]; groups: (string | number)[][];
  arrows: { points: number[]; unit: number; label: { text: string; x: number; y: number; room: number } | null }[];
};

const corners = ({ x, y, width, height }: Rect) => [x, y, width, height];
const missingNote = (missing: string[] | undefined) => (missing?.length ? `No sample data for ${missing.join(", ")}` : null);

/** `news` are the designs that changed since they were looked at. */
export function tell(canvas: Canvas, placed: Placed, focused: string | null, labels: boolean, news: string[] = []): Told {
  const isNews = new Set(news);
  const comments = Map.groupBy(canvas.comments, ({ frame }) => frame);
  return {
    project: canvas.id, focused, labels, bounds: corners(placed.bounds),
    frames: [...placed.frames].map(([name, rect]) => {
      const frame = canvas.frames[name];
      const picture = canvas.pictures[name];
      const failed = canvas.failed[name];
      return [name, ...corners(rect), rect.unit, pickOf(comments.get(name) ?? [], name) ? `${frame?.label ?? name} · Picked` : frame?.label ?? null, missingNote(canvas.missing[name]), picture?.at ?? 0, picture?.sharp ?? false, frame?.made !== undefined, failed && !picture ? `Could not draw: ${failed.split("\n")[0]}` : null, markOf(comments.get(name) ?? []), isNews.has(name)];
    }),
    boxes: placed.boxes.map(({ unit, title, note, ...rect }) => [...corners(rect), unit, title, note ?? null]),
    groups: placed.groups.map(({ title, ...rect }) => [...corners(rect), title]),
    arrows: placed.arrows.map(({ points, unit, label }) => ({ unit, points: points.flatMap(({ x, y }) => [x, y]), label: label ? { text: label.text, x: label.at.x, y: label.at.y, room: label.room } : null })),
  };
}

/** Takes the canvas to a design. */
export const goTo = (name: string) => send({ type: "go", name });

/** Which design is chosen. Said on its own, because the whole scene can be thousands of designs. */
export const showFocus = (name: string | null) => send({ type: "focus", name });
export const showScene = (told: Told) => send({ type: "scene", ...told });

/** Where this page lies over the canvas and wants the mouse: `designs` on the canvas, `boxes` on the page. `all` while the person points at things to comment on. */
export const claim = (designs: Rect[], boxes: Rect[], all: boolean, slides: boolean) => send({ type: "claim", designs: designs.map(corners), boxes: boxes.map(corners), all, slides, keeps: false });
/** For something that covers the canvas: mouse and fingers are for this page alone. */
export const claimAll = () => send({ type: "claim", designs: [], boxes: [], all: true, slides: false, keeps: true });

/** How far what lies under the pointer can still scroll: up, left, down and right. Two fingers that go another way move the canvas. */
export const scrolls = (room: Room) => send({ type: "scrolls", room });

export const onScreen = (rect: Rect, camera: Camera): Rect => ({
  x: rect.x * camera.zoom + camera.x, y: rect.y * camera.zoom + camera.y, width: rect.width * camera.zoom, height: rect.height * camera.zoom,
});

/** Its dot pulses for as long as an agent could listen, and that alone keeps a page that shows nothing new painting. */
const pulseOnce = new CSSStyleSheet();
pulseOnce.replaceSync(`
  * { animation-iteration-count: 1 !important }
  [class*="toolbarContainer"] { transition: opacity 0.14s 0.12s }
  :host([data-moving]) [class*="toolbarContainer"] { opacity: 0 !important; transition: opacity 0.06s }
`);

export function agentationRoots(): ShadowRoot[] {
  const roots = [...document.querySelectorAll("agentation-toolbar")].flatMap(({ shadowRoot }) => shadowRoot ?? []);
  for (const root of roots) if (!root.adoptedStyleSheets.includes(pulseOnce)) root.adoptedStyleSheets.push(pulseOnce);
  return roots;
}

/** Agentation's own parts on the page, whether one of them marks a place on the canvas, and whether it is on. It says so only by how its button looks. */
export function agentation(): { boxes: Rect[]; marks: boolean; isOn: boolean } {
  const hosts = [...document.querySelectorAll<HTMLElement>("agentation-toolbar, [data-agentation-root]")];
  const roots: ParentNode[] = [document, ...hosts.map(({ shadowRoot }) => shadowRoot).filter((root) => root !== null)];
  const parts = roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>('[class*="toolbarContainer"], [data-annotation-popup], [data-annotation-marker], [data-agentation-settings-panel], [data-claims]')]);
  const bar = parts.find(({ className }) => String(className).includes("toolbarContainer"));
  // Its settings are always there, and mostly out of sight. Claimed all the same, they would be a hole in the canvas.
  const boxes = parts.filter((part) => getComputedStyle(part).visibility !== "hidden").map((part) => part.getBoundingClientRect()).filter(({ width }) => width > 0).map(({ x, y, width, height }) => ({ x, y, width, height }));
  const marks = parts.some((part) => part.matches("[data-annotation-popup], [data-annotation-marker]"));
  return { boxes, marks, isOn: bar !== undefined && !String(bar.className).includes("collapsed") };
}
