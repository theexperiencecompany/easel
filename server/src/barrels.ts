import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/** An import such as `@icons` and the index file it stands for. */
export type Barrel = { name: string; index: string };

const STATEMENT = /\b(import|export)\s*\{([^}]*)\}\s*from\s*(["'])([^"']+)\3/g;

/**
 * Points `import { A } from "@icons"` straight at A's own file.
 * An icon library is one index over thousands of files, and every running design would load all of it.
 */
export function splitBarrels(barrels: Barrel[]): Plugin {
  const files = new Map<string, Map<string, string>>();
  const filesOf = (name: string) => {
    const barrel = barrels.find((candidate) => candidate.name === name);
    if (barrel && !files.has(name)) files.set(name, readIndex(barrel.index));
    return files.get(name);
  };
  return {
    name: "easel-barrels",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("/node_modules/") || !/\.[jt]sx?($|\?)/.test(id) || !barrels.some(({ name }) => code.includes(name))) return;
      const split = code.replace(STATEMENT, (statement, keyword: string, names: string, _quote, from: string) => {
        const exports = filesOf(from);
        if (!exports) return statement;
        // Same line count, so error positions and comments still point at the right line.
        const lines = "\n".repeat(statement.split("\n").length - 1);
        const parts = names.split(",").map((name) => name.trim()).filter((name) => name && !name.startsWith("type "));
        return parts.map((part) => {
          const [name = "", alias = name] = part.split(/\s+as\s+/);
          const file = exports.get(name);
          if (!file) throw new Error(`"${name}" is not exported by ${from}`);
          return `${keyword} { ${name} as ${alias} } from ${JSON.stringify(file)}`;
        }).join("; ") + lines;
      });
      return split === code ? undefined : { code: split, map: null };
    },
  };
}

/** Which file each name comes from. Reads `import { A } from "./A.js"` and `export { A } from "./A.js"`. */
function readIndex(index: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, , names = "", , from = ""] of readFileSync(index, "utf8").matchAll(STATEMENT)) {
    for (const name of names.split(",")) {
      const alias = name.trim().split(/\s+as\s+/).pop();
      if (alias) found.set(alias, path.resolve(path.dirname(index), from));
    }
  }
  return found;
}
