import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { init, parse } from "es-module-lexer";
import { ResolverFactory } from "oxc-resolver";
import { type Plugin, rolldown } from "rolldown";
import { isPackage, readImports } from "./imports.ts";
import type { LibraryBuild, LibraryIndex, Wanted } from "./libraries.ts";

/**
 * Builds the packages the app uses into plain browser files, once for each lockfile.
 * Runs as its own process, so none of the bundler's memory stays with the server.
 */
const build = JSON.parse(process.argv[2] ?? "") as LibraryBuild;
const wanted: Wanted = structuredClone(build.wanted);
for (const folder of build.scan) for (const file of sourceFiles(folder)) want(readFileSync(file, "utf8"));
// Compiled code asks for these, though no source file mentions them.
add("react/jsx-dev-runtime", ["jsxDEV", "Fragment"]);
add("react/jsx-runtime", ["jsx", "jsxs", "Fragment"]);
if (!build.production) add("react-refresh/runtime", [], true);
for (const name of build.whole) if (wanted[name]) wanted[name].whole = true;

const mode = build.production ? "production" : "development";
const conditions = ["browser", "import", "module", mode, "default"];
const resolver = new ResolverFactory({ conditionNames: conditions, mainFields: ["browser", "module", "main"], extensions: [".mjs", ".js", ".cjs", ".json"] });
await init();
const index: LibraryIndex = { libraries: {} };
const input: Record<string, string> = {};
for (const [name, { names, whole }] of Object.entries(wanted)) {
  const place = build.from.map((folder) => resolver.sync(folder, name).path).find(Boolean);
  if (!place || !/\.[cm]?js$/.test(place)) continue;
  const commonjs = !hasModuleSyntax(place);
  const file = name.replace(/[^\w]+/g, "_");
  index.libraries[name] = { file: `${file}.js`, names, whole, commonjs };
  input[file] = `easel-library:${name}`;
}

const places = new Map(Object.keys(index.libraries).map((name) => [name, build.from.find((folder) => resolver.sync(folder, name).path) as string]));
const SINGLE = /^(react|react-dom|scheduler)(\/|$)/;
const standIns = Object.keys(build.standIns);
const plugin: Plugin = {
  name: "easel-libraries",
  resolveId(source, importer) {
    if (source.startsWith("easel-library:")) return source;
    const standIn = standIns.find((name) => source === name || source === `${name}.js`);
    if (standIn) return { id: `/easel-stand-in/${standIn}`, external: true };
    // Two copies of React in one page break every hook, and packages can bring their own.
    const single = SINGLE.exec(source) && importer !== undefined ? build.from.map((folder) => resolver.sync(folder, source).path).find(Boolean) : null;
    if (single) return single;
    if (builtinModules.includes(source.replace(/^node:/, "")) || /\.wasm(\?|$)/.test(source)) return "\0nothing";
    if (importer?.startsWith("easel-library:")) return resolver.sync(places.get(source) ?? build.from[0] ?? "", source).path ?? null;
    return null;
  },
  load(id) {
    if (id === "\0nothing") return "export default {}";
    // Only for the server, such as next/og's image code.
    if (/\.wasm(\?|$)/.test(id)) return "export default {}";
    if (id.endsWith(".css")) return { code: `const s=document.createElement("style");s.textContent=${JSON.stringify(readFileSync(id, "utf8"))};document.head.append(s)`, moduleType: "js" };
    if (!id.startsWith("easel-library:")) return null;
    const name = id.slice("easel-library:".length);
    const library = index.libraries[name];
    if (!library) return null;
    // Reading names off the whole module keeps one form for every package, and the bundler still drops what nobody asked for.
    const lines = [`import * as all from ${JSON.stringify(name)};`];
    if (library.whole && !library.commonjs) lines.push(`export * from ${JSON.stringify(name)};`);
    else for (const [position, exported] of library.names.filter((exported) => exported !== "default").entries()) lines.push(`const v${position} = all[${JSON.stringify(exported)}]; export { v${position} as ${exported} };`);
    if (library.names.includes("default") || library.commonjs) lines.push(library.commonjs && library.whole ? "export default all.default ?? all;" : "export default all.default;");
    return lines.join("\n");
  },
};

const draft = `${build.folder}.${process.pid}`;
const bundle = await rolldown({
  input, plugins: [plugin], platform: "browser", cwd: build.from[0], logLevel: "silent", shimMissingExports: true, preserveEntrySignatures: "allow-extension",
  // Not "import": the bundler adds that or "require" itself, by how each package was asked for.
  resolve: { conditionNames: ["browser", "module", mode, "default"], mainFields: ["browser", "module", "main"] },
  transform: { define: { "process.env.NODE_ENV": JSON.stringify(mode), "process.env": "{}", global: "globalThis" } },
});
await bundle.write({ dir: draft, format: "esm", entryFileNames: "[name].js", chunkFileNames: "c-[hash].js", sourcemap: false, minify: { compress: true, mangle: false, codegen: { removeWhitespace: true } } });
await bundle.close();
writeFileSync(path.join(draft, "index.json"), JSON.stringify(index));
// Named by what is in it, and never replaced: pages keep its files for good, and those of another build have other names.
const content = createHash("sha256");
for (const file of readdirSync(draft).sort()) content.update(file).update(readFileSync(path.join(draft, file)));
const name = content.digest("hex").slice(0, 12);
const folder = path.join(path.dirname(build.folder), name);
try {
  renameSync(draft, folder);
} catch (error) {
  // Another build of the same was quicker.
  if (!existsSync(path.join(folder, "index.json"))) throw error;
  rmSync(draft, { recursive: true, force: true });
}
process.stdout.write(name);

function add(name: string, names: string[], whole = false) {
  const entry = (wanted[name] ??= { names: [], whole: false });
  entry.names = [...new Set([...entry.names, ...names])];
  entry.whole ||= whole;
}

function want(code: string) {
  for (const { from, names, whole } of readImports(code)) if (isPackage(from) && !build.ignore.some((start) => from.startsWith(start))) add(from, names, whole);
  for (const [, from = ""] of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) if (isPackage(from) && !build.ignore.some((start) => from.startsWith(start))) add(from, ["default"], true);
}

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !/\.(test|e2e|d)\.tsx?$|__tests__|node_modules/.test(file)).map((file) => path.join(folder, file));
}

function hasModuleSyntax(file: string): boolean {
  if (file.endsWith(".mjs")) return true;
  if (file.endsWith(".cjs")) return false;
  return parse(readFileSync(file, "utf8"))[3];
}
