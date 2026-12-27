import { type ChildProcess, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Scanner } from "@tailwindcss/oxide";

export type StyleAsk = { id: number; file: string; output: string; fresh: boolean; classes: string[]; sources: string[] };
export type StyleAnswer = { id: number; error: string } | { id: number; imports: string[]; files: string[]; folders: string[] };
/** The Tailwind process is kept this long after the last question. */
const QUIET_MS = 20_000;
/** What is known of a sheet besides its classes, which are on disk beside it. */
export type SheetMemory = { name: string; output: string; version: number; imports: string[]; files: string[]; folders: string[] };
type Sheet = { output: string; classes: Set<string>; imports: Set<string>; files: Set<string>; folders: string[]; version: number };

/**
 * Compiled stylesheets, on disk. Knows which classes each one has, so an edit that brings no new class costs nothing,
 * and starts the Tailwind process only for one that does.
 */
export class Styles {
  readonly #folder: string;
  readonly #extra: { sheet: string; sources: string[] };
  readonly #sheets = new Map<string, Promise<Sheet>>();
  readonly #scanner = new Scanner({ sources: [] });
  readonly #asked = new Map<number, { resolve(answer: StyleAnswer): void; reject(error: Error): void }>();
  #worker: ChildProcess | null = null;
  #count = 0;
  #quiet: NodeJS.Timeout | undefined;

  /** `sources` are folders whose classes go into `sheet`, on top of those it names itself. */
  constructor(folder: string, sheet: string, sources: string[]) {
    this.#folder = folder;
    this.#extra = { sheet, sources };
  }

  /** The compiled CSS of a stylesheet. */
  async css(file: string): Promise<string> {
    return readFile((await this.#sheet(file)).output, "utf8");
  }

  /** When the compiled CSS was last written. */
  async stamp(file: string): Promise<number> {
    return statSync((await this.#sheet(file)).output).mtimeMs;
  }

  async version(file: string): Promise<number> {
    return (await this.#sheet(file)).version;
  }

  /** Takes in a source file that was saved or is about to be used. Returns the stylesheets that changed. */
  async read(file: string): Promise<string[]> {
    const changed: string[] = [];
    let found: string[] | null = null;
    for (const [name, opening] of this.#sheets) {
      const sheet = await opening;
      if (!sheet.files.has(file) && !sheet.folders.some((folder) => file.startsWith(folder))) continue;
      found ??= this.#scanner.scanFiles([{ content: await readFile(file, "utf8"), extension: path.extname(file).slice(1) }]);
      const classes = found.filter((candidate) => !sheet.classes.has(candidate));
      if (classes.length === 0) continue;
      const before = await readFile(sheet.output, "utf8");
      await this.#ask({ file: name, output: sheet.output, fresh: false, classes });
      for (const candidate of classes) sheet.classes.add(candidate);
      if ((await readFile(sheet.output, "utf8")) === before) continue;
      sheet.version++;
      changed.push(name);
    }
    return changed;
  }

  /** A stylesheet was saved. Returns the ones that include it. */
  async edited(file: string): Promise<string[]> {
    const changed: string[] = [];
    for (const [name, opening] of [...this.#sheets]) {
      const sheet = await opening;
      if (!sheet.imports.has(file)) continue;
      this.#sheets.set(name, this.#open(name, sheet.version + 1));
      changed.push(name);
    }
    return changed;
  }

  /** What `restore` needs to go on without compiling the sheets again. */
  async remember(): Promise<SheetMemory[]> {
    const known = await Promise.all([...this.#sheets].map(async ([name, opening]) => ({ name, sheet: await opening.catch(() => null) })));
    return known.flatMap(({ name, sheet }) => (sheet ? [{ name, output: sheet.output, version: sheet.version, imports: [...sheet.imports], files: [...sheet.files], folders: sheet.folders }] : []));
  }

  restore(sheets: SheetMemory[]) {
    for (const { name, output, version, imports, files, folders } of sheets) {
      if (!existsSync(output) || !existsSync(`${output}.classes`)) continue;
      this.#sheets.set(name, Promise.resolve({ output, version, classes: new Set(readFileSync(`${output}.classes`, "utf8").split("\n")), imports: new Set(imports), files: new Set(files), folders }));
    }
  }

  close() {
    this.#worker?.kill();
    this.#worker = null;
  }

  #sheet(file: string): Promise<Sheet> {
    let sheet = this.#sheets.get(file);
    if (!sheet) {
      sheet = this.#open(file, 1);
      this.#sheets.set(file, sheet);
      sheet.catch(() => this.#sheets.delete(file));
    }
    return sheet;
  }

  async #open(file: string, version: number): Promise<Sheet> {
    const output = path.join(this.#folder, `${createHash("sha256").update(file).digest("hex").slice(0, 12)}.css`);
    const answer = await this.#ask({ file, output, fresh: true, classes: [] });
    if ("error" in answer) throw new Error(answer.error);
    return { output, version, classes: new Set(readFileSync(`${output}.classes`, "utf8").split("\n")), imports: new Set(answer.imports), files: new Set(answer.files), folders: answer.folders };
  }

  #ask(ask: Omit<StyleAsk, "id" | "sources">): Promise<StyleAnswer> {
    const id = ++this.#count;
    clearTimeout(this.#quiet);
    if (!this.#worker?.connected) {
      const worker = fork(path.join(import.meta.dirname, "build-styles.ts"), { stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [] });
      worker.on("message", (answer: StyleAnswer) => {
        const asked = this.#asked.get(answer.id);
        this.#asked.delete(answer.id);
        if ("error" in answer) asked?.reject(new Error(answer.error));
        else asked?.resolve(answer);
        if (this.#asked.size === 0) this.#quiet = setTimeout(() => this.close(), QUIET_MS).unref();
      });
      worker.on("exit", () => {
        if (this.#worker && this.#worker !== worker) return;
        this.#worker = null;
        for (const { reject } of this.#asked.values()) reject(new Error("The style compiler stopped"));
        this.#asked.clear();
      });
      worker.unref();
      worker.channel?.unref();
      this.#worker = worker;
    }
    return new Promise((resolve, reject) => {
      this.#asked.set(id, { resolve, reject });
      this.#worker?.send({ ...ask, id, sources: ask.file === this.#extra.sheet ? this.#extra.sources : [] });
    });
  }
}
