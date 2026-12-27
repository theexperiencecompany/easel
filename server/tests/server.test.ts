import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Barrels } from "../src/barrels.ts";
import { writeOutGlobs } from "../src/glob.ts";
import { matchSample } from "../src/sample.ts";

const folder = () => mkdtempSync(path.join(tmpdir(), "easel-"));

test("an exact sample beats one with parameters", () => {
  const samples = { "GET /todos/:id": "one", "GET /todos/counts": "counts", "POST /todos": "made" };
  assert.deepEqual(matchSample(samples, "GET", "/todos/counts"), { answer: "counts", params: {} });
  assert.deepEqual(matchSample(samples, "GET", "/todos/a%20b/"), { answer: "one", params: { id: "a b" } });
  assert.equal(matchSample(samples, "DELETE", "/todos/1"), null);
  assert.equal(matchSample(samples, "GET", "/todos/1/more"), null);
});

function split(code: string) {
  const dir = folder();
  writeFileSync(path.join(dir, "index.js"), 'import { AIcon } from "./A.js";\nexport { BIcon } from "./B.js";\nexport { AIcon };');
  return new Barrels([{ name: "@icons", index: path.join(dir, "index.js") }]).split(code).replaceAll(dir, "");
}

test("icon imports go straight to each icon's file and keep their line count", () => {
  assert.equal(split('import { AIcon, BIcon as B } from "@icons";'), 'import { AIcon as AIcon } from "/A.js"; import { BIcon as B } from "/B.js";');
  assert.equal(split('import {\n  AIcon,\n  type Props,\n} from "@icons";\nrest').split("\n").length, 5);
  assert.equal(split('import { x } from "@other"; // @icons'), 'import { x } from "@other"; // @icons');
  assert.throws(() => split('import { Nope } from "@icons";'), /"Nope" is not exported by @icons/);
});

test("a glob becomes an import for each file, and the lines below it keep their number", () => {
  const dir = folder();
  mkdirSync(path.join(dir, "art/cat"), { recursive: true });
  for (const name of ["art/b.webp", "art/cat/a.webp", "art/no.txt"]) writeFileSync(path.join(dir, name), "");
  const write = (source: string) => writeOutGlobs(path.join(dir, "file.ts"), source).replaceAll(dir, "");
  const eager = write('const art = import.meta.glob("./**/*.webp", {\n  base: "./art",\n  query: "?url",\n  import: "default",\n  eager: true,\n});\nrest');
  assert.match(eager, /"\.\/b\.webp": \$glob0, "\.\/cat\/a\.webp": \$glob1/);
  assert.match(eager, /import \{ default as \$glob1 \} from "\/art\/cat\/a\.webp\?url";/);
  assert.doesNotMatch(eager, /no\.txt/);
  assert.equal(eager.split("\n").indexOf("rest"), 6);
  assert.match(write('import.meta.glob(["./art/*.webp"])'), /"\.\/art\/b\.webp": \(\) => import\("\/art\/b\.webp"\)/);
  assert.throws(() => write("import.meta.glob(name)"), /only plain text/);
});

test("a build of the packages never takes the files of another away", () => {
  const dir = folder();
  // Asked for the same, but the code read for more names differs in between.
  const build = (code: string) => {
    writeFileSync(path.join(dir, "code.ts"), code);
    const wish = { folder: path.join(dir, "out/asked"), from: [import.meta.dirname], scan: [dir], wanted: { react: { names: ["useState"], whole: false } }, whole: [], ignore: [], standIns: {}, production: true };
    return path.join(dir, "out", execFileSync(process.execPath, [path.join(import.meta.dirname, "../src/build-libraries.ts"), JSON.stringify(wish)], { encoding: "utf8" }));
  };
  const first = build("");
  const files = readdirSync(first);
  const second = build('import { createPortal } from "react-dom";');
  assert.notEqual(first, second);
  for (const file of files) assert.ok(existsSync(path.join(first, file)), file);
  assert.equal(build('import { createPortal } from "react-dom";'), second);
});
