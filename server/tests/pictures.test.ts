import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Hub } from "../src/events.ts";
import { Pictures } from "../src/pictures.ts";
import type { Workspaces } from "../src/workspace.ts";

type Sent = { job: string; frame: string };

/** A project with two designs of their own, and a renderer that only listens. */
function setUp() {
  const dir = mkdtempSync(path.join(tmpdir(), "easel-"));
  const frame = { width: 480, height: null, theme: "dark" };
  writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ title: "P", api: "sample", sections: [], frames: { v1: frame, v2: frame } }));
  const sent: Sent[] = [];
  const hub = { has: () => true, send: (_topic: string, job: Sent) => sent.push(job) } as unknown as Hub;
  const workspaces = { open: () => ({ still: { needs: async () => [] } }) } as unknown as Workspaces;
  const taken: { frame: string; error: string | null }[] = [];
  const pictures = new Pictures(hub, workspaces, () => true, (_project, name, result) => taken.push({ frame: name, error: "error" in result ? result.error : null }), () => {});
  return { pictures, sent, taken, project: { id: "p-1", slug: "p", root: dir, dir } };
}

const soon = () => new Promise((resolve) => setTimeout(resolve, 20));

test("work of a picture page that went away is given up at once, also when the next page is already there", async () => {
  const { pictures, taken, project } = setUp();
  const first = pictures.started();
  const picture = pictures.take(project, "v1");
  await soon();
  pictures.started();
  pictures.stopped(first);
  assert.match((await Promise.race([picture, soon()])) as string, /never finished/);
  assert.deepEqual(taken.map(({ frame }) => frame), ["v1"]);
});

test("work of the page that is there goes on when an older one leaves", async () => {
  const { pictures, sent, taken, project } = setUp();
  const first = pictures.started();
  pictures.started();
  const picture = pictures.take(project, "v1");
  await soon();
  pictures.stopped(first);
  assert.deepEqual(taken, []);
  pictures.answered(sent[0]?.job ?? "", { v1: { height: 100 } });
  assert.equal(await picture, null);
});

test("a page that is leaving gets nothing new, and the next page goes on with the rest", async () => {
  const { pictures, sent, project } = setUp();
  const first = pictures.started();
  const one = pictures.take(project, "v1");
  await soon();
  pictures.leaving();
  pictures.answered(sent[0]?.job ?? "", { v1: { height: 100 } });
  assert.equal(await one, null);
  const two = pictures.take(project, "v2");
  await soon();
  assert.equal(sent.length, 1);
  pictures.started();
  pictures.stopped(first);
  await soon();
  assert.deepEqual(sent.map(({ frame }) => frame), ["v1", "v2"]);
  pictures.answered(sent[1]?.job ?? "", { v2: { height: 100 } });
  assert.equal(await two, null);
});
