import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const BOOT = readFileSync(path.join(import.meta.dirname, "../runtime/boot.js"), "utf8");

type Told = { type: string; late?: string[]; text?: string };
type Page = { fetch(address: string): Promise<Response>; XMLHttpRequest: new () => Asked; settle(): Promise<void>; told: Told[] };

/** A request whose answer the test gives. */
class Asked extends EventTarget {
  static HEADERS_RECEIVED = 2;
  readyState = 0;
  status = 0;
  headers: Record<string, string> = {};
  open(_method: string, _address: string) {}
  send() {}
  getResponseHeader(name: string) { return this.headers[name] ?? null; }
  answer(status: number, headers: Record<string, string> = {}) {
    Object.assign(this, { status, headers, readyState: 4 });
    for (const event of ["readystatechange", "load", "loadend"]) this.dispatchEvent(new Event(event));
  }
}

/** The script every design starts with, in as much of a page as it needs. `answer` stands in for the network. */
function page(answer: (address: string) => Promise<Response>): Page {
  const told: Told[] = [];
  class Quiet { observe() {} disconnect() {} }
  // A class of its own each time, since the script changes it.
  class Request extends Asked {}
  const window: Record<string, unknown> = {
    fetch: answer, XMLHttpRequest: Request, HTMLMediaElement: class {}, HTMLImageElement: class {}, HTMLSourceElement: class {}, MutationObserver: Quiet, PerformanceObserver: Quiet, performance, setTimeout, console, URL,
    __EASEL__: { frame: "v1", project: "p-aaaaaa", still: true, bundled: true },
    location: { origin: "http://easel", href: "http://easel/frame/p-aaaaaa/v1" }, addEventListener() {},
    parent: { location: { pathname: "/render" }, postMessage: (message: Told) => told.push(message) },
    document: { fonts: { status: "loaded" }, images: [], querySelectorAll: () => [], getAnimations: () => [], getElementById: () => null, createElement: () => ({ style: {}, dataset: {} }), documentElement: { append() {} } },
  };
  window.window = window;
  runInNewContext(BOOT, window);
  const { fetch, XMLHttpRequest, __EASEL__: easel } = window as unknown as Page & { __EASEL__: { settle(quiet: number): Promise<void> } };
  return { fetch, XMLHttpRequest, settle: () => easel.settle(100), told };
}

test("a picture waits for a call, for the rest of its answer, and for the calls that follow", async () => {
  const slow = (body: string, ms: number) => new Response(new ReadableStream({ async start(out) { await sleep(ms); out.enqueue(new TextEncoder().encode(body)); out.close(); } }));
  const { fetch, settle, told } = page(async (address) => { await sleep(300); return slow(JSON.stringify(address), 500); });
  let shown = "loading";
  void (async () => {
    const first = await (await fetch("/source/library/a")).json();
    shown = `${first} and ${await (await fetch("/source/library/b")).json()}`;
  })();
  await settle();
  assert.equal(shown, "/source/library/a and /source/library/b");
  assert.deepEqual(told.map(({ type, late }) => [type, [...(late ?? [])]]), [["ready", []]]);
});

test("a call that does not come is named after ten seconds, and one that never comes on purpose is not waited for", { timeout: 20_000 }, async () => {
  const hanging = page(() => new Promise(() => {}));
  void hanging.fetch("/source/library/slow?x=1");
  const asked = new hanging.XMLHttpRequest();
  asked.open("post", "http://easel/data/p-aaaaaa/@v1/api/v1/tasks");
  asked.send();
  const start = performance.now();
  await hanging.settle();
  assert.ok(performance.now() - start > 9_000 && performance.now() - start < 12_000);
  assert.deepEqual([...(hanging.told[0]?.late ?? [])], ["GET /source/library/slow", "POST /api/v1/tasks"]);

  const never = page(async () => new Response("", { headers: { "x-easel-never": "1" } }));
  let answered = false;
  void never.fetch("/data/p-aaaaaa/@v1/api/v1/tasks").then(() => { answered = true; });
  const silent = new never.XMLHttpRequest();
  silent.open("GET", "/data/p-aaaaaa/@v1/api/v1/tasks");
  silent.addEventListener("load", () => { answered = true; });
  silent.send();
  silent.answer(200, { "x-easel-never": "1" });
  const from = performance.now();
  await never.settle();
  assert.ok(performance.now() - from < 2_000);
  assert.equal(answered, false);
  assert.deepEqual([...(never.told[0]?.late ?? [])], []);
});

test("after a failure a picture waits for the app to try again", async () => {
  let turn = 0;
  const { fetch, settle } = page(async () => new Response("{}", { status: ++turn < 3 ? 500 : 200 }));
  void (async () => { while (!(await fetch("/data/p-aaaaaa/@v1/api/v1/tasks")).ok) await sleep(1000); })();
  await settle();
  assert.equal(turn, 3);
});
