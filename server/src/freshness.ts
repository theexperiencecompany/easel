import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Result } from "./pictures.ts";
import { type Canvas, changedAt, type Frame, type Project, pictureFile, sourceFile } from "./projects.ts";

/** Pictures recorded in an older form are taken again. */
const FORMAT = 3;
type Taken = { format: number; looks: Record<string, string>; times: Record<string, number>; ratios: Record<string, number>; sharp: Record<string, true>; failed: Record<string, string>; files: string[]; uses: Record<string, number[]> };

/** `sharp` when there is a PNG at twice the size too. */
export type Picture = { at: number; ratio: number; sharp: boolean };

const SAVE_MS = 500;

/**
 * Knows which pictures still show what the code draws: the frame has the same settings, and no file it is made of was saved since.
 * Kept on disk with the pictures, so it also holds for edits made while Easel was closed.
 */
export class Freshness {
  readonly #file: string;
  readonly #project: Project;
  readonly #taken: Taken;
  readonly #index: Map<string, number>;
  #saving: NodeJS.Timeout | undefined;

  constructor(project: Project) {
    this.#project = project;
    this.#file = path.join(path.dirname(pictureFile(project, "x")), "taken.json");
    const saved = existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, "utf8")) as Taken) : null;
    this.#taken = saved?.format === FORMAT ? saved : { format: FORMAT, looks: {}, times: {}, ratios: {}, sharp: {}, failed: {}, files: [], uses: {} };
    this.#index = new Map(this.#taken.files.map((file, index) => [file, index]));
  }

  /** Why the last try to draw a frame failed, for those where it did. */
  get failed(): Record<string, string> {
    return this.#taken.failed;
  }

  picture(name: string): Picture | null {
    const { times, ratios, sharp } = this.#taken;
    const at = times[name];
    const ratio = ratios[name];
    return at && ratio ? { at, ratio, sharp: sharp[name] ?? false } : null;
  }

  /** A frame made of these files was drawn, or failed to. */
  took(name: string, frame: Frame, files: string[], result: Result, png: boolean) {
    this.#taken.looks[name] = look(frame);
    this.#taken.times[name] = Date.now();
    delete this.#taken.sharp[name];
    if ("error" in result) this.#taken.failed[name] = result.error;
    else {
      delete this.#taken.failed[name];
      this.#taken.ratios[name] = result.height / frame.width;
      if (png) this.#taken.sharp[name] = true;
    }
    this.#taken.uses[this.#source(name, frame)] = files.map((file) => {
      const known = this.#index.get(file) ?? this.#taken.files.push(file) - 1;
      this.#index.set(file, known);
      return known;
    });
    clearTimeout(this.#saving);
    this.#saving = setTimeout(() => {
      mkdirSync(path.dirname(this.#file), { recursive: true });
      writeFileSync(this.#file, JSON.stringify(this.#taken));
    }, SAVE_MS);
  }

  /** The frames whose picture is missing or out of date. */
  stale({ frames }: Pick<Canvas, "frames">): string[] {
    // Many frames share most of their files, so each file is looked at once.
    const times: number[] = [];
    const newest = new Map<string, number>();
    const newestOf = (source: string) => {
      let at = newest.get(source);
      if (at === undefined) {
        at = changedAt(source);
        for (const file of this.#taken.uses[source] ?? []) at = Math.max(at, (times[file] ??= changedAt(this.#taken.files[file] ?? "")));
        newest.set(source, at);
      }
      return at;
    };
    return Object.entries(frames).flatMap(([name, frame]) => {
      const at = this.#taken.times[name] ?? 0;
      return at === 0 || (!this.#taken.failed[name] && !this.#taken.ratios[name]) || this.#taken.looks[name] !== look(frame) || at < newestOf(this.#source(name, frame)) ? [name] : [];
    });
  }

  #source = (name: string, frame: Frame) => sourceFile(this.#project, name, frame);
}

/** What of a frame's settings shows in its picture. Its label is drawn by the canvas. */
const look = ({ width, height, theme, component }: Frame) => JSON.stringify([width, height, theme, component]);
