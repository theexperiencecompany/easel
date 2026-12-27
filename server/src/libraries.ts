import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, utimesSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ResolverFactory } from "oxc-resolver";
import { STATE } from "./paths.ts";

export type Wanted = Record<string, { names: string[]; whole: boolean }>;
export type Library = { file: string; names: string[]; whole: boolean; commonjs: boolean };
export type LibraryIndex = { libraries: Record<string, Library> };
export type LibraryBuild = {
  folder: string;
  /** Where to look packages up from, in order. */
  from: string[];
  /** Source folders to read imports from. */
  scan: string[];
  wanted: Wanted;
  /** Packages to keep every export of, because designs reach for parts the app does not use yet. */
  whole: string[];
  /** Import prefixes that are not packages, such as the app's own aliases. */
  ignore: string[];
  /** Files that replace a package, by its name. */
  standIns: Record<string, string>;
  /** Production builds of React and the rest: several times faster, without what live editing needs. */
  production: boolean;
};

/** Change this when build-libraries.ts builds differently, so nothing old is used. */
const FORMAT = 6;
const run = promisify(execFile);

/**
 * The app's packages as browser files on disk, shared by every worktree with the same lockfile.
 * The server only remembers their names.
 */
export class Libraries {
  readonly #settings: Omit<LibraryBuild, "folder" | "wanted">;
  readonly #lock: string;
  readonly #onRebuilt: () => void;
  #index: LibraryIndex = { libraries: {} };
  #folder = "";
  #building: Promise<void> | null = null;
  /** Packages a build failed on. Asking again would fail again, and hold up everything else. */
  readonly #broken = new Set<string>();
  #missing: Wanted = {};
  readonly #resolver = new ResolverFactory({ conditionNames: ["browser", "import", "module", "development", "default"], mainFields: ["browser", "module", "main"], extensions: [".mjs", ".js", ".cjs", ".json"] });

  constructor(settings: Omit<LibraryBuild, "folder" | "wanted">, lockfile: string, ownFiles: string[], onRebuilt: () => void) {
    this.#settings = settings;
    this.#onRebuilt = onRebuilt;
    const key = createHash("sha256").update(readFileSync(lockfile)).update(JSON.stringify([FORMAT, settings.production, settings.whole, Object.keys(settings.standIns)]));
    // Easel's own pages import packages too, and an update may bring new ones.
    for (const file of ownFiles) key.update(readFileSync(file));
    this.#lock = key.digest("hex").slice(0, 12);
    const latest = path.join(STATE, "libraries", this.#lock, "latest");
    if (existsSync(latest)) this.#open(readFileSync(latest, "utf8"));
  }

  /** The library, once it is built with these names in it. */
  async get(name: string, names: string[], whole: boolean): Promise<Library | null> {
    // Shared code names modules that are no package here, such as Node's own. A build takes seconds and would not find them.
    if (!this.#has(name, names, whole) && this.#exists(name)) {
      const missing = (this.#missing[name] ??= { names: [], whole: false });
      missing.names.push(...names);
      missing.whole ||= whole;
      // Several files are compiled at once, and each may miss something: wait a moment and build for all of them.
      this.#building ??= new Promise((resolve) => setTimeout(resolve, 30)).then(() => {
        const asked = Object.keys(this.#missing);
        return this.#build().catch((error: unknown) => {
          for (const each of asked) if (!(each in this.#index.libraries)) this.#broken.add(each);
          console.error(`Could not build ${asked.join(", ")}:`, error instanceof Error ? error.message.slice(0, 2000) : error);
        });
      }).finally(() => { this.#building = null; });
      await this.#building;
    }
    return this.#index.libraries[name] ?? null;
  }

  /** Names this build of the packages. */
  get build(): string {
    return `${this.#lock}/${path.basename(this.#folder)}`;
  }

  url = (base: string, library: Library) => `${base}lib/${this.build}/${library.file}`;

  /** A library's code for one worktree. The address names the build, so a page can keep it forever. */
  static async read(base: string, standIns: Record<string, string>, address: string): Promise<string | null> {
    const folder = path.join(STATE, "libraries");
    const file = path.join(folder, address);
    if (!file.startsWith(`${folder}/`) || !file.endsWith(".js") || !existsSync(file)) return null;
    return (await readFile(file, "utf8")).replace(/(["'`])\/easel-stand-in\/([^"'`]+)\1/g, (_all, _quote, name: string) => JSON.stringify(`${base}f${standIns[name]}`));
  }

  #has(name: string, names: string[], whole: boolean): boolean {
    const library = this.#index.libraries[name];
    return library !== undefined && (library.whole || (!whole && names.every((wanted) => library.names.includes(wanted))));
  }

  #exists(name: string): boolean {
    if (this.#broken.has(name)) return false;
    if (name in this.#index.libraries) return true;
    return this.#settings.from.some((folder) => /\.[cm]?js$/.test(this.#resolver.sync(folder, name).path ?? ""));
  }

  async #build() {
    const wanted: Wanted = Object.fromEntries(Object.entries(this.#index.libraries).map(([name, { names, whole }]) => [name, { names, whole }]));
    for (const [name, { names, whole }] of Object.entries(this.#missing)) wanted[name] = { names: [...new Set([...(wanted[name]?.names ?? []), ...names])], whole: whole || (wanted[name]?.whole ?? false) };
    this.#missing = {};
    const first = this.#folder === "";
    const folder = path.join(STATE, "libraries", this.#lock, createHash("sha256").update(JSON.stringify(Object.entries(wanted).map(([name, { names, whole }]) => [name, whole, [...names].sort()]).sort())).digest("hex").slice(0, 12));
    // What was built for the same wishes before, by the name it got.
    const answer = `${folder}.built`;
    let name = existsSync(answer) ? readFileSync(answer, "utf8") : "";
    if (!name || !existsSync(path.join(path.dirname(folder), name, "index.json"))) {
      const build: LibraryBuild = { ...this.#settings, scan: first ? this.#settings.scan : [], folder, wanted };
      ({ stdout: name } = await run(process.execPath, [path.join(import.meta.dirname, "build-libraries.ts"), JSON.stringify(build)], { maxBuffer: 1e8 }));
      await writeFile(answer, name);
    }
    await writeFile(path.join(STATE, "libraries", this.#lock, "latest"), name);
    const before = this.#folder;
    this.#open(name);
    if (!first && this.#folder !== before) this.#onRebuilt();
  }

  #open(name: string) {
    const folder = path.join(STATE, "libraries", this.#lock, name);
    if (!existsSync(path.join(folder, "index.json"))) return;
    this.#folder = folder;
    this.#index = JSON.parse(readFileSync(path.join(folder, "index.json"), "utf8")) as LibraryIndex;
    utimesSync(folder, new Date(), new Date());
  }
}
