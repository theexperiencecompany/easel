import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Annotation } from "agentation";
import { splitBarrels } from "../src/barrels.ts";
import { Comments } from "../src/comments.ts";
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
  const plugin = splitBarrels([{ name: "@icons", index: path.join(dir, "index.js") }]);
  const result = (plugin.transform as unknown as (code: string, id: string) => { code: string } | undefined)(code, "/app/x.tsx");
  return result?.code.replaceAll(dir, "");
}

test("icon imports go straight to each icon's file and keep their line count", () => {
  assert.equal(split('import { AIcon, BIcon as B } from "@icons";'), 'import { AIcon as AIcon } from "/A.js"; import { BIcon as B } from "/B.js";');
  assert.equal(split('import {\n  AIcon,\n  type Props,\n} from "@icons";\nrest')?.split("\n").length, 5);
  assert.equal(split('import { x } from "@other"; // @icons'), undefined);
  assert.throws(() => split('import { Nope } from "@icons";'), /"Nope" is not exported by @icons/);
});

const annotation = (id: string, comment: string) => ({
  id, comment, element: "button", elementPath: "x", x: 0, y: 0, timestamp: 0,
  frame: { path: [{ index: 0, id: "frame-v1", url: "http://127.0.0.1:4777/frame/p-1/v1?theme=dark" }] },
}) as Annotation;

function project() {
  const dir = folder();
  mkdirSync(dir, { recursive: true });
  return { id: "p-1", slug: "p", root: dir, dir };
}

test("a Send reaches one waiting agent, with open comments only", async () => {
  const comments = new Comments(project());
  const never = new AbortController().signal;
  comments.put(annotation("a", "Bigger"));
  comments.put(annotation("b", "Bluer"));
  comments.done(1, "Made it bigger");
  const waiting = comments.wait(1000, never);
  comments.send();
  assert.deepEqual((await waiting)?.map(({ n, text, frame }) => ({ n, text, frame })), [{ n: 2, text: "Bluer", frame: "v1" }]);
  assert.equal(await comments.wait(10, never), null);
});

test("a Send with nobody waiting is kept, also when the server restarts", async () => {
  const place = project();
  const before = new Comments(place);
  before.put(annotation("a", "Bigger"));
  before.setOrigin("a", { component: "Card", source: "a.tsx:3" });
  before.send();
  const after = new Comments(place);
  const sent = await after.wait(10, new AbortController().signal);
  assert.deepEqual(sent?.map(({ n, source }) => ({ n, source })), [{ n: 1, source: "a.tsx:3" }]);
});

test("a comment on a whole design goes out at once, and leaves unsent ones behind", async () => {
  const comments = new Comments(project());
  const never = new AbortController().signal;
  comments.put(annotation("a", "Still thinking"));
  const waiting = comments.wait(1000, never);
  comments.say("v2", "Go with this one");
  assert.deepEqual((await waiting)?.map(({ frame, text, element }) => ({ frame, text, element })), [{ frame: "v2", text: "Go with this one", element: null }]);
  assert.deepEqual(comments.list().map(({ state }) => state), ["draft", "taken"]);
  assert.equal(comments.annotations.length, 1);
});

test("an agent that left does not take a Send meant for the next one", async () => {
  const comments = new Comments(project());
  comments.put(annotation("a", "Bigger"));
  const gone = new AbortController();
  const left = comments.wait(1000, gone.signal);
  gone.abort();
  assert.equal(await left, null);
  comments.send();
  assert.equal((await comments.wait(10, new AbortController().signal))?.length, 1);
});

test("where a comment came from is kept when it arrives first, and numbers are never reused", () => {
  const comments = new Comments(project());
  comments.setOrigin("a", { component: "Card", source: "a.tsx:3" });
  comments.put(annotation("a", "Bigger"));
  comments.remove("a");
  comments.put(annotation("b", "Bluer"));
  assert.deepEqual(comments.list().map(({ n, source }) => ({ n, source })), [{ n: 2, source: null }]);
});
