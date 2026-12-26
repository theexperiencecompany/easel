import { listen } from "./listen.ts";
import { onDesignMessage } from "./messages.ts";
import { resizeView, snap } from "./native.ts";

type Job = { job: string; url: string; width: number; height: number | null; path: string };

const FIRST_HEIGHT = 400;
const MAX_HEIGHT = 6000;

/** The hidden page: draws one design at a time and has the app take its picture. */
export function startRenderer(root: HTMLElement) {
  document.body.style.background = "transparent";
  listen("renderer", async (message) => {
    const job = message as Job;
    const error = await picture(root, job).catch((reason: unknown) => (reason instanceof Error ? reason.message : String(reason)));
    root.replaceChildren();
    await fetch(`/api/jobs/${job.job}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ error }) });
  });
}

async function picture(root: HTMLElement, { job, url, width, height, path }: Job): Promise<string | null> {
  await resizeView(width, height ?? FIRST_HEIGHT);
  const frame = document.createElement("iframe");
  frame.style.cssText = `display:block;border:0;width:${width}px;height:${height ?? FIRST_HEIGHT}px`;
  frame.src = url;

  let content = FIRST_HEIGHT;
  const error = await new Promise<string | null>((resolve) => {
    const stop = onDesignMessage((message, source) => {
      if (source !== frame.contentWindow) return;
      if (message.type === "size") content = message.height;
      else {
        stop();
        resolve(message.type === "error" ? message.text : null);
      }
    });
    root.replaceChildren(frame);
  });
  if (error) return error;

  const full = height ?? Math.min(MAX_HEIGHT, Math.max(1, content));
  if (full !== FIRST_HEIGHT && height === null) {
    frame.style.height = `${full}px`;
    await resizeView(width, full);
  }
  await new Promise((resolve) => setTimeout(resolve, 80));
  return snap(job, width, full, path);
}
