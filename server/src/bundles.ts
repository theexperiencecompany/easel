import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Plugin, rolldown } from "rolldown";
import type { Compiler } from "./compiler.ts";
import { STATE } from "./paths.ts";
import { changedAt, designFile, getProject, type Project, readCanvas } from "./projects.ts";

/** What a build knows of one design: the file its page starts with, and the places in `files` of those it is made of. */
type Design = { file: string; uses: number[] };
type Build = { packages: string; designs: Record<string, Design>; /** Designs with a module that does not load. They load one by one, so that what they say is what the live page says. */ plain: string[]; files: [file: string, stamp: string][] };

const INDEX = "index.json";
/** Files of earlier builds a page may still be loading are kept this long. */
const KEEP_MS = 60_000;

/**
 * All designs of a project in a few files, for their pictures. A design is hundreds of modules, and a page that
 * asks for each takes seconds. What the designs share is one file that a browser keeps.
 * The text of every module comes from the compiler, so a picture shows what the live page does.
 */
export class Bundles {
  readonly #compiler: Compiler;
  readonly #load: (address: string) => Promise<string>;
  readonly #builds = new Map<string, Build>();
  readonly #running = new Map<string, Promise<void>>();

  /** `load` gives the code at an address of the compiler. */
  constructor(compiler: Compiler, load: (address: string) => Promise<string>) {
    this.#compiler = compiler;
    this.#load = load;
  }

  static folder = (project: Project) => path.join(STATE, "cache", "stills", project.id);

  /** The name of the file a design's page starts with, built anew if anything it is made of was saved. Null when it has to load module by module. */
  async start(project: Project, frame: string): Promise<string | null> {
    // One that was building when this was asked may have begun before the last save.
    for (let turn = 0; turn < 3; turn++) {
      const known = await this.#fresh(project, frame);
      if (known) return known === "plain" ? null : known;
      const built = await this.#start(project).then(() => true, (error: unknown) => { console.error("Designs load one by one:", error); return false; });
      if (!built) return null;
    }
    return null;
  }

