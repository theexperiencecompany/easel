export type Theme = "dark" | "light";
export type Frame = { width: number; height: number | null; theme: Theme };
export type Picture = { at: number; ratio: number };
export type Comment = { n: number; state: "draft" | "sent" | "taken" | "done"; frame: string | null; text: string; replies: { from: "you" | "agent"; text: string }[] };
export type Canvas = {
  id: string; title: string; api: string;
  sections: { title: string; columns: string[][] }[];
  frames: Record<string, Frame>;
  pictures: Record<string, Picture>;
  missing: Record<string, string[]>;
  waiting: boolean;
  comments: Comment[];
};
export type Rect = { x: number; y: number; width: number; height: number };
export type Placed = { frames: Map<string, Rect>; titles: { title: string; x: number; y: number }[]; bounds: Rect };

const FRAME_GAP = 64;
const LABEL = 40;
const SECTION_GAP = 200;
const UNMEASURED_HEIGHT = 320;

/** Turns sections, columns and frames into positions. Nothing can overlap, whatever the sizes. */
export function layout(canvas: Pick<Canvas, "sections" | "frames" | "pictures">, measured: Record<string, number>): Placed {
  const frames = new Map<string, Rect>();
  const titles: Placed["titles"] = [];
  let y = 0;
  let right = 0;
  for (const { title, columns } of canvas.sections) {
    const top = y;
    titles.push({ title, x: 0, y });
    let x = 0;
    let bottom = top;
    for (const column of columns) {
      let below = top;
      let width = 0;
      for (const name of column) {
        const frame = canvas.frames[name];
        if (!frame) continue;
        const picture = canvas.pictures[name];
        const height = frame.height ?? measured[name] ?? (picture ? Math.round(frame.width * picture.ratio) : UNMEASURED_HEIGHT);
        frames.set(name, { x, y: below, width: frame.width, height });
        below += height + FRAME_GAP + LABEL;
        width = Math.max(width, frame.width);
      }
      bottom = Math.max(bottom, below - FRAME_GAP - LABEL);
      if (width > 0) x += width + FRAME_GAP;
    }
    right = Math.max(right, x - FRAME_GAP);
    y = bottom + SECTION_GAP;
  }
  return { frames, titles, bounds: { x: 0, y: 0, width: Math.max(right, 1), height: Math.max(y - SECTION_GAP, 1) } };
}

export type Camera = { x: number; y: number; zoom: number };
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

/** The camera that shows all of `rect`, never above full size. */
export function fit(rect: Rect, view: { width: number; height: number }, padding: number): Camera {
  const zoom = Math.min(1, Math.max(MIN_ZOOM, Math.min((view.width - padding * 2) / rect.width, (view.height - padding * 2) / rect.height)));
  return { zoom, x: (view.width - rect.width * zoom) / 2 - rect.x * zoom, y: (view.height - rect.height * zoom) / 2 - rect.y * zoom };
}

/** Zooms while keeping the canvas point under `at` still. */
export function zoomAt(camera: Camera, at: { x: number; y: number }, factor: number): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor));
  const change = zoom / camera.zoom;
  return { zoom, x: at.x - (at.x - camera.x) * change, y: at.y - (at.y - camera.y) * change };
}

type View = { width: number; height: number };

const LIVE_ZOOM = 0.4;
const LIVE_LIMIT = 3;

/** The frames worth running: on screen, big enough to read, nearest the middle. The rest are pictures until the pointer reaches them. */
export function chooseLive(frames: Map<string, Rect>, camera: Camera, view: View): string[] {
  if (camera.zoom < LIVE_ZOOM) return [];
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
  return found.sort((a, b) => a.distance - b.distance).slice(0, LIVE_LIMIT).map(({ name }) => name);
}
