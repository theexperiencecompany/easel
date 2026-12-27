import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { gaia } from "../adapters/gaia/adapter.ts";
import type { Adapter } from "./adapter.ts";
import { Bundles } from "./bundles.ts";
import { Compiler } from "./compiler.ts";
import { Libraries } from "./libraries.ts";
import { HOME, STATE } from "./paths.ts";
import { Answers } from "./answers.ts";
import { propsOf } from "./catalog.ts";
import { type ComponentSource, designFile, getProject, type Project, readCanvas, UserError } from "./projects.ts";

const ADAPTERS: Adapter[] = [gaia];
const RUNTIME = path.join(HOME, "server/runtime");
const GROUND = `<style>${readFileSync(path.join(RUNTIME, "ground.css"), "utf8")}html.dark,html.dark body{background:var(--ground)!important}</style>`;
const BOOT = readFileSync(path.join(RUNTIME, "boot.js"), "utf8");
/** Marks addresses of the compiler for pictures. */
const STILL_KEY = "-still";

/** One worktree, open for as long as the compiler runs. */
export type Workspace = { key: string; root: string; app: string; adapter: Adapter; compiler: Compiler; still: Compiler; answers: Answers | null; /** Designs as few files, for pictures. */ bundles: Bundles; sheets: string[] };

/** Tells the pages of one topic something. */
type Tell = (topic: string, data: unknown) => void;

export class Workspaces {
  readonly #open = new Map<string, Workspace>();
  readonly #tell: Tell;
  readonly #onReached: (root: string, files: string[]) => void;

  constructor(tell: Tell, onReached: (root: string, files: string[]) => void) {
    this.#tell = tell;
    this.#onReached = onReached;
  }

  open(root: string): Workspace {
    const known = this.#open.get(root);
    if (known) return known;
    const found = ADAPTERS.map((adapter) => ({ adapter, app: adapter.findApp(root) })).find(({ app }) => app);
    if (!found?.app) throw new UserError(400, `Easel has no adapter for ${root}. Add one in ${HOME}/server/adapters`);
    const { adapter, app } = found;
    if (!existsSync(path.join(app, "node_modules"))) throw new UserError(400, `${app} has no node_modules. Install its packages first`);
    const key = createHash("sha256").update(root).digest("hex").slice(0, 8);
    const compiler = new Compiler({
      root, app, adapter, designs: path.join(root, ".easel"), base: `/w/${key}/`, cache: path.join(STATE, "cache", key),
      onUpdate: (update) => this.#tell(`code-${key}`, update),
      onReached: (files) => this.#onReached(root, files),
    });
    // For components' pictures. Its pages start over on a save, so it has no use for updates in place.
    const still = new Compiler({
      still: { styles: compiler.styles }, root, app, adapter, designs: path.join(root, ".easel"), base: `/w/${key}${STILL_KEY}/`, cache: path.join(STATE, "cache", key),
      onUpdate: () => this.#tell(`code-${key}${STILL_KEY}`, { type: "reload" }), onReached: (files) => bundles.saved(files),
    });
    const openapi = adapter.openapi(root);
    const answers = openapi && existsSync(openapi) ? new Answers(openapi, adapter.apiPrefix) : null;
    const bundles: Bundles = new Bundles(still, (address) => codeAt(workspace, still, address));
    const workspace: Workspace = { key, root, app, adapter, compiler, still, answers, bundles, sheets: adapter.styles(app).sheets };
    this.#open.set(root, workspace);
    return workspace;
  }

  /** The open worktree an address like `/w/<key>/...` belongs to, and which of its compilers. */
  byKey(key: string): { workspace: Workspace; compiler: Compiler } | null {
    for (const workspace of this.#open.values()) {
      const isStill = key === workspace.key + STILL_KEY;
      if (workspace.key !== key && !isStill) continue;
      return { workspace, compiler: isStill ? workspace.still : workspace.compiler };
    }
    return null;
  }
}

/** The gallery's name in addresses. No frame can have it: frame names are lower case. */
export const GALLERY = "GALLERY";

export const compilerFor = (workspace: Workspace, frame: string) => (frame === GALLERY ? workspace.still : workspace.compiler);

/** For pictures: everything is where its animation ends. */
const STILL = "<style>*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}</style>";

/** What a page is for: `live` follows every save in place, `quick` is there for a click in a few files, `still` is for a picture. */
export type Use = "live" | "quick" | "still";

