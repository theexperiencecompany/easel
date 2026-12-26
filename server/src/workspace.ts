import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { createServer, type ModuleNode, type Plugin, type ViteDevServer } from "vite";
import { gaia } from "../adapters/gaia/adapter.ts";
import type { Adapter } from "./adapter.ts";
import { splitBarrels } from "./barrels.ts";
import { LIBRARY_FORMAT } from "./deps.ts";
import { HOME, STATE } from "./paths.ts";
import { designFile, type Project, UserError } from "./projects.ts";
import { Styles } from "./styles.ts";

const ADAPTERS: Adapter[] = [gaia];
const RUNTIME = path.join(HOME, "server/runtime");
const BOOT = readFileSync(path.join(RUNTIME, "boot.js"), "utf8");
const ENTRY = "\0easel-frame:";
const IDLE_MS = 15 * 60_000;
const NEXT = ["dynamic", "error", "image", "link", "navigation", "script", "font/google", "font/local"];

/** One worktree's compiler. It compiles only what a design imports, when a page asks for it. */
export type Workspace = {
  adapter: Adapter;
  vite: ViteDevServer;
  styles: Styles;
  base: string;
  root: string;
  usedAt: number;
};

const open = new Map<string, Promise<Workspace>>();
/** Told which design files a saved file reaches. */
type OnDesignsChanged = (root: string, files: string[]) => void;

export function openWorkspace(root: string, http: Server, onDesignsChanged: OnDesignsChanged): Promise<Workspace> {
  let workspace = open.get(root);
  if (!workspace) {
    workspace = start(root, http, onDesignsChanged);
    open.set(root, workspace);
    workspace.catch(() => open.delete(root));
  }
  void workspace.then((ready) => { ready.usedAt = Date.now(); }, () => {});
  return workspace;
}

/** The workspace serving this URL, when it is already open. */
export async function workspaceFor(url: string): Promise<Workspace | null> {
  for (const pending of open.values()) {
    const workspace = await pending.catch(() => null);
    if (workspace && url.startsWith(workspace.base)) {
      workspace.usedAt = Date.now();
      return workspace;
    }
  }
  return null;
}

setInterval(async () => {
  for (const [root, pending] of open) {
    const workspace = await pending.catch(() => null);
    if (!workspace || workspace.vite.ws.clients.size > 0 || Date.now() - workspace.usedAt < IDLE_MS) continue;
    open.delete(root);
    await workspace.vite.close();
  }
}, 60_000).unref();

async function start(root: string, http: Server, onDesignsChanged: OnDesignsChanged): Promise<Workspace> {
  const found = ADAPTERS.map((adapter) => ({ adapter, app: adapter.findApp(root) })).find(({ app }) => app);
  if (!found?.app) throw new UserError(400, `Easel has no adapter for ${root}. Add one in ${HOME}/server/adapters`);
  const { adapter, app } = found;
  if (!existsSync(path.join(app, "node_modules"))) throw new UserError(400, `${app} has no node_modules. Install its packages first`);

  const key = createHash("sha256").update(root).digest("hex").slice(0, 8);
  const cache = path.join(STATE, "cache", key);
  const designs = path.join(root, ".easel");
  const base = `/w/${key}/`;
  mkdirSync(cache, { recursive: true });

  const { sheets, sources } = adapter.styles(app);
  const css = path.join(cache, "app.css");
  writeFileSync(css, [`@import "${sheets.at(-1)}";`, ...[...sources, designs].map((dir) => `@source "${dir}";`), ""].join("\n"));

  const styles = new Styles();
  const vite = await createServer({
    configFile: false,
    envDir: false,
    root: app,
    base,
    cacheDir: path.join(cache, "vite"),
    appType: "custom",
    logLevel: "error",
    server: {
      middlewareMode: true,
      forwardConsole: false,
      hmr: { server: http, path: "hmr", overlay: false },
      fs: { strict: false },
      watch: { ignored: ["**/.next/**", "**/.open-next/**", "**/dist/**", "**/coverage/**"] },
    },
    css: { postcss: { plugins: [] } },
    resolve: {
      alias: [
        ...NEXT.map((name) => ({ find: new RegExp(`^next/${name}(\\.js)?$`), replacement: path.join(RUNTIME, "next", `${name.replace("/", "-")}.tsx`) })),
        ...adapter.alias(app, root),
      ],
      dedupe: ["react", "react-dom"],
    },
    define: {
      ...Object.fromEntries(Object.entries(adapter.env).map(([name, value]) => [`process.env.${name}`, value])),
      "process.env.NODE_ENV": '"development"',
      "process.env": "({})",
    },
    optimizeDeps: {
      entries: [path.join(designs, "**/*.tsx"), adapter.providers],
      exclude: adapter.barrels(app).map(({ name }) => name),
      include: ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"],
    },
    plugins: [{ name: LIBRARY_FORMAT }, splitBarrels(adapter.barrels(app)), designPlugin({ app, sheets: [...sheets.slice(0, -1), css], designs, adapter, onDesignsChanged: (files) => onDesignsChanged(root, files) }), react(), styles.plugin()],
  });
  return { adapter, vite, styles, base, root, usedAt: Date.now() };
}

