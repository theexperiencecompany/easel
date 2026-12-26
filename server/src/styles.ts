import { readFile } from "node:fs/promises";
import path from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import type { ModuleNode, Plugin, ViteDevServer } from "vite";

type Compiler = Awaited<ReturnType<typeof compile>>;
/** One stylesheet: Tailwind's compiler for it, and every class name found so far. */
type Sheet = { compiler: Compiler; scanner: Scanner; classes: Set<string>; files: Set<string>; folders: string[]; imports: Set<string>; css: string };

const SOURCE = /\.(tsx?|jsx?|mdx?|html)$/;

/**
 * Tailwind for a dev server that is edited all day.
 * The official plugin reads every source file again on each save, half a second for GAIA. This one reads them once and then only
 * the file that was saved, and leaves the styles alone when it brings no new class.
 */
export class Styles {
  readonly #sheets = new Map<string, Promise<Sheet>>();
  #vite: ViteDevServer | undefined;

  plugin(): Plugin {
    return {
      name: "easel-styles",
      enforce: "pre",
      configureServer: (vite) => { this.#vite = vite; },
      transform: async (code, id) => {
        const file = id.replace(/\?.*$/, "");
        if (file.endsWith(".css") && !/[?&](raw|url)\b/.test(id)) return this.#compile(file, code);
        // A file nobody had saved since the scan, such as one that was just created.
        if (SOURCE.test(file) && !file.includes("/node_modules/")) for (const changed of await this.read(file, code)) void this.#vite?.reloadModule(changed);
        return undefined;
      },
      handleHotUpdate: async ({ file, modules, read }) => {
        for (const [id, pending] of this.#sheets) if (file.endsWith(".css") && (await pending).imports.has(file)) this.#sheets.delete(id);
        if (SOURCE.test(file)) return [...modules, ...(await this.read(file, await read()))];
        return undefined;
      },
    };
  }

  /** Adds the classes in a file to the sheets that cover it. Returns the sheets that changed. */
  async read(file: string, content?: string): Promise<ModuleNode[]> {
    const changed: ModuleNode[] = [];
    for (const [id, pending] of this.#sheets) {
      const sheet = await pending;
      if (!sheet.files.has(file) && !sheet.folders.some((folder) => file.startsWith(folder))) continue;
      const found = sheet.scanner.scanFiles([{ content: content ?? (await readFile(file, "utf8")), extension: path.extname(file).slice(1) }]);
      const before = sheet.classes.size;
      for (const name of found) sheet.classes.add(name);
      if (sheet.classes.size === before) continue;
      const css = sheet.compiler.build([...sheet.classes]);
      if (css === sheet.css) continue;
      sheet.css = css;
      for (const module of this.#vite?.moduleGraph.getModulesByFile(id) ?? []) {
        this.#vite?.moduleGraph.invalidateModule(module);
        changed.push(module);
      }
    }
    return changed;
  }

  async #compile(file: string, code: string) {
    let sheet = this.#sheets.get(file);
    if (!sheet) {
      sheet = open(file, code);
      this.#sheets.set(file, sheet);
      sheet.catch(() => this.#sheets.delete(file));
    }
    const { css, imports } = await sheet;
    this.#vite?.watcher.add([...imports]);
    return { code: css, map: null };
  }
}

async function open(file: string, code: string): Promise<Sheet> {
  const imports = new Set([file]);
  const compiler = await compile(code, { base: path.dirname(file), from: file, shouldRewriteUrls: true, onDependency: (dependency) => imports.add(dependency) });
  const sources = [...compiler.sources];
  const scanner = new Scanner({ sources });
  const classes = new Set(scanner.scan());
  return {
    compiler, scanner, classes, imports,
    files: new Set(scanner.files),
    folders: sources.filter(({ pattern, negated }) => !negated && !pattern.includes("*") && !path.extname(pattern)).map(({ base, pattern }) => `${path.resolve(base, pattern)}/`),
    css: compiler.build([...classes]),
  };
}
