import { readFileSync } from "node:fs";
import path from "node:path";
import type { Project } from "./projects.ts";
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

/** The components an element is in, nearest first, where the page does not know the lines that made it. */
export type Named = { project: string; frame: string; names: string[] };

const SHOWN = 4;

/** Finds them in the app's own files. Those of a library are in none, so they drop out. */
export function sourceOfNames(project: Project, files: string[], names: string[]): { source: string | null; component: string | null } {
  const texts = files.filter((file) => /\.[jt]sx$/.test(file)).map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const found = names.flatMap((name) => {
    if (!/^[A-Z][\w$]*$/.test(name)) return [];
    const made = new RegExp(`\\b(?:function|const|class)\\s+${name.replaceAll("$", "\\$")}\\b`);
    for (const { file, text } of texts) {
      const at = text.search(made);
      if (at >= 0) return [{ name, source: `${path.relative(project.root, file)}:${text.slice(0, at).split("\n").length}` }];
    }
    return [];
  }).slice(0, SHOWN);
  return { source: found[0]?.source ?? null, component: found.map(({ name }) => name).reverse().join(" > ") || null };
}