/** The page a design runs in. `alone` has it load each module by itself, as the live one does. A frame as tall as its content must not show a scroll bar while it grows. */
export async function framePage(workspace: Workspace, project: Project, frame: string, theme: string, use: Use, alone = false): Promise<string> {
  const { adapter } = workspace;
  const known = readCanvas(project).frames[frame];
  const design = known && !known.component;
  // The page asks for its styles once, so they must know a new design's classes before it loads.
  if (design) await workspace.compiler.styles.read(designFile(project, frame));
  const still = use === "still";
  const built = design && use !== "live" && !alone ? await (still ? workspace.bundles.start(project, frame) : workspace.bundles.quick(project, frame)) : null;
  const compiler = built ? workspace.still : compilerFor(workspace, frame);
  const code = compiler === workspace.still ? workspace.key + STILL_KEY : workspace.key;
  const settings = JSON.stringify({ project: project.id, frame, code, madeAt: Date.now(), still, quick: use === "quick", bundled: built !== null, publicFiles: `${compiler.base}public`, env: {}, // Each design has an address of its own. A browser gives one answer to all who ask for the same at once, and theirs can differ.
    api: `/data/${project.id}/@${frame}${adapter.apiPrefix}/` });
  const fits = frame === GALLERY || known?.height === null;
  return `<!doctype html>
<html lang="en" class="${theme}"${fits ? ' style="overflow:hidden"' : ""}>
<head><meta charset="utf-8"><title>${frame}</title>
<script>window.__EASEL__ = ${settings}; __EASEL__.api = location.origin + __EASEL__.api</script>
${GROUND}<script>${BOOT}</script>${still ? STILL : ""}</head>
<body><script type="module" src="${compiler.base}${built ? `still/${project.id}/${built}` : `entry/${project.id}/${frame}.js`}" onerror="__EASEL__.failed()"></script></body>
</html>`;
}

/** The first script of a design's page. */
export async function frameEntry(workspace: Workspace, compiler: Compiler, project: Project, frame: string): Promise<string> {
  const { adapter, sheets } = workspace;
  const known = readCanvas(project).frames[frame];
  const lines = [
    ...(compiler === workspace.still ? [] : [`import ${JSON.stringify(path.join(RUNTIME, "client.js"))};`]),
    ...sheets.map((sheet) => `import ${JSON.stringify(sheet)};`),
    `import { mount, component, gallery } from ${JSON.stringify(path.join(RUNTIME, "mount.tsx"))};`,
    `import Providers from ${JSON.stringify(adapter.providers)};`,
  ];
  if (frame === GALLERY || known?.component) lines.push(`import ${JSON.stringify(adapter.knowledge)};`);
  if (frame === GALLERY) lines.push("gallery(Providers);");
  else if (known?.component) {
    const [item] = await galleryItems(workspace, [{ frame, component: known.component }]);
    if (!item || "error" in item) throw new UserError(400, item?.error ?? "No component");
    lines.push(`import * as source from ${JSON.stringify(path.join(workspace.root, known.component.file))};`, `mount(component(source, ${JSON.stringify(item)}), Providers);`);
  } else lines.push(`import Design from ${JSON.stringify(designFile(project, frame))};`, "mount(Design, Providers);");
  // Not a real file: the name the compiler knows this page's first script by.
  return compiler.link(path.join(project.dir, `${frame}.entry.js`), lines.join("\n"));
}

/** The code at one of a compiler's addresses, for a bundle. */
async function codeAt(workspace: Workspace, compiler: Compiler, address: string): Promise<string> {
  const [, kind = "", rest = ""] = address.slice(compiler.base.length - 1).match(/^\/(\w+)(\/.*)$/) ?? [];
  if (kind === "f") return compiler.script(rest);
  if (kind === "none") return missingCode(rest);
  if (kind === "entry") {
    const [id = "", file = ""] = rest.slice(1).split("/");
    return frameEntry(workspace, compiler, getProject(id), file.replace(/\.js$/, ""));
  }
  const library = kind === "lib" ? await Libraries.read(compiler.base, compiler.standIns, rest.slice(1)) : null;
  if (library === null) throw new UserError(404, `Nothing at ${address}`);
  return library;
}

/** Stands in for something that cannot be imported here. `rest` is `/<package>/<names>`. */
export function missingCode(rest: string): string {
  const [from = "", names = ""] = rest.slice(1).split("/");
  const target = decodeURIComponent(from);
  const why = target.startsWith("next/") || builtinModules.includes(target.replace(/^node:/, "")) ? "only works on the server" : "is not in this worktree";
  const fail = (name: string) => `() => { throw new Error(${JSON.stringify(`${name} from ${target} ${why}`)}); }`;
  return names.split(",").filter(Boolean).map((name) => (name === "default" ? `export default ${fail(name)};` : `export const ${name} = ${fail(name)};`)).join("\n");
}

/** What the gallery needs to draw these components, or why one of them cannot be drawn. */
export async function galleryItems(workspace: Workspace, wanted: { frame: string; component: ComponentSource }[]) {
  const props = await propsOf(workspace, wanted.map(({ component }) => component));
  return wanted.map(({ frame, component }) => {
    const fields = props.get(`${component.file}#${component.export}`);
    if (!fields || fields instanceof Error) return { frame, error: fields?.message ?? "No props" };
    return { frame, url: workspace.still.url(path.join(workspace.root, component.file)), name: component.export, fields, seed: component.seed, props: component.props ?? {} };
  });
}
