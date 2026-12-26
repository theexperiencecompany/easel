import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ResolverFactory } from "oxc-resolver";
import { gaia } from "../adapters/gaia/adapter.ts";
import type { Fields } from "../runtime/props.ts";
import { TypeReader } from "./types.ts";

/**
 * Prints the props of every component under some files or folders, as one JSON line per file.
 * Its own process, so what it read is gone when it is done.
 */
export type Described = { file: string; components: { export: string; name: string; props: Fields }[]; reason?: string };

const FORGET_EVERY = 40;
const [root = "", ...targets] = process.argv.slice(2);
const app = gaia.findApp(root) ?? "";
const aliases = gaia.alias(app, root);
const resolver = new ResolverFactory({ extensions: [".ts", ".tsx", ".d.ts"], conditionNames: ["types", "import", "default"] });
const reader = new TypeReader((importer, from) => {
  const alias = aliases.find(({ find }) => find.test(from));
  const target = alias ? from.replace(alias.find, alias.replacement) : from;
  if (!alias && !target.startsWith(".")) return null;
  return resolver.sync(path.dirname(importer), target).path ?? null;
});

for (const [index, file] of targets.flatMap(componentFiles).entries()) {
  if (index % FORGET_EVERY === 0) reader.forget();
  console.log(JSON.stringify(describe(file)));
}

function describe(file: string): Described {
  try {
    if (/\/app\/.*\/?(page|layout|template|loading|default|error|not-found|opengraph-image|twitter-image)\.tsx$/.test(file)) return { file, components: [], reason: "is a route, not a component" };
    if (/["'](server-only|next\/headers|next\/server)["']/.test(readFileSync(file, "utf8"))) return { file, components: [], reason: "runs on the server" };
    const components = reader.components(file);
    return components.length > 0 ? { file, components } : { file, components, reason: "exports no component" };
  } catch (error) {
    return { file, components: [], reason: `could not be read: ${error instanceof Error ? error.message : error}` };
  }
}

function componentFiles(target: string): string[] {
  if (statSync(target).isFile()) return [target];
  return readdirSync(target, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !/\.(test|stories|dev|e2e)\.tsx$|(^|\/)(__tests__|dev|node_modules)\//.test(file))
    .map((file) => path.join(target, file)).sort();
}
