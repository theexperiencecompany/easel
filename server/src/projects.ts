import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, watch } from "node:fs";
import path from "node:path";
import { STATE } from "./paths.ts";

export type Theme = "dark" | "light";
/** A real component drawn with made-up props, with no design file. */
export type ComponentSource = { file: string; export: string; seed: number; props?: Record<string, unknown> };
export type Frame = { width: number; height: number | null; theme: Theme; label?: string; component?: ComponentSource };
export type Section = { title: string; group?: string; note?: string; columns: string[][] };
export type Canvas = { title: string; api: string; sections: Section[]; frames: Record<string, Frame> };
export type Project = { id: string; slug: string; root: string; dir: string };

/** An error whose text is safe and useful to show to an agent. */
export class UserError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getProject(id: string): Project {
  const file = path.join(STATE, "projects", `${id}.json`);
  if (!/^[a-z0-9-]+$/.test(id) || !existsSync(file)) throw new UserError(404, `No project ${id}. Run: easel ls`);
  const { root, slug } = JSON.parse(readFileSync(file, "utf8")) as { root: string; slug: string };
  const dir = path.join(root, ".easel", slug);
  if (!existsSync(path.join(dir, "canvas.json"))) throw new UserError(404, `Project ${id} no longer has a canvas.json in ${dir}`);
  return { id, slug, root, dir };
}

export function readCanvas(project: Project): Canvas {
  return JSON.parse(readFileSync(path.join(project.dir, "canvas.json"), "utf8")) as Canvas;
}

export function designFile(project: Project, frame: string): string {
  return path.join(project.dir, `${frame}.tsx`);
}

/** The file a frame's look comes from: its design, or the component it draws. */
export function sourceFile(project: Project, name: string, frame: Frame | undefined): string {
  return frame?.component ? path.join(project.root, frame.component.file) : designFile(project, name);
}

export function pictureFile(project: Project, frame: string): string {
  return path.join(STATE, "shots", project.id, `${frame}.png`);
}

/** When the file last changed, or 0 when there is none. */
export function changedAt(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

/** When a frame's picture was taken and its height over width, read from the PNG's header. null when there is none. */
export function readPicture(project: Project, frame: string): { at: number; ratio: number } | null {
  const file = pictureFile(project, frame);
  const at = changedAt(file);
  if (at === 0) return null;
  const header = Buffer.alloc(24);
  const handle = openSync(file, "r");
  readSync(handle, header, 0, 24, 0);
  closeSync(handle);
  return { at, ratio: header.readUInt32BE(20) / header.readUInt32BE(16) };
}

/** Calls back with the changed file's name, once per burst. canvas.json is replaced by rename, so the folder is watched. */
export function watchProject(project: Project, onChange: (file: string) => void): () => void {
  const timers = new Map<string, NodeJS.Timeout>();
  const watcher = watch(project.dir, (_event, file) => {
    if (!file) return;
    clearTimeout(timers.get(file));
    timers.set(file, setTimeout(() => { timers.delete(file); onChange(file); }, 40));
  });
  watcher.on("error", () => watcher.close());
  return () => { watcher.close(); timers.forEach(clearTimeout); };
}
