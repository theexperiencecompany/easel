import { globSync } from "node:fs";
import path from "node:path";
import { parseSync } from "oxc-parser";
import { UserError } from "./projects.ts";

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type Options = { base?: string; query?: string; import?: string; eager?: boolean };

/** Writes out `import.meta.glob("./*.svg", { ... })`, which only a bundler knows: an import for each file it matches, by the file's path as the pattern gives it. */
export function writeOutGlobs(file: string, source: string): string {
  if (!source.includes("import.meta.glob")) return source;
  const calls: Node[] = [];
  walk(parseSync(file, source).program as unknown as Node, (node) => {
    const callee = node.callee as Node | undefined;
    if (node.type === "CallExpression" && callee && source.slice(callee.start, callee.end) === "import.meta.glob") calls.push(node);
  });
  let count = 0;
  let written = source;
  const imports: string[] = [];
  // Last first, so the places of the others stay right.
  for (const call of calls.reverse()) {
    const [patterns, options = {}] = (call.arguments as Node[]).map((node) => literal(node, file)) as [string | string[], Options?];
    const folder = path.resolve(path.dirname(file), options.base ?? ".");
    const wanted = [patterns].flat();
    const matched = globSync(wanted.filter((pattern) => !pattern.startsWith("!")), { cwd: folder, exclude: wanted.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1)) }).sort();
    const entries = matched.map((found) => {
      const address = JSON.stringify(path.join(folder, found) + (options.query ?? ""));
      const key = JSON.stringify(`${wanted[0]?.startsWith("./") ? "./" : ""}${path.normalize(found)}`);
      if (!options.eager) return `${key}: () => import(${address})${options.import ? `.then((all) => all[${JSON.stringify(options.import)}])` : ""}`;
      const name = `$glob${count++}`;
      imports.push(options.import && options.import !== "*" ? `import { ${options.import} as ${name} } from ${address};` : `import * as ${name} from ${address};`);
      return `${key}: ${name}`;
    });
    // As many lines as before, so an error still names the right one.
    const lines = "\n".repeat(source.slice(call.start, call.end).split("\n").length - 1);
    written = `${written.slice(0, call.start)}({ ${entries.join(", ")} }${lines})${written.slice(call.end)}`;
  }
  return `${written}\n${imports.join("\n")}`;
}

function walk(node: Node, visit: (node: Node) => void) {
  visit(node);
  for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === "object" && typeof (child as Node).type === "string") walk(child as Node, visit);
}

function literal(node: Node, file: string): unknown {
  if (node.type === "Literal") return node.value;
  if (node.type === "ArrayExpression") return (node.elements as Node[]).map((each) => literal(each, file));
  if (node.type === "ObjectExpression") return Object.fromEntries((node.properties as Node[]).map((each) => {
    const key = each.key as Node;
    return [key.name ?? key.value, literal(each.value as Node, file)];
  }));
  throw new UserError(400, `${file}\nimport.meta.glob takes only plain text and values`);
}
