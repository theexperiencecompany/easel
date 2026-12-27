import { transform as transformStyles } from "lightningcss";
import { existsSync, readdirSync, statSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";
import { init, parse } from "es-module-lexer";
import { ResolverFactory } from "oxc-resolver";
import { transform } from "oxc-transform";
import type { Adapter } from "./adapter.ts";
import { Barrels } from "./barrels.ts";
import { writeOutGlobs } from "./glob.ts";
import { isPackage, readClause, readImports } from "./imports.ts";
import { Libraries } from "./libraries.ts";
import { HOME } from "./paths.ts";
import { UserError } from "./projects.ts";
import { type SheetMemory, Styles } from "./styles.ts";

const RUNTIME = path.join(HOME, "server/runtime");
/** Stands in for the `events` package Node has built in. */
const EVENTS = path.join(RUNTIME, "events.js");
const CLIENT = path.join(RUNTIME, "client.js");
const NEXT = ["dynamic", "error", "image", "link", "navigation", "script", "font/google", "font/local"];
const SCRIPT = /\.[cm]?[jt]sx?$/;
const ASSET = /\.(png|jpe?g|webp|avif|gif|svg|woff2?|mp3|wav|mp4)$/;
const WATCH_MS = 15;

/** Compiled code is asked for twice in a row: to see what a file needs, then by the page. */
const KEEP_CODE_MS = 8000;

/** What the server remembers about a file. Its code only for a moment: compiling again takes a millisecond. */
type Module = { version: number; importers: Set<string>; imports: Set<string>; /** Addresses of everything it imports, packages included. */ needs: string[]; boundary: boolean };
/** What the server knows of a worktree's files, to go on where an earlier run stopped. */
export type Memory = { at: number; packages: string; changedAt: number; modules: [file: string, version: number, boundary: boolean, imports: string[], needs: string[]][]; sheets: SheetMemory[] };
export type Update = { type: "reload" } | { type: "update"; urls: string[] };

/**
 * Compiles one worktree's files when a page asks for them, and tells open pages what to load again after a save.
 * One file at a time, and nothing kept but who imports whom.
 */
export class Compiler {
  readonly base: string;
  readonly styles: Styles;
  readonly standIns: Record<string, string>;
  /** When pages were last told to load something again. */
  changedAt = 0;
  readonly #still: boolean;
  readonly #root: string;
  readonly #app: string;
  readonly #designs: string;
  readonly #adapter: Adapter;
  readonly #barrels: Barrels;
  readonly #libraries: Libraries;
  readonly #resolver = new ResolverFactory({ extensions: [".tsx", ".ts", ".jsx", ".js", ".mjs", ".json", ".css"], conditionNames: ["browser", "import", "module", "development", "default"] });
  /** Packages' stylesheets are listed under their own condition. */
  readonly #styleResolver = new ResolverFactory({ extensions: [".css"], conditionNames: ["style", "development", "default"], mainFields: ["style", "main"] });
  readonly #modules = new Map<string, Module>();
  readonly #code = new Map<string, { tag: string; code: Promise<string> }>();
  #forget: NodeJS.Timeout | undefined;
  readonly #folders: string[];
  readonly #onUpdate: (update: Update) => void;
  readonly #onReached: (files: string[]) => void;
  /** Tells pages apart from an earlier run of the server, whose versions started over. */
  readonly #run = Date.now().toString(36);

  /** `still` compiles for pictures: production code, nothing for live editing. It shares the styles of the live one. */
  constructor(options: { still?: { styles: Styles }; root: string; app: string; designs: string; base: string; cache: string; adapter: Adapter; onUpdate(update: Update): void; /** A save reached these files: they were saved, or use one that was. */
    onReached(files: string[]): void }) {
    const { root, app, designs, base, cache, adapter } = options;
    this.base = base;
    this.#root = root;
    this.#app = app;
    this.#designs = designs;
    this.#adapter = adapter;
    this.#onUpdate = options.onUpdate;
    this.#onReached = options.onReached;
    this.#barrels = new Barrels(adapter.barrels(app));
    this.standIns = Object.fromEntries(NEXT.map((name) => [`next/${name}`, path.join(RUNTIME, "next", `${name.replace("/", "-")}.tsx`)]));
    const { sources, sheets } = adapter.styles(app);
    this.#still = options.still !== undefined;
    this.styles = options.still?.styles ?? new Styles(path.join(cache, "css"), sheets.at(-1) ?? "", [...sources, designs]);
    this.#libraries = new Libraries({
      from: [...sources, path.join(HOME, "server")],
      scan: [...sources, RUNTIME, path.dirname(adapter.providers)],
      whole: adapter.wholePackages,
      ignore: [...adapter.barrels(app).map(({ name }) => name), ...adapter.ownPrefixes, "next/", "@fontsource"],
      standIns: this.standIns,
      production: this.#still,
    }, path.join(root, "pnpm-lock.yaml"), [CLIENT, path.join(RUNTIME, "mount.tsx"), ...Object.values(this.standIns), adapter.providers, adapter.knowledge], () => {
      // Two builds of React in one page break it, so every page starts again on the new one.
      this.#modules.clear();
      // Kept code would be handed out without its file being known again.
      this.#code.clear();
      this.#onUpdate({ type: "reload" });
    });
    this.#folders = [...sources, designs].filter((folder) => existsSync(folder));
    for (const folder of this.#folders) this.#watch(folder);
  }

  async remember(): Promise<Memory> {
    return {
      // A save that was not taken in yet is taken in again.
      at: Date.now() - 1000, packages: this.packages, changedAt: this.changedAt, sheets: await this.styles.remember(),
      modules: [...this.#modules].map(([file, { version, boundary, imports, needs }]) => [file, version, boundary, [...imports], needs]),
    };
  }

  /** Goes on where an earlier run stopped, so its open pages can be patched and need not start again. False when they must. */
  restore({ packages, changedAt, modules, sheets }: Memory): boolean {
    // Two builds of React in one page break it.
    if (packages !== this.packages) return false;
    this.changedAt = changedAt;
    for (const [file, version, boundary, imports, needs] of modules) Object.assign(this.#module(file), { version, boundary, imports: new Set(imports), needs });
    for (const [file, , , imports] of modules) for (const imported of imports) this.#module(imported).importers.add(file);
    this.styles.restore(sheets);
    return true;
  }

  /** Takes in what was saved since `at`, while nobody watched. */
  async catchUp(at: number) {
    const files = this.#folders.flatMap((folder) => readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => (SCRIPT.test(name) || name.endsWith(".css") || name.endsWith(".json")) && !name.includes("node_modules/")).map((name) => path.join(folder, name)));
    const saved = files.filter((file) => (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= at);
    if (saved.length > 0) await this.#saved(saved);
  }

  /** Changes whenever the text of this file, or the CSS made from it, does. It means the same in the next run. */
  async stamp(file: string): Promise<string> {
    const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    return file.endsWith(".css") ? `${at}-${await this.styles.stamp(file)}` : `${at}`;
  }

  /** Changes when the packages are built anew. */
  get packages(): string {
    return this.#libraries.build;
  }

  url(file: string): string {
    const version = this.#modules.get(file)?.version;
    return `${this.base}f${file}${version ? `?t=${version}` : ""}`;
  }

  /** Changes whenever what the browser would get for this file changes. */
  async tag(file: string): Promise<string> {
    const version = file.endsWith(".css") ? await this.styles.version(file) : (this.#modules.get(file)?.version ?? 0);
    // The addresses of the packages are in the code, so it is another one once they are built anew.
    return `"${this.#run}-${this.#libraries.build}-${statSync(file).mtimeMs.toString(36)}-${version}"`;
  }

  /** A file as the browser should run it. */
  async script(file: string): Promise<string> {
    const tag = await this.tag(file);
    const known = this.#code.get(file);
    if (known?.tag === tag) return known.code;
    const code = this.#script(file);
    this.#code.set(file, { tag, code });
    clearTimeout(this.#forget);
    this.#forget = setTimeout(() => this.#code.clear(), KEEP_CODE_MS);
    this.#forget.unref();
    return code;
  }

  /** The addresses of everything these files need, so a page can ask for all of it at once instead of finding out step by step. */
  async needs(files: string[]): Promise<string[]> {
    const urls = new Set<string>();
    const seen = new Set(files);
    let level = files;
    while (level.length > 0) {
      const next: string[] = [];
      await Promise.all(level.map((file) => this.script(file).catch(() => null)));
      for (const file of level) {
        const module = this.#modules.get(file);
        for (const url of module?.needs ?? []) urls.add(url);
        for (const imported of module?.imports ?? []) if (!seen.has(imported)) { seen.add(imported); next.push(imported); }
      }
      level = next;
    }
    return [...urls];
  }

  async #script(file: string): Promise<string> {
    if (file.endsWith(".css")) return this.#stylesheet(file);
    if (ASSET.test(file)) return `export default ${JSON.stringify(`${this.base}a${file}`)}`;
    const source = await readFile(file, "utf8");
    if (file.endsWith(".json")) return `export default ${source}`;
    return this.link(file, await this.#compile(file, source));
  }

  /** Points the imports of compiled code at addresses the browser can load. */
  async link(file: string, code: string): Promise<string> {
    await init();
    const [imports] = parse(code, file);
    const module = this.#module(file);
    const before = module.imports;
    module.imports = new Set();
    module.needs = [];
    const parts: string[] = [];
    let end = 0;
    for (const { type, specifier: from, start, end: stop, importStart: statement } of imports) {
      if (typeof from !== "string") continue;
      const dynamic = type === "dynamic";
      const clause = dynamic ? "*" : code.slice(statement, start - 1).replace(/^(import|export)\s*/, "").replace(/\s*from\s*$/, "");
      const target = await this.#locate(file, from, clause, dynamic, code, statement);
      let written = code.slice(end, start);
      // A CommonJS package is one object, and only its default export carries all of it.
      if (target.commonjs && clause.includes("*") && !dynamic) written = written.replace(/\*\s*as\s+(?=[\w$]+\s+from\s*["']$)/, "");
      parts.push(written, dynamic ? JSON.stringify(target.url) : target.url);
      end = stop;
      if (!dynamic && target.url.startsWith(this.base)) module.needs.push(target.url);
      if (target.file && target.file !== file) {
        module.imports.add(target.file);
        this.#module(target.file).importers.add(file);
      }
    }
    for (const gone of before) if (!module.imports.has(gone)) this.#modules.get(gone)?.importers.delete(file);
    return parts.join("") + code.slice(end);
  }

  /** The source line behind a line of compiled code. */
  async originalLine(file: string, line: number, column: number): Promise<number | null> {
    const { map } = await this.#transform(file, await readFile(file, "utf8"), true);
    if (!map) return null;
    const { SourceMap } = await import("node:module");
    const entry = new SourceMap(map as unknown as ConstructorParameters<typeof SourceMap>[0]).findEntry(line - 1 - PREFIX_LINES, column - 1);
    return "originalLine" in entry ? entry.originalLine + 1 : null;
  }

  /** Every file of the worktree a file is made of, itself included. */
  parts(file: string): string[] {
    const seen = new Set([file]);
    for (const next of seen) for (const imported of this.#modules.get(next)?.imports ?? []) if (imported.startsWith(this.#root) && !imported.includes("/node_modules/")) seen.add(imported);
    return [...seen];
  }

  /** The first reason a design would not load, among every file it imports. */
  async problem(entry: string): Promise<string | null> {
    const seen = new Set<string>();
    const queue = [entry];
    for (let file = queue.shift(); file; file = queue.shift()) {
      if (seen.has(file)) continue;
      seen.add(file);
      try {
        await this.script(file);
      } catch (error) {
        return error instanceof Error ? error.message.replaceAll(`${this.#root}/`, "") : String(error);
      }
      queue.push(...(this.#modules.get(file)?.imports ?? []));
    }
    return this.#missing([...seen]);
  }

  /** The first import of something its file or package does not export. A browser says that such a thing is there, but not where. */
  async #missing(files: string[]): Promise<string | null> {
    const codes = new Map<string, Promise<string | null>>();
    const read = (address: string) => {
      let code = codes.get(address);
      if (!code) codes.set(address, (code = address.startsWith(`${this.base}lib/`) ? Libraries.read(this.base, this.standIns, address.slice(this.base.length + 4)) : address.startsWith(`${this.base}f/`) ? this.script(address.slice(this.base.length + 1).replace(/\?t=\d+$/, "")) : Promise.resolve(null)));
      return code;
    };
    /** Null when it cannot be told. */
    const namesAt = async (address: string, seen = new Set<string>()): Promise<Set<string> | null> => {
      const code = await read(address);
      if (code === null || seen.has(address)) return code === null ? null : new Set();
      seen.add(address);
      const names = new Set<string>();
      for (const each of parse(code)[1]) {
        if (each.type !== "reexport-all") { names.add(each.name); continue; }
        const more = await namesAt(new URL(each.from, `http://x${address}`).pathname, seen);
        if (!more) return null;
        for (const name of more) if (name !== "default") names.add(name);
      }
      return names;
    };
    await init();
    for (const file of files.filter((each) => SCRIPT.test(each))) {
      const code = await this.script(file);
      const source = await readFile(file, "utf8");
      for (const { type, specifier, importStart, start } of parse(code)[0]) {
        if (type !== "static" || typeof specifier !== "string" || !specifier.startsWith(this.base)) continue;
        const { names } = readClause(code.slice(importStart, start - 1).replace(/^(import|export)\s*/, "").replace(/\s*from\s*$/, ""));
        const known = names.length > 0 ? await namesAt(specifier) : null;
        const lacking = known && names.find((name) => !known.has(name));
        if (!known || !lacking) continue;
        const [, inside = specifier] = specifier.match(/\/f(\/[^?]*)/) ?? [];
        // As it is written in the file, which says more than an address.
        const written = readImports(source).find(({ from, names: wanted }) => wanted.includes(lacking) && (path.basename(inside).startsWith(path.basename(from).replace(/\.\w+$/, "")) || specifier.includes(`/${from.replace(/[^\w]+/g, "_")}.js`)))?.from;
        const target = specifier.includes("/lib/") ? `the package ${written ?? path.basename(specifier, ".js")}` : path.relative(this.#root, inside);
        const line = written ? source.slice(0, source.search(new RegExp(`["']${written.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`))).split("\n").length : null;
        const has = [...known].slice(0, 12).join(", ");
        return `${path.relative(this.#root, file)}${line ? `:${line}` : ""}\nImports ${lacking === "default" ? "a default export" : `"${lacking}"`} from ${target}, which ${lacking === "default" ? "has none" : "does not export it"}.${has ? ` It exports ${has}` : ""}`;
      }
    }
    return null;
  }

  async #compile(file: string, source: string): Promise<string> {
    const { code, boundary } = await this.#transform(file, source, false);
    const module = this.#module(file);
    module.boundary = boundary;
    if (!boundary) return `${"\n".repeat(PREFIX_LINES)}${code}`;
    const id = JSON.stringify(file);
    return `import * as easel from ${JSON.stringify(CLIENT)};const $RefreshReg$ = easel.register(${id}), $RefreshSig$ = easel.signature;\n${code}\nimport * as self from ${id};easel.accept(${JSON.stringify(this.url(file))}, self);`;
  }

  async #transform(file: string, source: string, sourcemap: boolean) {
    if (!/\.tsx?$|\.jsx$/.test(file)) return { code: source, map: undefined, boundary: false };
    const inPackage = file.includes("/node_modules/");
    const prepared = inPackage ? source : this.#prepare(file, source);
    const result = await transform(file, prepared, {
      sourcemap,
      jsx: { runtime: "automatic", development: !this.#still, refresh: !this.#still && !inPackage },
      typescript: { onlyRemoveTypeImports: false },
      define: { "process.env.NODE_ENV": this.#still ? '"production"' : '"development"', ...Object.fromEntries(Object.entries(this.#adapter.env).map(([name, value]) => [`process.env.${name}`, value])), "process.env": "globalThis.__EASEL__.env" },
    });
    const [error] = result.errors;
    if (error) throw new UserError(400, `${path.relative(this.#root, file)}\n${error.message}\n${error.codeframe ?? ""}`.replace(/\u001b\[[0-9;]*m/g, "").trim());
    return { code: result.code, map: result.map, boundary: result.code.includes("$RefreshReg$(") && onlyComponents(result.code) };
  }

  #prepare(file: string, source: string): string {
    const split = writeOutGlobs(file, this.#barrels.split(source));
    // next/font/local takes paths relative to the file that calls it.
    if (!split.includes("next/font/local")) return split;
    return split.replace(/\b(path|src):\s*(["'])(\.{1,2}\/[^"']+)\2/g, (_all, key: string, _quote, relative: string) => `${key}: ${JSON.stringify(`${this.base}a${path.resolve(path.dirname(file), relative)}`)}`);
  }

  async #stylesheet(file: string): Promise<string> {
    // Fonts and pictures named in a stylesheet are relative to it, or already absolute once Tailwind has joined several.
    const css = (await this.styles.css(file)).replace(/url\(\s*(["']?)(?!data:|https?:|#)([^"')]+)\1\s*\)/g, (_all, _quote, target: string) => {
      const inPublic = path.join(this.#app, "public", target);
      const asset = path.isAbsolute(target) ? (existsSync(inPublic) ? inPublic : target) : path.resolve(path.dirname(file), target);
      return `url("${this.base}a${asset}")`;
    });
    const { text, names } = file.endsWith(".module.css") ? ownNames(file, css) : { text: css, names: null };
    return `import { style } from ${JSON.stringify(`${this.base}f${path.join(RUNTIME, "style.js")}`)};\nstyle(${JSON.stringify(file)}, ${JSON.stringify(text)});${names ? `\nexport default ${JSON.stringify(names)};` : ""}`;
  }

  async #locate(importer: string, from: string, clause: string, dynamic: boolean, code: string, at: number): Promise<{ url: string; file?: string; commonjs?: boolean }> {
    if (from.startsWith(this.base)) return { url: from };
    const standIn = this.standIns[from.replace(/\.js$/, "")];
    if (standIn) return { url: this.url(standIn), file: standIn };
    const [name = from, query] = from.split("?");
    const alias = this.#adapter.alias(this.#app, this.#root).find(({ find }) => find.test(name));
    const target = alias ? name.replace(alias.find, alias.replacement) : name;

    if (!alias && isPackage(target) && !target.endsWith(".css") && !target.startsWith("@fontsource")) {
      const { names, whole } = readClause(clause);
      const library = await this.#libraries.get(target, names, whole || dynamic);
      if (library) return { url: this.#libraries.url(this.base, library), commonjs: library.commonjs };
    }
    const isEvents = /^(node:)?events$/.test(target);
    // Server code that shares a file with a component. It may be imported, but never used here.
    if (target.startsWith("next/") || (builtinModules.includes(target.replace(/^node:/, "")) && !isEvents)) {
      const { names } = readClause(clause);
      return { url: `${this.base}none/${encodeURIComponent(target)}/${names.join(",")}` };
    }
    const resolver = target.endsWith(".css") ? this.#styleResolver : this.#resolver;
    // Packages belong to the app, so designs and Easel's own files look them up from inside it.
    const outside = isPackage(target) && (importer.startsWith(this.#designs) || importer.startsWith(HOME));
    const folders = outside ? [path.join(this.#app, "src"), path.join(HOME, "server")] : [path.dirname(importer)];
    const file = path.isAbsolute(target) && existsSync(target) && statSync(target).isFile() ? target : folders.map((folder) => resolver.sync(folder, target).path).find(Boolean);
    if (!file && isEvents) return { url: this.url(EVENTS), file: EVENTS };
    if (!file && this.#mayMiss(importer)) return { url: `${this.base}none/${encodeURIComponent(target)}/${readClause(clause).names.join(",")}` };
    if (!file) {
      const line = code.slice(0, at).split("\n").length;
      const original = await this.originalLine(importer, line + 0, 1).catch(() => null);
      throw new UserError(400, `${path.relative(this.#root, importer)}${original ? `:${original}` : ""}\nCannot find "${from}". Does the file or package exist?`);
    }
    if (query === "url") return { url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(`${this.base}a${file}`))}` };
    return { url: this.url(file), file };
  }

  /** What an adapter knows is about the newest code of its app. The branch being drawn may not have all of it. */
  #mayMiss(importer: string): boolean {
    const { knowledge, providers } = this.#adapter;
    return importer !== providers && importer.startsWith(`${path.dirname(knowledge)}/`);
  }

  #module(file: string): Module {
    let module = this.#modules.get(file);
    if (!module) this.#modules.set(file, (module = { version: 0, importers: new Set(), imports: new Set(), needs: [], boundary: false }));
    return module;
  }

  #watch(folder: string) {
    const pending = new Set<string>();
    let timer: NodeJS.Timeout | undefined;
    watch(folder, { recursive: true }, (_event, name) => {
      if (!name || !(SCRIPT.test(name) || name.endsWith(".css") || name.endsWith(".json"))) return;
      pending.add(path.join(folder, name));
      clearTimeout(timer);
      timer = setTimeout(() => {
        const files = [...pending];
        pending.clear();
        this.#saved(files).catch((error: unknown) => console.error("After a save:", error));
      }, WATCH_MS);
    });
  }

  async #saved(files: string[]) {
    const now = Date.now();
    const urls = new Set<string>();
    const reached = new Set<string>();
    let reload = false;
    for (const file of files) {
      if (!existsSync(file)) continue;
      // The live compiler looks after the styles both use.
      const sheets = this.#still ? [] : file.endsWith(".css") ? await this.styles.edited(file) : await this.styles.read(file);
      if (!file.endsWith(".css") && this.#modules.has(file)) reload = this.#spread(file, now, urls, reached) || reload;
      for (const sheet of sheets) urls.add(`${this.base}f${sheet}?t=${now}`);
      reached.add(file);
    }
    if (reload || urls.size > 0) this.changedAt = now;
    if (reload) this.#onUpdate({ type: "reload" });
    else if (urls.size > 0) this.#onUpdate({ type: "update", urls: [...urls] });
    if (reached.size > 0) this.#onReached([...reached]);
  }

  /** Gives a saved file, and everything between it and the nearest components, a new address. True when no component can take the change. */
  #spread(file: string, now: number, urls: Set<string>, reached: Set<string>): boolean {
    let reload = false;
    const seen = new Set<string>();
    const queue: { file: string; changing: boolean }[] = [{ file, changing: true }];
    for (let next = queue.pop(); next; next = queue.pop()) {
      const module = this.#modules.get(next.file);
      if (!module || seen.has(next.file)) continue;
      seen.add(next.file);
      reached.add(next.file);
      let changing = next.changing;
      if (changing) {
        module.version = now;
        if (module.boundary) {
          urls.add(this.url(next.file));
          changing = false;
        } else if (module.importers.size === 0) reload = true;
      }
      // Past a component nothing needs loading again, but the designs above it still have a new look.
      for (const importer of module.importers) queue.push({ file: importer, changing });
    }
    return reload;
  }
}

/** Compiled code starts one line down, after the line that sets up live editing. */
const PREFIX_LINES = 1;

/** Whether a file exports components and nothing else, so React can swap them in place. */
function onlyComponents(code: string): boolean {
  const [, exports] = parse(code);
  return exports.length > 0 && exports.every((each) => each.type !== "reexport-all" && (each.name === "default" || /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/.test(each.name)));
}

/** A CSS module: its classes get names of their own, and the code that imports it gets those by the names in the file. */
function ownNames(file: string, css: string): { text: string; names: Record<string, string> } {
  const { code, exports = {} } = transformStyles({ filename: file, code: Buffer.from(css), cssModules: true });
  const names = Object.entries(exports).map(([name, { name: own, composes }]) => [name, [own, ...composes.map((other) => other.name)].join(" ")]);
  return { text: code.toString(), names: Object.fromEntries(names) };
}
