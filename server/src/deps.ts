import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import path from "node:path";
import type { Workspace } from "./workspace.ts";

/** Pages keep libraries forever. Change this when the rewriting below changes, and Vite gives them all new addresses. */
export const LIBRARY_FORMAT = "easel-libraries-2";

const RELATIVE_IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.\/[^"'?]+\.js)\2/g;
/** A file outside the libraries, such as Easel's stand-in for next/navigation. */
const FILE_IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])(\/[^"'?]+\.[jt]sx?)\2/g;

/**
 * Serves a prebuilt library straight from disk, and says whether it did.
 * Vite would keep every library's code and source map in memory after serving it. They are the bulk of what a design loads.
 */
export async function serveLibrary(workspace: Workspace, url: URL, res: ServerResponse): Promise<boolean> {
  const folder = path.join(workspace.vite.config.cacheDir, "deps");
  const file = url.pathname.slice(workspace.base.length + "@fs".length);
  const version = url.searchParams.get("v");
  const libraries = workspace.vite.environments.client.depsOptimizer;
  if (path.dirname(file) !== folder || !version || version !== libraries?.metadata.browserHash || !existsSync(file)) return false;

  // Libraries import each other without the version. Adding it keeps one copy of each in the page.
  const code = (await readFile(file, "utf8"))
    .replace(RELATIVE_IMPORT, (_all, before: string, quote: string, target: string) => `${before}${quote}${target}?v=${version}${quote}`)
    .replace(FILE_IMPORT, (_all, before: string, quote: string, target: string) => `${before}${quote}${workspace.base}@fs${target}${quote}`)
    .replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n");
  res.writeHead(200, { "content-type": "text/javascript", "cache-control": "max-age=31536000, immutable" });
  res.end(code);
  return true;
}
