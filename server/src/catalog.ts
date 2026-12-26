import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { countVariations, describeVariation, type Fields } from "../runtime/props.ts";
import type { Described } from "./describe.ts";
import { STATE } from "./paths.ts";
import { changedAt, type ComponentSource, UserError } from "./projects.ts";
import type { Workspace } from "./workspace.ts";

export type CatalogEntry = { group: string; name: string; file: string; export: string; width: number; height: null; variations: { seed: number; label: string }[] };
export type Catalog = { components: CatalogEntry[]; skipped: { file: string; reason: string }[] };
type Known = Described & { at: number };

const COMPONENT_WIDTH = 480;
const PAGE_WIDTH = 1200;
const run = promisify(execFile);

/** Every component under a folder, with variations worth looking at. */
export async function makeCatalog(workspace: Workspace, folder: string, variations: number): Promise<Catalog> {
  const target = path.join(workspace.root, folder);
  if (!target.startsWith(`${workspace.root}/`) || !existsSync(target)) throw new UserError(404, `No folder ${folder} in ${workspace.root}`);
  const catalog: Catalog = { components: [], skipped: [] };
  for (const { file, components, reason } of await describe(workspace, [target])) {
    const relative = path.relative(workspace.root, file);
    if (reason) catalog.skipped.push({ file: relative, reason });
    for (const { export: exported, name, props } of components) {
      catalog.components.push({
        group: groupOf(relative), name, file: relative, export: exported, height: null,
        width: /(Page|Layout|View|Hero|Section|Table|Grid|Screen)$/.test(name) ? PAGE_WIDTH : COMPONENT_WIDTH,
        variations: Array.from({ length: countVariations(props, variations) }, (_, seed) => ({ seed, label: describeVariation(props, seed) })),
      });
    }
  }
  return catalog;
}

/** The props of these components, by `file#export`. Files are read again only when they changed, and all together. */
export async function propsOf(workspace: Workspace, components: ComponentSource[]): Promise<Map<string, Fields | Error>> {
  const files = new Map<string, Known | null>();
  for (const { file } of components) {
    const full = path.join(workspace.root, file);
    if (files.has(full) || !existsSync(full)) continue;
    const saved = cacheFile(workspace, full);
    const known = existsSync(saved) ? (JSON.parse(readFileSync(saved, "utf8")) as Known) : null;
    files.set(full, known?.at === changedAt(full) ? known : null);
  }
  const unread = [...files].filter(([, known]) => !known).map(([file]) => file);
  if (unread.length > 0) for (const known of await describe(workspace, unread)) files.set(known.file, known);

  return new Map(components.map(({ file, export: exported }) => {
    const known = files.get(path.join(workspace.root, file));
    const component = known?.components.find((candidate) => candidate.export === exported);
    const problem = known ? `${file} exports no component "${exported}". It has: ${known.components.map((each) => each.export).join(", ") || known.reason}` : `No file ${file}`;
    return [`${file}#${exported}`, component ? component.props : new UserError(404, problem)];
  }));
}

async function describe(workspace: Workspace, targets: string[]): Promise<Known[]> {
  const { stdout } = await run(process.execPath, ["--max-semi-space-size=2", path.join(import.meta.dirname, "describe.ts"), workspace.root, ...targets], { maxBuffer: 1e9 });
  mkdirSync(path.dirname(cacheFile(workspace, "")), { recursive: true });
  return stdout.split("\n").filter(Boolean).map((line) => {
    const described = JSON.parse(line) as Described;
    const known = { ...described, at: changedAt(described.file) };
    writeFileSync(cacheFile(workspace, described.file), JSON.stringify(known));
    return known;
  });
}

const cacheFile = (workspace: Workspace, file: string) => path.join(STATE, "cache", workspace.key, "props", `${createHash("sha256").update(file).digest("hex").slice(0, 16)}.json`);

/** `apps/web/src/features/todo/components/fields/X.tsx` belongs to `todo`, `.../src/components/ui/X.tsx` to `components/ui`. */
function groupOf(file: string): string {
  const feature = file.match(/\/features\/([^/]+)\//)?.[1];
  return feature ?? path.dirname(file).replace(/^.*\/src\//, "");
}
