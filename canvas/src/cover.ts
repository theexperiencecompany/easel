import { drawCover } from "./native.ts";
import { type Camera, type Canvas, drawable, fit, layout, type Placed, type View } from "./layout.ts";
import { tell } from "./surface.ts";

const PADDING = 48;
/** On the home page a design takes at least this share of the width. When all of them would be smaller, only the first ones are shown, this wide. */
const LEAST = 0.1;
const SHARE = 0.24;

/** The picture of a project on the home page. */
export async function takeCover(job: string, project: string, width: number, height: number, path: string): Promise<string | null> {
  const response = await fetch(`/api/projects/${project}/canvas`);
  const canvas = (await response.json()) as Canvas & { error?: string };
  if (!response.ok) return canvas.error ?? "The canvas cannot be read";
  const { sections, frames, links, pictures, failed } = canvas;
  const placed = layout({ sections: drawable(sections, frames, failed), frames, ...(links && { links }), pictures }, {});
  return drawCover(job, width, height, path, tell(canvas, placed, null, false), cameraFor(placed, { width, height }));
}

/** All of it while its designs can be told apart, else the first of them, at a size where they can. */
function cameraFor({ bounds, frames }: Placed, view: View): Camera {
  const whole = fit(bounds, view, PADDING);
  const widths = [...frames.values()].map(({ width }) => width).sort((a, b) => a - b);
  const usual = widths[widths.length >> 1] ?? view.width;
  if ((usual * whole.zoom) / view.width > LEAST) return whole;
  const zoom = Math.min(1, (view.width * SHARE) / usual);
  return { zoom, x: PADDING - bounds.x * zoom, y: PADDING - bounds.y * zoom };
}
