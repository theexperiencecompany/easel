import path from "node:path";
import type { Workspaces } from "./workspace.ts";

export type Compiled = { url: string; line: number; column: number };

/** The source line behind a compiled position, as `file:line` from the repo's root. */
export async function originalSource(workspaces: Workspaces, { url, line, column }: Compiled): Promise<string | null> {
  const [, key = "", file] = new URL(url).pathname.match(/^\/w\/([^/]+)\/f(\/.*)$/) ?? [];
  const found = workspaces.byKey(key);
  if (!found || !file) return null;
  const { workspace, compiler } = found;
  const name = path.relative(workspace.root, decodeURIComponent(file));
  const original = await compiler.originalLine(decodeURIComponent(file), line, column);
  return original ? `${name}:${original}` : name;
}
