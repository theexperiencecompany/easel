import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import type { StyleAnswer, StyleAsk } from "./styles.ts";

/**
 * Tailwind, in a process of its own. It keeps what it learned while edits are coming and exits when they stop,
 * because its memory is most of what a dev server uses.
 */
const QUIET_MS = 20_000;
type Compiler = Awaited<ReturnType<typeof compile>>;
type Sheet = { compiler: Compiler; classes: Set<string>; imports: string[]; scanner: Scanner };

const sheets = new Map<string, Promise<Sheet>>();
let quiet = setTimeout(stop, QUIET_MS);

process.on("message", async (ask: StyleAsk) => {
  clearTimeout(quiet);
  process.send?.(await answer(ask).catch((error: unknown): StyleAnswer => ({ id: ask.id, error: error instanceof Error ? error.message : String(error) })));
  clearTimeout(quiet);
  quiet = setTimeout(stop, QUIET_MS);
});

function stop() {
  process.disconnect();
}

async function answer({ id, file, output, fresh, classes, sources }: StyleAsk): Promise<StyleAnswer> {
  if (fresh) sheets.delete(file);
  let opening = sheets.get(file);
  if (!opening) sheets.set(file, (opening = open(file, sources)));
  const sheet = await opening;
  for (const name of classes) sheet.classes.add(name);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, sheet.compiler.build([...sheet.classes]));
  writeFileSync(`${output}.classes`, [...sheet.classes].join("\n"));
  return {
    id, imports: sheet.imports, files: sheet.scanner.files,
    folders: sheet.compiler.sources.filter(({ pattern, negated }) => !negated && !pattern.includes("*") && !path.extname(pattern)).map(({ base, pattern }) => `${path.resolve(base, pattern)}/`),
  };
}

async function open(file: string, sources: string[]): Promise<Sheet> {
  const imports = [file];
  const css = [readFileSync(file, "utf8"), ...sources.map((folder) => `@source "${folder}";`)].join("\n");
  const compiler = await compile(css, { base: path.dirname(file), from: file, shouldRewriteUrls: true, onDependency: (dependency) => imports.push(dependency) });
  const scanner = new Scanner({ sources: [...compiler.sources] });
  return { compiler, scanner, imports, classes: new Set(scanner.scan()) };
}
