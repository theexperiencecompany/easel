import { readFileSync } from "node:fs";
import path from "node:path";

/** An import such as `@icons` and the index file it stands for. */
export type Barrel = { name: string; index: string };

const STATEMENT = /\b(import|export)\s*\{([^}]*)\}\s*from\s*(["'])([^"']+)\3/g;
const COMMENT = /\/\/.*|\/\*[\s\S]*?\*\//g;

/**
 * Points `import { A } from "@icons"` straight at A's own file.
 * An icon library is one index over thousands of files, and every running design would load all of it.
 */
export class Barrels {
  readonly #barrels: Barrel[];
  readonly #files = new Map<string, Map<string, string>>();

  constructor(barrels: Barrel[]) {
    this.#barrels = barrels;
  }

  split(code: string): string {
    if (!this.#barrels.some(({ name }) => code.includes(name))) return code;
    return code.replace(STATEMENT, (statement, keyword: string, names: string, _quote, from: string) => {
      const exports = this.#filesOf(from);
      if (!exports) return statement;
      // Same line count, so errors and comments still point at the right line.
      const lines = "\n".repeat(statement.split("\n").length - 1);
      const parts = names.replace(COMMENT, "").split(",").map((name) => name.trim()).filter((name) => name && !name.startsWith("type "));
      return parts.map((part) => {
        const [name = "", alias = name] = part.split(/\s+as\s+/);
        const file = exports.get(name);
        if (!file) throw new Error(`"${name}" is not exported by ${from}`);
        return `${keyword} { ${name} as ${alias} } from ${JSON.stringify(file)}`;
      }).join("; ") + lines;
    });
  }

  #filesOf(name: string): Map<string, string> | undefined {
    const barrel = this.#barrels.find((candidate) => candidate.name === name);
    if (barrel && !this.#files.has(name)) this.#files.set(name, readIndex(barrel.index));
    return this.#files.get(name);
  }
}

/** Which file each name comes from. Reads `import { A } from "./A.js"` and `export { A } from "./A.js"`. */
function readIndex(index: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, , names = "", , from = ""] of readFileSync(index, "utf8").matchAll(STATEMENT)) {
    for (const name of names.replace(COMMENT, "").split(",")) {
      const alias = name.trim().split(/\s+as\s+/).pop();
      if (alias) found.set(alias, path.resolve(path.dirname(index), from));
    }
  }
  return found;
}
