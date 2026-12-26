import { listen } from "./listen.ts";
import { onDesignMessage } from "./messages.ts";
import { resizeView, snap } from "./native.ts";

type Job = { job: string; url: string; width: number; height: number | null; path: string; gallery: Record<string, unknown> | null };

const FIRST_HEIGHT = 400;
const MAX_HEIGHT = 6000;
const GALLERY_USES = 60;

/** The hidden page: draws one design at a time and has the app take its picture. */
export function startRenderer(root: HTMLElement) {
  document.body.style.background = "transparent";
  const frames = new Frames(root);
  listen("renderer", async (message) => {
    const job = message as Job;
    const error = await picture(frames, job).catch((reason: unknown) => (reason instanceof Error ? reason.message : String(reason)));
    if (error !== null || !job.gallery) frames.clear();
    await fetch(`/api/jobs/${job.job}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ error }) });
  });
}

async function picture(frames: Frames, { job, url, width, height, path, gallery }: Job): Promise<string | null> {
  const { frame, isNew } = frames.get(url, gallery !== null);
  await size(frame, width, height ?? FIRST_HEIGHT);
  if (isNew && gallery) await answer(frame, "gallery");
  const answered = answer(frame, "ready");
  if (gallery) (frame.contentWindow as unknown as { __EASEL__: { next(job: unknown): void } }).__EASEL__.next(gallery);
  const { error, height: content } = await answered;
  if (error !== null) return error;
  const full = height ?? Math.min(MAX_HEIGHT, Math.max(1, content));
  await size(frame, width, full);
  // Two frames: one for the new size to reach the design, one for it to be on screen.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return snap(job, width, full, path);
}

let viewSize = "";
async function size(frame: HTMLIFrameElement, width: number, height: number) {
  frame.style.width = `${width}px`;
  frame.style.height = `${height}px`;
  if (viewSize === `${width}x${height}`) return;
  viewSize = `${width}x${height}`;
  await resizeView(width, height);
}

/** Waits for a design to say `type`, and for the height of its content. */
function answer(frame: HTMLIFrameElement, type: "ready" | "gallery"): Promise<{ error: string | null; height: number }> {
  let height = FIRST_HEIGHT;
  return new Promise((resolve) => {
    const stop = onDesignMessage((message, source) => {
      if (source !== frame.contentWindow) return;
      if (message.type === "size") height = message.height;
      else if (message.type === type || message.type === "error") {
        stop();
        if (message.type === "ready") height = message.height ?? height;
        resolve({ error: message.type === "error" ? message.text : null, height });
      }
    });
  });
}

/** The page in use. A gallery page draws many components, and is replaced now and then so what they leave behind cannot pile up. */
class Frames {
  readonly #root: HTMLElement;
  #kept: { url: string; frame: HTMLIFrameElement; uses: number } | null = null;

  constructor(root: HTMLElement) {
    this.#root = root;
  }

  get(url: string, keep: boolean): { frame: HTMLIFrameElement; isNew: boolean } {
    if (keep && this.#kept?.url === url && this.#kept.uses++ < GALLERY_USES) return { frame: this.#kept.frame, isNew: false };
    const frame = document.createElement("iframe");
    frame.style.cssText = "display:block;border:0";
    frame.src = url;
    this.#root.replaceChildren(frame);
    this.#kept = keep ? { url, frame, uses: 1 } : null;
    return { frame, isNew: true };
  }

  clear() {
    this.#root.replaceChildren();
    this.#kept = null;
  }
}