  /** The same for someone who clicked and waits: what was built last, at once, also when something was saved since. The page starts over once the new one is there. */
  async quick(project: Project, frame: string): Promise<string | null> {
    const build = this.#open(project);
    const design = build?.designs[frame];
    if (!build || !design || build.packages !== this.#compiler.packages || build.plain.includes(frame) || !existsSync(path.join(Bundles.folder(project), design.file))) return this.start(project, frame);
    void this.#fresh(project, frame).then((known) => (known ? undefined : this.#start(project))).catch((error: unknown) => console.error("After a click:", error));
    return design.file;
  }

  /** Builds anew at once what these files are part of: the pictures of it are asked for next. */
  saved(files: string[]) {
    for (const [id, build] of this.#builds) if (files.some((file) => build.files.some(([known]) => known === file))) this.#start(getProject(id)).catch((error: unknown) => console.error("After a save:", error));
  }

  #start(project: Project): Promise<void> {
    let running = this.#running.get(project.id);
    if (!running) this.#running.set(project.id, (running = this.#build(project).finally(() => this.#running.delete(project.id))));
    return running;
  }

  /** Every file of the worktree a design is made of, or null when that is not known. */
  parts(project: Project, frame: string): string[] | null {
    const build = this.#open(project);
    // One that does not load may be made of more than could be followed. The compiler knows as much as the page got to.
    if (build?.plain.includes(frame)) return null;
    return build?.designs[frame]?.uses.flatMap((use) => build.files[use]?.[0] ?? []).filter((file) => file.startsWith(`${project.root}/`) && !file.includes("/node_modules/")) ?? null;
  }

  #open(project: Project): Build | undefined {
    const file = path.join(Bundles.folder(project), INDEX);
    if (!this.#builds.has(project.id) && existsSync(file)) this.#builds.set(project.id, JSON.parse(readFileSync(file, "utf8")) as Build);
    return this.#builds.get(project.id);
  }

  async #fresh(project: Project, frame: string): Promise<string | null> {
    const build = this.#open(project);
    const design = build?.designs[frame];
    if (!build || !design || build.packages !== this.#compiler.packages) return null;
    const stamps = await Promise.all(design.uses.map(async (use) => {
      const [file, stamp] = build.files[use] as [string, string];
      return (await this.#compiler.stamp(file)) === stamp;
    }));
    if (!stamps.every(Boolean)) return null;
    return build.plain.includes(frame) ? "plain" : design.file;
  }

  async #build(project: Project) {
    const { frames } = readCanvas(project);
    const names = Object.keys(frames).filter((name) => existsSync(designFile(project, name)));
    const { base } = this.#compiler;
    const entry = (name: string) => `${base}entry/${project.id}/${name}.js`;
    const stamps = new Map<string, string>();
    /** Modules that do not load, or lack something that is imported from them. */
    const bad = new Set<string>();
    const own = `${base}f${project.dir}/`;
    const plugin: Plugin = {
      name: "easel-bundles",
      resolveId: (from, importer) => (from.startsWith("data:") ? from : from.startsWith("/") ? from.replace(/\?t=\d+$/, "") : importer ? path.posix.join(path.posix.dirname(importer), from) : null),
      load: async (address) => {
        const file = fileAt(base, address);
        // Read before the code: a save in between must not go unnoticed.
        if (file) stamps.set(file, await this.#compiler.stamp(file));
        if (address.startsWith("data:")) return { code: decodeURIComponent(address.slice(address.indexOf(",") + 1)), moduleType: "js" };
        try {
          const code = await this.#load(address);
          return { code: code.includes("import.meta.url") ? code.replaceAll("import.meta.url", `(location.origin + ${JSON.stringify(address)})`) : code, moduleType: "js" };
        } catch {
          bad.add(address);
          return { code: "export {};", moduleType: "js" };
        }
      },
    };
    const folder = Bundles.folder(project);
    mkdirSync(folder, { recursive: true });
    for (const name of names) stamps.set(designFile(project, name), await this.#compiler.stamp(designFile(project, name)));
    const input = Object.fromEntries(names.map((name) => [name, entry(name)]));
    const uses = new Map<string, string[]>();
    const write = async (shimMissingExports: boolean) => {
      const bundle = await rolldown({ input, plugins: [plugin], platform: "browser", treeshake: false, logLevel: "silent", shimMissingExports });
      try {
        return await bundle.write({
          dir: folder, format: "esm", entryFileNames: "[name]-[hash].js", chunkFileNames: "shared-[hash].js", sourcemap: false, minify: false, comments: false,
          // A stylesheet or a store that starts in another order is another design.
          strictExecutionOrder: true,
          codeSplitting: { groups: [{ name: "shared", test: (id) => !id.startsWith(own) && !id.startsWith(`${base}entry/`), tags: ["$initial"] }] },
          plugins: [{ name: "easel-graph", generateBundle() { for (const id of this.getModuleIds()) uses.set(id, [...(this.getModuleInfo(id)?.importedIds ?? [])]); } }],
        });
      } finally {
        await bundle.close();
      }
    };
    // A browser refuses to run a module that lacks what is imported from it, and so does the bundler. The other designs still get theirs.
    const { output } = await write(false).catch((error: { errors?: { code?: string; id?: string }[] }) => {
      const missing = (error.errors ?? []).flatMap(({ code, id }) => (code === "MISSING_EXPORT" && id ? [id] : []));
      if (missing.length === 0) throw error;
      for (const id of missing) bad.add(id);
      return write(true);
    });
    const files = [...stamps];
    const places = new Map(files.map(([file], place) => [file, place]));
    const build: Build = { packages: this.#compiler.packages, designs: {}, plain: [], files };
    for (const name of names) {
      const seen = new Set([entry(name), `${base}f${designFile(project, name)}`]);
      for (const id of seen) for (const next of uses.get(id) ?? []) seen.add(next);
      const chunk = output.find((each) => each.type === "chunk" && each.isEntry && each.name === name);
      if (!chunk) continue;
      build.designs[name] = { file: chunk.fileName, uses: [...seen].flatMap((id) => places.get(fileAt(base, id) ?? "") ?? []) };
      if ([...seen].some((id) => bad.has(id))) build.plain.push(name);
    }
    const current = new Set([INDEX, ...output.map(({ fileName }) => fileName)]);
    for (const old of readdirSync(folder)) if (!current.has(old) && changedAt(path.join(folder, old)) < Date.now() - KEEP_MS) rmSync(path.join(folder, old), { force: true });
    writeFileSync(path.join(folder, `${INDEX}.tmp`), JSON.stringify(build));
    renameSync(path.join(folder, `${INDEX}.tmp`), path.join(folder, INDEX));
    this.#builds.set(project.id, build);
  }
}

/** The file behind an address of the compiler, or null for packages and what is made up. */
const fileAt = (base: string, address: string): string | null => (address.startsWith(`${base}f/`) ? address.slice(base.length + 1) : null);
