import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Barrels } from "../src/barrels.ts";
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
