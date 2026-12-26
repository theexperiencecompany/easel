import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gaia } from "../adapters/gaia/adapter.ts";
import type { Adapter } from "./adapter.ts";
import { Compiler } from "./compiler.ts";
import type { Hub } from "./events.ts";
import { HOME, STATE } from "./paths.ts";
import { designFile, type Project, UserError } from "./projects.ts";

const ADAPTERS: Adapter[] = [gaia];
const RUNTIME = path.join(HOME, "server/runtime");
const BOOT = readFileSync(path.join(RUNTIME, "boot.js"), "utf8");
const IDLE_MS = 5 * 60_000;

/** One worktree, open while something looks at its designs. */
export type Workspace = { key: string; root: string; app: string; adapter: Adapter; compiler: Compiler; sheets: string[]; usedAt: number };

export class Workspaces {
  readonly #open = new Map<string, Workspace>();
  readonly #hub: Hub;
  readonly #onDesigns: (root: string, files: string[]) => void;

  constructor(hub: Hub, onDesigns: (root: string, files: string[]) => void) {
    this.#hub = hub;
    this.#onDesigns = onDesigns;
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
      onDesigns: (files) => this.#onDesigns(root, files),
    });
    const workspace: Workspace = { key, root, app, adapter, compiler, sheets: adapter.styles(app).sheets, usedAt: Date.now() };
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

/** The page a design runs in. `fits` is for a frame as tall as its content. */
export async function framePage(workspace: Workspace, project: Project, frame: string, theme: string, fits: boolean): Promise<string> {
  const { compiler, adapter } = workspace;
  // The page asks for its styles once, so they must know a new design's classes before it loads.
  await compiler.styles.read(designFile(project, frame));
  const settings = JSON.stringify({ project: project.id, frame, code: workspace.key, madeAt: Date.now(), publicFiles: `${compiler.base}public`, env: {}, api: `/data/${project.id}${adapter.apiPrefix}/` });
  return `<!doctype html>
<html lang="en" class="${theme}"${fits ? ' style="overflow:hidden"' : ""}>
<head><meta charset="utf-8"><title>${frame}</title>
<script>window.__EASEL__ = ${settings}; __EASEL__.api = location.origin + __EASEL__.api</script>
<script>${BOOT}</script></head>
<body><div id="easel-root"></div><script type="module" src="${compiler.base}entry/${project.id}/${frame}.js" onerror="__EASEL__.failed()"></script></body>
</html>`;
}

/** The first script of a design's page. */
export function frameEntry(workspace: Workspace, project: Project, frame: string): Promise<string> {
  const { compiler, adapter, sheets } = workspace;
  const lines = [
    `import ${JSON.stringify(path.join(RUNTIME, "client.js"))};`,
    ...sheets.map((sheet) => `import ${JSON.stringify(sheet)};`),
    `import { mount } from ${JSON.stringify(path.join(RUNTIME, "mount.tsx"))};`,
    `import Providers from ${JSON.stringify(adapter.providers)};`,
    `import Design from ${JSON.stringify(designFile(project, frame))};`,
    "mount(Design, Providers);",
  ];
  return compiler.link(entryName(project, frame), lines.join("\n"));
}

/** Not a real file: the name the compiler knows a page's first script by. */
export const entryName = (project: Project, frame: string) => path.join(project.dir, `${frame}.entry.js`);
