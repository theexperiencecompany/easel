import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gaia } from "../adapters/gaia/adapter.ts";
import type { Adapter } from "./adapter.ts";
import { Compiler } from "./compiler.ts";
import type { Hub } from "./events.ts";
import { HOME, STATE } from "./paths.ts";
import { Answers } from "./answers.ts";
import { propsOf } from "./catalog.ts";
import { type ComponentSource, designFile, type Project, readCanvas, UserError } from "./projects.ts";

const ADAPTERS: Adapter[] = [gaia];
const RUNTIME = path.join(HOME, "server/runtime");
const BOOT = readFileSync(path.join(RUNTIME, "boot.js"), "utf8");
const IDLE_MS = 5 * 60_000;

/** One worktree, open while something looks at its designs. */
export type Workspace = { key: string; root: string; app: string; adapter: Adapter; compiler: Compiler; answers: Answers | null; sheets: string[]; usedAt: number };

export class Workspaces {
  readonly #open = new Map<string, Workspace>();
  readonly #hub: Hub;
  readonly #onReached: (root: string, files: string[]) => void;

  constructor(hub: Hub, onReached: (root: string, files: string[]) => void) {
    this.#hub = hub;
    this.#onReached = onReached;
    setInterval(() => this.#closeIdle(), 60_000).unref();
  }

  open(root: string): Workspace {
    const known = this.#open.get(root);
    if (known) {
      known.usedAt = Date.now();
      return known;
    }
    const found = ADAPTERS.map((adapter) => ({ adapter, app: adapter.findApp(root) })).find(({ app }) => app);
    if (!found?.app) throw new UserError(400, `Easel has no adapter for ${root}. Add one in ${HOME}/server/adapters`);
    const { adapter, app } = found;
    if (!existsSync(path.join(app, "node_modules"))) throw new UserError(400, `${app} has no node_modules. Install its packages first`);
    const key = createHash("sha256").update(root).digest("hex").slice(0, 8);
    const compiler = new Compiler({
      root, app, adapter, designs: path.join(root, ".easel"), base: `/w/${key}/`, cache: path.join(STATE, "cache", key),
      onUpdate: (update) => this.#hub.send(`code-${key}`, update),
      onReached: (files) => this.#onReached(root, files),
    });
    const openapi = adapter.openapi(root);
    const answers = openapi && existsSync(openapi) ? new Answers(openapi, adapter.apiPrefix) : null;
    const workspace: Workspace = { key, root, app, adapter, compiler, answers, sheets: adapter.styles(app).sheets, usedAt: Date.now() };
    this.#open.set(root, workspace);
    return workspace;
  }

  /** The open worktree an address like `/w/<key>/...` belongs to. */
  byKey(key: string): Workspace | null {
    for (const workspace of this.#open.values()) {
      if (workspace.key !== key) continue;
      workspace.usedAt = Date.now();
      return workspace;
    }
    return null;
  }

  #closeIdle() {
    for (const [root, workspace] of this.#open) {
      if (this.#hub.has(`code-${workspace.key}`) || Date.now() - workspace.usedAt < IDLE_MS) continue;
      workspace.compiler.close();
      this.#open.delete(root);
    }
  }
}

/** The gallery's name in addresses. No frame can have it: frame names are lower case. */
export const GALLERY = "GALLERY";

/** For pictures: everything is where its animation ends. */
const STILL = "<style>*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}</style>";

/** The page a design runs in. A frame as tall as its content must not show a scroll bar while it grows. */
export async function framePage(workspace: Workspace, project: Project, frame: string, theme: string, still: boolean): Promise<string> {
  const { compiler, adapter } = workspace;
  const settings = JSON.stringify({ project: project.id, frame, code: workspace.key, madeAt: Date.now(), still, publicFiles: `${compiler.base}public`, env: {}, api: `/data/${project.id}${adapter.apiPrefix}/` });
  const known = readCanvas(project).frames[frame];
  // The page asks for its styles once, so they must know a new design's classes before it loads.
  if (known && !known.component) await compiler.styles.read(designFile(project, frame));
  const fits = frame === GALLERY || known?.height === null;
  return `<!doctype html>
<html lang="en" class="${theme}"${fits ? ' style="overflow:hidden"' : ""}>
<head><meta charset="utf-8"><title>${frame}</title>
<script>window.__EASEL__ = ${settings}; __EASEL__.api = location.origin + __EASEL__.api</script>
<script>${BOOT}</script>${still ? STILL : ""}</head>
<body><script type="module" src="${compiler.base}entry/${project.id}/${frame}.js" onerror="__EASEL__.failed()"></script></body>
</html>`;
}

/** The first script of a design's page. */
export async function frameEntry(workspace: Workspace, project: Project, frame: string): Promise<string> {
  const { compiler, adapter, sheets } = workspace;
  const known = readCanvas(project).frames[frame];
  const lines = [
    `import ${JSON.stringify(path.join(RUNTIME, "client.js"))};`,
    ...sheets.map((sheet) => `import ${JSON.stringify(sheet)};`),
    `import { mount, component, gallery } from ${JSON.stringify(path.join(RUNTIME, "mount.tsx"))};`,
    `import Providers from ${JSON.stringify(adapter.providers)};`,
  ];
  if (frame === GALLERY) lines.push("gallery(Providers);");
  else if (known?.component) {
    const [item] = await galleryItems(workspace, [{ frame, component: known.component }]);
    if (!item || "error" in item) throw new UserError(400, item?.error ?? "No component");
    lines.push(`import * as source from ${JSON.stringify(path.join(workspace.root, known.component.file))};`, `mount(component(source, ${JSON.stringify(item)}), Providers);`);
  } else lines.push(`import Design from ${JSON.stringify(designFile(project, frame))};`, "mount(Design, Providers);");
  // Not a real file: the name the compiler knows this page's first script by.
  return compiler.link(path.join(project.dir, `${frame}.entry.js`), lines.join("\n"));
}

/** What the gallery needs to draw these components, or why one of them cannot be drawn. */
export async function galleryItems(workspace: Workspace, wanted: { frame: string; component: ComponentSource }[]) {
  const props = await propsOf(workspace, wanted.map(({ component }) => component));
  return wanted.map(({ frame, component }) => {
    const fields = props.get(`${component.file}#${component.export}`);
    if (!fields || fields instanceof Error) return { frame, error: fields?.message ?? "No props" };
    return { frame, url: workspace.compiler.url(path.join(workspace.root, component.file)), name: component.export, fields, seed: component.seed, props: component.props ?? {} };
  });
}