function designPlugin(options: { app: string; sheets: string[]; designs: string; adapter: Adapter; onDesignsChanged: (files: string[]) => void }): Plugin {
  const { app, sheets, designs, adapter } = options;
  const insideApp = path.join(app, "src/easel.tsx");
  const outside = [designs, RUNTIME, path.dirname(adapter.providers), path.join(HOME, "node_modules")];
  return {
    name: "easel",
    enforce: "pre",
    async resolveId(source, importer) {
      if (source.startsWith(ENTRY)) return source;
      // Packages belong to the app, so files outside it look them up from inside it.
      const bare = /^[@a-z]/i.test(source);
      if (bare && importer && (importer.startsWith(ENTRY) || outside.some((dir) => importer.startsWith(dir)))) {
        if (source.startsWith("@fontsource")) return path.join(HOME, "node_modules", source);
        return this.resolve(source, insideApp, { skipSelf: true });
      }
    },
    load(id) {
      if (!id.startsWith(ENTRY)) return;
      const design = JSON.stringify(id.slice(ENTRY.length));
      return [
        ...sheets.map((sheet) => `import ${JSON.stringify(sheet)};`),
        `import { mount } from ${JSON.stringify(path.join(RUNTIME, "mount.tsx"))};`,
        `import Providers from ${JSON.stringify(adapter.providers)};`,
        `import Design from ${design};`,
        "mount(Design, Providers);",
      ].join("\n");
    },
    transform(code, id) {
      // next/font/local takes paths relative to the file that calls it.
      if (!id.includes("/node_modules/") && code.includes("next/font/local")) {
        return code.replace(/\b(path|src):\s*(["'])(\.{1,2}\/[^"']+)\2/g, "$1: new URL($2$3$2, import.meta.url).href");
      }
    },
    handleHotUpdate({ modules }) {
      const files = designsReached(modules, designs);
      if (files.length > 0) options.onDesignsChanged(files);
    },
  };
}

function designsReached(changed: ModuleNode[], designs: string): string[] {
  const found = new Set<string>();
  const seen = new Set<ModuleNode>();
  const queue = [...changed];
  for (let module = queue.pop(); module; module = queue.pop()) {
    if (seen.has(module)) continue;
    seen.add(module);
    if (module.file?.startsWith(designs) && module.file.endsWith(".tsx")) found.add(module.file);
    queue.push(...module.importers);
  }
  return [...found];
}

export async function framePage(workspace: Workspace, project: Project, frame: string, theme: string, fits: boolean): Promise<string> {
  // The page asks for its styles once, so they must know a new design's classes before it loads.
  await workspace.styles.read(designFile(project, frame));
  const settings = JSON.stringify({ project: project.id, frame, api: `/data/${project.id}${workspace.adapter.apiPrefix}/` });
  const entry = `/@id/__x00__${ENTRY.slice(1)}${designFile(project, frame)}`;
  const html = `<!doctype html>
<html lang="en" class="${theme}"${fits ? ' style="overflow:hidden"' : ""}>
<head><meta charset="utf-8"><title>${frame}</title>
<script>window.__EASEL__ = ${settings}; __EASEL__.api = location.origin + __EASEL__.api</script>
<script>${BOOT}</script></head>
<body><div id="easel-root"></div><script type="module" src="${entry}" onerror="__EASEL__.failed()"></script></body>
</html>`;
  return workspace.vite.transformIndexHtml(`${workspace.base}frame.html`, html);
}

/** Why a design does not load: the first compile error among the files it imports, or null when all of them compile. */
export async function compileError(workspace: Workspace, file: string): Promise<string | null> {
  const seen = new Set<string>();
  const queue = [`/@fs${file}`];
  for (let url = queue.shift(); url; url = queue.shift()) {
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      await workspace.vite.transformRequest(url);
    } catch (error) {
      return describe(error, workspace.root);
    }
    const module = await workspace.vite.moduleGraph.getModuleByUrl(url);
    for (const imported of module?.importedModules ?? []) if (!/\/node_modules\/|\/vite\/deps\//.test(imported.url)) queue.push(imported.url);
  }
  return null;
}

function describe(error: unknown, root: string): string {
  const { message, loc, frame } = error as { message?: string; loc?: { file?: string; line: number; column: number }; frame?: string };
  const where = loc?.file ? `${path.relative(root, loc.file)}:${loc.line}:${loc.column}\n` : "";
  const text = [where + (message ?? String(error)), message?.includes(frame ?? "\0") ? "" : frame].filter(Boolean).join("\n");
  return text.replaceAll(`${root}/`, "").replace(/\u001b\[[0-9;]*m/g, "").trim();
}
