import { SourceMap } from "node:module";
import path from "node:path";
import { workspaceFor } from "./workspace.ts";

export type Compiled = { url: string; line: number; column: number };

/** The source line behind a compiled position, as `file:line` from the repo's root, or null when Vite no longer has that file. */
export async function originalSource({ url, line, column }: Compiled): Promise<string | null> {
  const { pathname } = new URL(url);
  const workspace = await workspaceFor(pathname);
  const module = await workspace?.vite.moduleGraph.getModuleByUrl(pathname.slice(workspace.base.length - 1));
  if (!workspace || !module?.file) return null;
  const file = path.relative(workspace.root, module.file);
  const map = module.transformResult?.map;
  if (!map || !("mappings" in map) || !map.mappings) return file;
  const entry = new SourceMap(map as ConstructorParameters<typeof SourceMap>[0]).findEntry(line - 1, column - 1);
  return "originalLine" in entry ? `${file}:${entry.originalLine + 1}` : file;
}
