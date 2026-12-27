// What a page, an agent and the app's renderer see of the server, over HTTP and WebSocket, in a
// small made-up worktree. Needs build/easel:
//   blood build easel.cli.main -o build/easel && node --test serve/server.test.mjs
// The renderer is a stand-in that takes no pictures. Pages are stand-ins that load no code by themselves.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer as createService, get, request } from "node:http";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { after, afterEach, before, test as nodeTest } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const home = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = process.env.EASEL_BIN ?? join(home, "build/easel");
const tmp = join(home, ".tmp/server-test", String(process.pid));
const state = join(tmp, "state");
const root = join(tmp, "root");
const id = "p-aaaaaa";
const dir = join(root, ".easel/p");
const key = createHash("sha256").update(root).digest("hex").slice(0, 8);
const REST_MS = 2500;
/** A keychain of its own, so the person's is never touched. */
const keychain = join(tmp, "test.keychain");
const security = (...args) => execFileSync("/usr/bin/security", args, { stdio: "ignore" });
const easel = (args, input) => execFileSync(bin, args, { cwd: tmp, input, encoding: "utf8", env: { ...process.env, EASEL_DIR: state, EASEL_KEYCHAIN: keychain } });
const test = (name, run) => nodeTest(name, { timeout: 90_000 }, run);
let port;
let server;
/** Closed after each test, so one that fails does not disturb the next. */
const open = new Set();

const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.new`, text); renameSync(`${file}.new`, file); };
const component = (name, seed = 0) => ({ width: 300, height: null, theme: "dark", component: { file: `apps/web/src/${name}.tsx`, export: name, seed, props: {} } });
const frames = { design: { width: 480, height: null, theme: "dark" }, tall: { width: 480, height: 900, theme: "light" }, ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`card-${i}`, component("Card", i)])), other: component("Other") };
const DESIGN = 'import { Card } from "@/Card";\nexport default function Design() { return <Card title="Hi" />; }\n';
const TALL = "export default function Tall() { return <p>Tall</p>; }\n";
const SAMPLES = `export default {
  "GET /todos": [{ id: 1 }], "GET /todos/:id": ({ params }) => ({ id: params.id }),
  "GET /state": ({ frame, never, fail }) => (frame === "design" ? never() : frame === "tall" ? fail(503) : { frame }),
  "GET /broken": ({ fail }) => fail(),
};
`;
const canvasFile = join(dir, "canvas.json");
const writeCanvas = (more = {}) => put(canvasFile, `${JSON.stringify({ title: "P", api: "sample", sections: [{ title: "All", columns: Object.keys(frames).map((f) => [f]) }], frames, extra: { kept: [1, 2] }, ...more }, null, 2)}\n`);

async function start() {
  const log = openSync(join(tmp, "server.log"), "a");
  server = spawn(bin, ["serve"], { cwd: tmp, env: { ...process.env, EASEL_DIR: state, EASEL_PORT: String(port), EASEL_REST_MS: String(REST_MS), EASEL_KEYCHAIN: keychain }, stdio: ["ignore", log, log] });
  for (let i = 0; i < 200; i++) {
    if (await fetch(url("/api/health")).then((r) => r.ok, () => false)) return;
    await sleep(25);
  }
  throw new Error(`No server. ${readFileSync(join(tmp, "server.log"), "utf8").slice(-2000)}`);
}
const stop = () => new Promise((done) => { server.once("exit", done); server.kill(); });

const url = (path) => `http://127.0.0.1:${port}${path}`;
const api = (path) => url(`/api/projects/${id}${path}`);
async function ask(address, { method = "GET", body, headers = {} } = {}) {
  const r = await fetch(address, { method, headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let value = text;
  try { value = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, body: value };
}
const post = (address, body = {}) => ask(address, { method: "POST", body });
/** Headers that fetch does not allow to set. */
const rawAnswer = (path, headers = {}, method = "GET") => new Promise((done, fail) => {
  request({ port, host: "127.0.0.1", path, headers, method, agent: false }, (r) => {
    let body = "";
    r.setEncoding("utf8").on("data", (part) => { body += part; }).on("error", fail).on("end", () => done({ status: r.statusCode, headers: r.headers, body }));
  }).on("error", fail).end();
});
const raw = async (path, headers) => (await rawAnswer(path, headers)).status;

/** Listens to a topic, and waits for messages by type. */
async function page(topic) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/events/${topic}`);
  open.add(socket);
  socket.on("close", () => open.delete(socket));
  const heard = [];
  const waiting = new Set();
  socket.on("message", (data) => {
    const at = performance.now();
    heard.push({ ...JSON.parse(data), at });
    for (const look of waiting) look();
  });
  await new Promise((done, fail) => { socket.once("open", done); socket.once("error", fail); });
  return {
    socket, heard,
    close: () => new Promise((done) => { socket.once("close", done); socket.close(); }),
    next: (fits, ms = 8000) => new Promise((done, fail) => {
      const timer = setTimeout(() => { waiting.delete(look); fail(new Error(`Not heard on ${topic}: ${fits}. Heard: ${JSON.stringify(heard).slice(0, 1500)}`)); }, ms);
      function look() {
        const at = heard.findIndex((m) => (typeof fits === "string" ? m.type === fits : fits(m)));
        if (at < 0) return;
        clearTimeout(timer);
        waiting.delete(look);
        done(heard.splice(at, 1)[0]);
      }
      waiting.add(look);
      look();
    }),
  };
}
const annotation = (name, comment, frame = "design") => ({ id: name, comment, element: "button", elementPath: "x", x: 0, y: 0, timestamp: 0, frame: { path: [{ index: 0, id: "f", url: url(`/frame/${id}/${frame}?theme=dark`) }] } });
const agentation = (path) => url(`/agentation/${id}${path}`);
const comments = async () => (await ask(api("/comments?all"))).body;
const auto = (on) => post(api("/auto"), { on });

afterEach(async () => { for (const socket of open) await new Promise((done) => { socket.once("close", done); socket.close(); }); });
before(async () => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(state, "projects"), { recursive: true });
  security("create-keychain", "-p", "test", keychain);
  security("unlock-keychain", "-p", "test", keychain);
  security("set-keychain-settings", keychain);
  writeFileSync(join(state, "home"), home);
  writeFileSync(join(state, "node"), process.execPath);
  writeFileSync(join(state, `projects/${id}.json`), JSON.stringify({ id, root, slug: "p" }));
  put(join(root, "apps/web/package.json"), '{"name":"gaia"}');
  put(join(root, "pnpm-lock.yaml"), "");
  put(join(root, "apps/web/tsconfig.json"), '{"compilerOptions":{"jsx":"react-jsx","strict":true}}');
  mkdirSync(join(root, "apps/web/node_modules"), { recursive: true });
  mkdirSync(join(root, "libs/shared/ts/src"), { recursive: true });
  put(join(root, "apps/web/src/label.ts"), 'export const label = "one";\n');
  put(join(root, "apps/web/src/Card.tsx"), 'import { label } from "./label";\nexport function Card({ title }: { title: string }) { return <b>{title}{label}</b>; }\n');
  put(join(root, "apps/web/src/Other.tsx"), "export function Other({ n }: { n: number }) { return <i>{n}</i>; }\n");
  put(join(dir, "design.tsx"), DESIGN);
  put(join(dir, "tall.tsx"), TALL);
  writeCanvas();
  port = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  await start();
});
after(async () => {
  await stop();
  security("delete-keychain", keychain);
  if (!process.env.EASEL_KEEP) rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("only Easel's own pages and commands are answered", async () => {
  assert.deepEqual((await ask(url("/api/health"))).body, { ok: true });
  assert.equal(await raw("/api/health", { host: "evil.com" }), 403);
  assert.equal(await raw("/api/health", { origin: "http://evil.com" }), 403);
  const own = `127.0.0.1:${port}`;
  for (const headers of [{ origin: `http://${own}` }, { host: `localhost:${port}`, origin: `http://localhost:${port}` }, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }]) assert.equal(await raw("/api/health", headers), 200, JSON.stringify(headers));
  // A site can name this Mac as it likes, and any other page here is not Easel's either.
  for (const headers of [{ host: "evil.com" }, { host: `evil.com:${port}` }, { host: "127.0.0.1" }, { host: "127.0.0.1:1" }, { host: `127.0.0.1.evil.com:${port}` },
    { origin: "http://localhost:3000" }, { origin: "http://127.0.0.1" }, { origin: `https://${own}` }, { origin: "null" }, { origin: `http://${own}.evil.com` },
    { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
    for (const path of ["/api/health", "/source/library/items", `/canvas/${id}`]) assert.equal(await raw(path, headers), 403, `${path} ${JSON.stringify(headers)}`);
  }
  // Only this Mac can connect at all.
  for (const { address, internal, family } of Object.values(networkInterfaces()).flat()) {
    if (internal || family !== "IPv4") continue;
    await assert.rejects(new Promise((done, fail) => get({ host: address, port, path: "/api/health", timeout: 2000 }, done).on("error", fail).on("timeout", function () { this.destroy(new Error("silent")); })), address);
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}/events/${id}`, { origin: "http://evil.com" });
  assert.equal(await new Promise((done) => { socket.once("open", () => done("open")); socket.once("error", () => done("refused")); }), "refused");
});

test("pages, files and what is not there", async () => {
  const canvas = await ask(url(`/canvas/${id}`));
  assert.equal(canvas.status, 200);
  assert.match(canvas.headers.get("content-type"), /text\/html/);
  const asset = canvas.body.match(/\/assets\/[^"]+\.js/)[0];
  assert.match((await ask(url(asset))).headers.get("cache-control"), /immutable/);
  mkdirSync(join(state, "shots", id), { recursive: true });
  writeFileSync(join(state, "shots", id, "design.png"), "PNG");
  const shot = await ask(url(`/shots/${id}/design.png?at=1`));
  assert.equal(shot.body, "PNG");
  assert.equal(shot.headers.get("content-type"), "image/png");
  for (const path of [`/shots/${id}/nope.png`, `/shots/${id}/..%2F..%2Fhome`, "/nope", `/api/projects/${id}/nope`]) assert.equal((await ask(url(path))).status, 404, path);
  const unknown = await ask(url("/api/projects/nope-aaaaaa/canvas"));
  assert.equal(unknown.status, 404);
  assert.match(unknown.body.error, /easel ls/);
});

test("the canvas: its layout as written, and what the server knows", async () => {
  const { body } = await ask(api("/canvas"));
  assert.equal(body.id, id);
  assert.deepEqual(body.frames, frames);
  assert.deepEqual(body.extra, { kept: [1, 2] });
  assert.deepEqual(body.stale.sort(), Object.keys(frames).sort());
  assert.deepEqual([body.pictures, body.failed, body.waiting, body.comments, body.missing], [{}, {}, false, [], {}]);
});

test("a canvas page hears of a new layout and new sample data, once for each save", async () => {
  const canvas = await page(id);
  await sleep(300);
  writeCanvas({ title: "Renamed" });
  const { canvas: news } = await canvas.next("canvas");
  assert.equal(news.title, "Renamed");
  assert.equal(news.id, id);
  put(join(dir, "data.ts"), SAMPLES);
  put(join(root, "apps/api/openapi.json"), JSON.stringify({ paths: { "/api/v1/plants": { get: { responses: { 200: { content: { "application/json": { schema: { type: "array", items: { type: "string" } } } } } } } } } }));
  await canvas.next("data");
  await sleep(300);
  assert.deepEqual(canvas.heard.filter(({ type }) => type === "canvas" || type === "data"), []);
  writeCanvas();
  await canvas.next("canvas");
  await canvas.close();
});

test("a comment on an element waits a moment, and one on a design goes to the waiting agent at once, with what was gathered", async () => {
  assert.equal((await ask(api("/canvas"))).body.auto, false, "off until it is switched on");
  assert.equal((await auto(true)).status, 200);
  const canvas = await page(id);
  assert.equal((await post(agentation("/sessions/s/annotations"), annotation("a", "Still thinking"))).status, 201);
  const waiting = ask(api("/wait?by=Claude"));
  assert.deepEqual((({ waiting, agent }) => [waiting, agent])(await canvas.next("waiting")), [true, "Claude"]);
  assert.deepEqual((({ waiting, agent }) => [waiting, agent])((await ask(api("/canvas"))).body), [true, "Claude"]);
  assert.equal((await post(api("/say"), { frame: "tall", text: "  Go with this " })).status, 200);
  const { status, body } = await waiting;
  assert.equal(status, 200);
  assert.deepEqual(body[1], { n: 2, state: "taken", status: "open", frame: "tall", text: "Go with this", element: null, component: null, source: null, replies: [], changed: false, pick: false });
  assert.deepEqual(body.map(({ n }) => n), [1, 2]);
  assert.equal((await canvas.next((m) => m.type === "waiting" && !m.waiting)).waiting, false);
  assert.deepEqual((await comments()).map(({ n, state, frame, element }) => ({ n, state, frame, element })), [{ n: 1, state: "taken", frame: "design", element: "button" }, { n: 2, state: "taken", frame: "tall", element: null }]);
  assert.equal((await post(api("/say"), { frame: "nope", text: "x" })).status, 400);
  assert.equal((await post(api("/say"), { frame: "tall", text: " " })).status, 400);
  await canvas.close();
});

test("done, reply and the person's answer reach the canvas, Agentation and the agent", async () => {
  const canvas = await page(id);
  const events = await fetch(agentation("/sessions/s/events"));
  assert.match(events.headers.get("content-type"), /event-stream/);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /: open/);
  assert.equal((await post(api("/comments/2/reply"), { text: "Which?" })).status, 200);
  assert.deepEqual(await canvas.next("note").then(({ about, text }) => ({ about, text })), { about: "Go with this", text: "Which?" });
  // The answer goes to the agent in the thread. Nobody was waiting, so it answers the next call.
  assert.equal((await post(api("/comments/2/answer"), { text: " The left " })).status, 200);
  assert.equal((await post(api("/comments/2/answer"), { text: " " })).status, 400);
  assert.deepEqual((await ask(api("/wait"))).body.map(({ n, replies }) => ({ n, replies })), [{ n: 2, replies: [{ from: "agent", text: "Which?" }, { from: "you", text: "The left" }] }]);
  assert.equal((await post(api("/comments/1/done"), { note: "Moved it" })).status, 200);
  assert.equal((await canvas.next("note")).text, "Moved it");
  const event = (await reader.read()).value;
  assert.match(event, /^event: annotation.updated\ndata: /);
  const { payload } = JSON.parse(event.split("data: ")[1]);
  assert.deepEqual([payload.id, payload.status, payload.resolvedBy], ["a", "resolved", "agent"]);
  assert.equal((await post(api("/comments/2/done"))).status, 200);
  assert.equal((await canvas.next("note")).text, "Done");
  assert.deepEqual((await comments()).map(({ n, status, state, replies }) => ({ n, status, state, replies })), [
    { n: 1, status: "done", state: "done", replies: [{ from: "agent", text: "Moved it" }] },
    { n: 2, status: "done", state: "done", replies: [{ from: "agent", text: "Which?" }, { from: "you", text: "The left" }] },
  ]);
  const unknown = await post(api("/comments/99/done"));
  assert.equal(unknown.status, 404);
  assert.match(unknown.body.error, /No comment 99/);
  await reader.cancel();
  await canvas.close();
});

test("Agentation's own calls: sessions, edits, removals, and origins that come first", async () => {
  const [session] = (await ask(agentation("/sessions"))).body;
  assert.equal(session.status, "active");
  await post(api("/origin/b"), { component: "Card", compiled: null });
  const saved = await post(agentation("/sessions/s/annotations"), annotation("b", "Bluer"));
  assert.deepEqual([saved.body.sessionId, saved.body.status], [session.id, "pending"]);
  assert.equal((await ask(agentation("/annotations/b"), { method: "PATCH", body: { comment: "Greener" } })).body.comment, "Greener");
  assert.deepEqual((await comments()).filter(({ status }) => status === "open").map(({ n, text, component }) => ({ n, text, component })), [{ n: 3, text: "Greener", component: "Card" }]);
  assert.deepEqual((await ask(agentation(`/sessions/${session.id}`))).body.annotations.map((a) => a.id), ["b"]);
  assert.equal((await ask(agentation("/annotations/b"), { method: "DELETE" })).body.success, true);
  await post(agentation("/sessions/s/annotations"), annotation("c", "Next"));
  assert.deepEqual((await comments()).map(({ n }) => n), [1, 2, 4]);
  assert.equal((await ask(agentation("/annotations/nope"), { method: "PATCH", body: { comment: "x" } })).status, 404);
});

test("an agent that left does not take a comment meant for the next one", async () => {
  const gone = request({ port, host: "127.0.0.1", path: `/api/projects/${id}/wait` });
  gone.on("error", () => {});
  gone.end();
  await sleep(200);
  gone.destroy();
  await sleep(200);
  await post(api("/say"), { frame: "design", text: "For the next" });
  assert.deepEqual((await ask(api("/wait"))).body.map(({ text }) => text), ["Next", "For the next"]);
});

test("one design of a section is picked at a time, and the agent hears which", async () => {
  const picked = async () => (await comments()).filter(({ pick }) => pick).map(({ frame }) => frame);
  assert.equal((await post(api("/say"), { frame: "design", pick: true })).status, 200);
  assert.deepEqual(await picked(), ["design"]);
  assert.equal((await post(api("/say"), { frame: "tall", pick: true })).status, 200);
  assert.deepEqual(await picked(), ["tall"], "the one before it is not picked any more");
  assert.deepEqual((await ask(api("/wait"))).body.map(({ frame, pick }) => ({ frame, pick })), [{ frame: "tall", pick: true }]);
  // Taking it back is deleting it.
  const [{ n }] = (await comments()).filter(({ pick }) => pick);
  assert.equal((await post(api(`/comments/${n}/remove`))).status, 200);
  assert.deepEqual(await picked(), []);
});

test("comments wait until the person sends them, and no agent sees them before", async () => {
  await auto(false);
  const canvas = await page(id);
  const before = (await comments()).length;
  const mine = async () => (await comments()).slice(before);
  assert.equal((await ask(api("/canvas"))).body.auto, false, "it is off");
  const waiting = ask(api("/wait?by=Claude"));
  await post(api("/say"), { frame: "design", text: "One" });
  await post(api("/say"), { frame: "tall", text: "Two" });
  await post(agentation("/sessions/s/annotations"), annotation("held", "On the button"));
  await sleep(1500);
  const [one, two, three] = (await mine()).map(({ n }) => n);
  assert.deepEqual((await mine()).map(({ state }) => state), ["draft", "draft", "draft"]);
  assert.equal((await ask(api("/comments"))).body.length, before, "an agent that asks sees none of them");
  // One of them, and then the rest.
  assert.equal((await post(api("/send"), { only: [two] })).status, 200);
  assert.deepEqual((await waiting).body.map(({ n, text }) => [n, text]), [[two, "Two"]]);
  await post(api("/send"), {});
  assert.deepEqual((await ask(api("/wait"))).body.map(({ n }) => n), [one, three]);
  // New words and answers wait as well, and an agent that is done with it meanwhile does not take them away.
  await post(api(`/comments/${one}/edit`), { text: "One, but smaller" });
  await post(api(`/comments/${two}/answer`), { text: "The left one" });
  await post(api(`/comments/${one}/done`), { note: "Did the old one" });
  assert.deepEqual((await mine()).map(({ state }) => state), ["draft", "draft", "taken"]);
  await post(api("/send"), {});
  assert.deepEqual((await ask(api("/wait"))).body.map(({ n, text, changed }) => [n, text, changed]), [[one, "One, but smaller", true], [two, "Two", false]]);
  for (const n of [one, two, three]) await post(api(`/comments/${n}/remove`));
  // Switched on, it is told to the page and kept, and what is written goes out at once.
  assert.equal((await auto(true)).status, 200);
  assert.equal((await canvas.next("auto")).auto, true);
  assert.deepEqual(JSON.parse(readFileSync(join(state, "settings.json"), "utf8")), { send_at_once: true });
  await canvas.close();
});

test("a canvas knows when each design was last saved, but not a component's card", async () => {
  const { saved } = (await ask(api("/canvas"))).body;
  assert.ok(Math.abs(saved.design - statSync(join(dirname(canvasFile), "design.tsx")).mtimeMs) < 2);
  assert.ok(!Object.keys(saved).some((name) => frames[name].component));
});

test("the person changes and deletes comments; an agent that had one gets it again", async () => {
  await post(api("/say"), { frame: "tall", text: "Bigger" });
  const [said] = (await ask(api("/wait"))).body;
  const edit = (n, text) => post(api(`/comments/${n}/edit`), { text });
  assert.equal((await edit(said.n, " Bigger ")).status, 200);
  assert.equal((await comments()).find(({ n }) => n === said.n).state, "taken", "the same words are no change");
  assert.equal((await edit(said.n, "Smaller")).status, 200);
  const [again] = (await ask(api("/wait"))).body;
  assert.deepEqual([again.n, again.text, again.changed], [said.n, "Smaller", true]);
  await post(api(`/comments/${said.n}/done`));
  await edit(said.n, "Much smaller");
  assert.deepEqual((await ask(api("/wait"))).body.map(({ n, text, changed }) => ({ n, text, changed })), [{ n: said.n, text: "Much smaller", changed: true }]);
  assert.equal((await edit(said.n, "  ")).status, 400);
  assert.equal((await edit(99, "x")).status, 404);

  // One on an element, that no agent had yet: it is just changed, and Agentation has the new words.
  await post(agentation("/sessions/s/annotations"), annotation("e", "Bluer"));
  const draft = (await comments()).at(-1);
  await edit(draft.n, "Greener");
  assert.deepEqual([(await comments()).at(-1).state, (await comments()).at(-1).changed], ["sent", false]);
  assert.equal((await ask(agentation("/sessions/s"))).body.annotations.find(({ id }) => id === "e").comment, "Greener");
  // Neither changing nor deleting wakes an agent that has nothing to do.
  await sleep(1400);
  assert.deepEqual((await ask(api("/wait"))).body.map(({ text }) => text), ["Greener"]);
  await post(api(`/comments/${draft.n}/done`));
  const waiting = ask(api("/wait"));
  await sleep(200);
  for (const { n } of [draft, said]) assert.equal((await post(api(`/comments/${n}/remove`))).status, 200);
  assert.deepEqual((await comments()).filter(({ n }) => n === draft.n || n === said.n), []);
  await post(api("/say"), { frame: "tall", text: "For the one that waits" });
  assert.deepEqual((await waiting).body.map(({ text }) => text), ["For the one that waits"]);
  await post(api(`/comments/${(await comments()).at(-1).n}/remove`));
});

test("comments and pictures outlive the server", async () => {
  await post(api("/say"), { frame: "design", text: "Before the restart" });
  await stop();
  await start();
  assert.deepEqual((await ask(api("/wait"))).body.map(({ text }) => text), ["Before the restart"]);
});

test("compiled files: right code, 304 the second time, and nothing outside the worktree", async () => {
  const html = await ask(url(`/frame/${id}/design?theme=light`));
  assert.equal(html.status, 200);
  assert.match(html.body, /<html lang="en" class="light" style="overflow:hidden">/);
  assert.match(html.body, new RegExp(`/w/${key}/entry/${id}/design.js`));
  const path = `/w/${key}/f${root}/apps/web/src/Card.tsx`;
  const code = await ask(url(path));
  assert.equal(code.status, 200, JSON.stringify(code.body));
  assert.match(code.body, /label\.ts/);
  assert.equal(Buffer.byteLength(code.body), Number(code.headers.get("content-length") ?? Buffer.byteLength(code.body)));
  // fetch would answer from what it keeps, so ask as a browser does the second time.
  // The first request built the packages, and code from meanwhile has no tag.
  const { headers } = await ask(url(path));
  assert.equal(await raw(path, { "if-none-match": headers.get("etag") }), 304);
  // Browsers send these as they are.
  put(join(root, "apps/web/src/[locale]/(a)/B.ts"), "export const b = 1;\n");
  assert.equal(await raw(`/w/${key}/f${root}/apps/web/src/[locale]/(a)/B.ts`, {}), 200);
  assert.equal((await ask(url(`/w/${key}/f/etc/hosts`))).status, 403);
  assert.equal((await ask(url("/w/00000000/f/x"))).status, 404);
  assert.equal((await ask(url(`/frame/${id}/nope`))).status, 404);
  assert.equal((await ask(api("/why/tall"))).status, 200);
});

test("code made before the packages were built anew is not used again: its React would be a second one", async () => {
  for (const name of ["first", "second"]) {
    put(join(root, `apps/web/node_modules/${name}/package.json`), JSON.stringify({ name, version: "1.0.0", type: "module", main: "index.js" }));
    put(join(root, `apps/web/node_modules/${name}/index.js`), `export const ${name} = "${name}";\n`);
  }
  const use = (name) => put(join(root, `apps/web/src/${name}.ts`), `import { ${name} } from "${name}";\nexport const text = ${name};\n`);
  use("first");
  await ask(url(`/frame/${id}/design?theme=light`));
  const file = (name) => `/w/${key}/f${root}/apps/web/src/${name}.ts`;
  const build = (code) => /\/lib\/(\w+\/\w+)\//.exec(code.body)?.[1];
  const before = await ask(url(file("first")));
  // The first build has all that was imported by then.
  use("second");
  const other = await ask(url(file("second")));
  assert.ok(build(before) && build(other), JSON.stringify([before.body, other.body]));
  assert.notEqual(build(other), build(before), "the second package was not in the first build");
  assert.equal(await raw(file("first"), { "if-none-match": before.headers.get("etag") }), 200);
  const again = await ask(url(file("first")));
  assert.equal(build(again), build(other));
});

/** What every design's page needs of the app, as small as it can be. */
function app() {
  const wrap = (name) => `export const ${name} = ({ children }) => children;\n`;
  const packages = { "@openuidev/react-ui": ["ThemeProvider", wrap("ThemeProvider")], "@tanstack/react-query": [".", wrap("QueryClientProvider")], motion: ["react", `${wrap("LazyMotion")}export const domMax = {}; export const MotionGlobalConfig = {};\n`], "next-intl": [".", wrap("NextIntlClientProvider")] };
  for (const [name, [part, code]] of Object.entries(packages)) {
    put(join(root, `apps/web/node_modules/${name}/package.json`), JSON.stringify({ name, version: "1.0.0", type: "module", exports: { [part === "." ? "." : `./${part}`]: "./index.js" } }));
    put(join(root, `apps/web/node_modules/${name}/index.js`), code);
  }
  const files = { "app/fonts.ts": 'export const defaultFont = { className: "" }; export const getAllFontVariables = () => "";', "config/openui/theme.ts": "export const gaiaOpenUITheme = {};", "layouts/HeroUIProvider.tsx": wrap("HeroUIProvider"), "lib/queryClient.ts": "export const getQueryClient = () => ({});", "app/styles/base.css": "p { color: red; }", "app/styles/app.css": "b { color: red; }" };
  for (const [name, code] of Object.entries(files)) put(join(root, "apps/web/src", name), code);
}

test("a picture's page is one file and what it shares, made anew after a save, and one broken design leaves the others alone", async () => {
  const page = async (name) => /<script type="module" src="([^"]+)"/.exec((await ask(url(`/frame/${id}/${name}?theme=dark&still`))).body)[1];
  /** Everything the page loads, as text. */
  const all = async (start, seen = new Set()) => {
    if (seen.has(start)) return "";
    seen.add(start);
    const { status, body, headers } = await ask(url(start));
    assert.equal(status, 200, `${start} ${JSON.stringify(body)}`);
    assert.match(headers.get("cache-control"), /immutable/);
    let text = String(body);
    for (const [, next] of text.matchAll(/(?:from|import)\s*"\.\/([^"]+)"/g)) text += await all(new URL(next, `http://x${start}`).pathname, seen);
    return text;
  };
  app();
  put(join(root, "apps/web/src/words.ts"), 'export const words = "before-the-save";\n');
  put(join(dir, "design.tsx"), 'import { words } from "../../apps/web/src/words";\nexport default function Design() { return <p>{words}</p>; }\n');
  const first = await page("design");
  assert.match(first, new RegExp(`^/w/${key}-still/still/${id}/design-`));
  assert.match(await all(first), /before-the-save/);
  assert.equal(await page("design"), first, "nothing was saved, so nothing is built");
  put(join(root, "apps/web/src/words.ts"), 'export const words = "after-the-save";\n');
  const text = await all(await page("design"));
  assert.match(text, /after-the-save/);
  assert.doesNotMatch(text, /before-the-save/);
  // What does not load says why only when it is loaded by itself.
  for (const broken of ["export default function (", 'import { nothing } from "../../apps/web/src/words";\nexport default () => nothing;']) {
    put(join(dir, "tall.tsx"), broken);
    assert.match(await page("tall"), /\/entry\//);
    assert.match(await page("design"), /\/still\//);
  }
  put(join(dir, "tall.tsx"), TALL);
  assert.match(await page("tall"), /\/still\//);
  put(join(dir, "design.tsx"), DESIGN);
  assert.equal(await raw(`/w/${key}-still/still/${id}/..%2findex.json`), 404);
});

test("many requests on one connection, some passed on and some not, stay in order", async () => {
  const answers = await Promise.all(Array.from({ length: 60 }, (_, i) => ask(url(i % 3 === 0 ? `/w/${key}/f${root}/apps/web/src/label.ts` : i % 3 === 1 ? "/api/health" : `/shots/${id}/design.png`))));
  for (const [i, { status, body }] of answers.entries()) {
    assert.equal(status, 200);
    if (i % 3 === 0) assert.match(body, /label = "one"/);
    else assert.deepEqual(body, i % 3 === 1 ? { ok: true } : "PNG");
  }
});

test("sample data, and calls it has no answer for", async () => {
  const data = (path) => ask(url(`/data/${id}/@design/api/v1${path}`));
  assert.deepEqual((await data("/todos")).body, [{ id: 1 }]);
  assert.deepEqual((await data("/todos/a%20b")).body, { id: "a b" });
  const canvas = await page(id);
  const missed = await data("/users/me?x=1");
  assert.equal(missed.status, 404);
  assert.match(missed.body.error, /No sample data for GET \/users\/me/);
  assert.deepEqual((await canvas.next("missing")).missing, { design: ["GET /users/me"] });
  assert.deepEqual((await ask(api("/canvas"))).body.missing, { design: ["GET /users/me"] });
  await ask(url(`/frame/${id}/design?theme=dark`));
  assert.deepEqual((await ask(api("/canvas"))).body.missing, {});
  await canvas.close();
});

/** Stands in for the app's hidden page. Loads what a job is made of, as a real page would, and answers when told. */
async function renderer({ hold = false, fails = {} } = {}) {
  const heard = await page("renderer");
  const jobs = [];
  const answer = async (job, height = 150) => {
    const names = job.items ? job.items.map((item) => item.frame) : [job.frame];
    for (const item of job.items ?? []) {
      const { body } = await ask(url(item.url));
      for (const [, next] of String(body).matchAll(/from\s*"(\/w\/[^"]+\/f[^"]+\.tsx?[^"]*)"/g)) await ask(url(next));
    }
    if (!job.items && job.frame !== "cover") await ask(url(job.url));
    return post(url(`/api/jobs/${job.job}`), { results: Object.fromEntries(names.map((name) => [name, fails[name] ? { error: fails[name] } : { height }])) });
  };
  const take = (job) => { jobs.push(job); if (!hold || job.frame === "cover") void answer(job).catch(() => {}); };
  // Work that waited comes together with the connection, before this can listen.
  for (const job of heard.heard) take(job);
  heard.socket.on("message", (data) => take(JSON.parse(data)));
  return { jobs, answer, close: heard.close };
}

test("an image or video has a page of its own, and streams in parts, without the compiler", async () => {
  const film = Buffer.alloc(3_000_000, 1).map((_, i) => i % 251);
  mkdirSync(join(dir, "media"), { recursive: true });
  writeFileSync(join(dir, "media/film.mp4"), film);
  writeCanvas({ frames: { ...frames, film: { width: 480, height: 270, theme: "dark", media: "media/film.mp4" }, far: { width: 480, height: null, theme: "light", media: "/source/acme/x.webm" } } });
  await stop();
  await start();
  const html = await ask(url(`/frame/${id}/film?theme=dark&still`));
  assert.match(html.body, /"kind":"video"/);
  assert.match(html.body, /"still":true/);
  // Until it plays, a video goes on showing the picture the canvas has of it.
  mkdirSync(join(state, "shots", id), { recursive: true });
  writeFileSync(join(state, "shots", id, "film.l.jpg"), "x");
  assert.match((await ask(url(`/frame/${id}/film?theme=dark`))).body, /"poster":"\/shots\/p-aaaaaa\/film\.l\.jpg\?at=\d+"/);
  assert.match((await ask(url(`/frame/${id}/far?theme=light`))).body, /"src":"\/source\/acme\/x.webm"/);
  const get = async (range, method = "GET") => { const r = await fetch(url(`/media/${id}/film.mp4`), { method, headers: range ? { range } : {} }); return [r.status, r.headers.get("content-range"), Buffer.from(await r.arrayBuffer()), r.headers]; };
  const [status, , whole, headers] = await get();
  assert.deepEqual([status, headers.get("content-type"), headers.get("accept-ranges")], [200, "video/mp4", "bytes"]);
  assert.ok(whole.equals(film));
  for (const [range, from, to] of [["bytes=0-1", 0, 2], ["bytes=1000000-1999999", 1e6, 2e6], ["bytes=2999990-", 2999990, 3e6], ["bytes=-5", 2999995, 3e6], ["bytes=0-", 0, 3e6], ["bytes=2999999-9999999", 2999999, 3e6]]) {
    const [status, said, part] = await get(range);
    assert.deepEqual([status, said], [206, `bytes ${from}-${to - 1}/3000000`], range);
    assert.ok(part.equals(film.subarray(from, to)), range);
  }
  assert.deepEqual((await get("bytes=3000000-")).slice(0, 2), [416, "bytes */3000000"]);
  const [, , none, head] = await get("", "HEAD");
  assert.deepEqual([none.length, head.get("content-length")], [0, "3000000"]);
  assert.equal((await ask(url(`/media/${id}/film.mp4`), { method: "POST", body: {} })).status, 405);
  assert.equal((await ask(url(`/media/${id}/..%2Fcanvas.json`))).status, 404);
  const app = await renderer();
  const canvas = await page(id);
  assert.equal((await post(api("/shot"), { frames: ["film"] })).body[0].error, null);
  assert.deepEqual([app.jobs[0].items, app.jobs[0].url.split("?")[0]], [null, `/frame/${id}/film`]);
  assert.ok(!(await ask(api("/canvas"))).body.stale.includes("film"));
  await sleep(300);
  put(join(dir, "media/film.mp4"), "another");
  await canvas.next((m) => m.type === "stale" && m.frames.includes("film"));
  assert.ok((await ask(api("/canvas"))).body.stale.includes("film"));
  assert.doesNotMatch(readFileSync(join(tmp, "server.log"), "utf8").split("Easel is on").at(-1), /Compiler up/);
  await app.close();
  await canvas.close();
  writeCanvas();
});

const SECRET = 'k3y-"quoted"\\\\-of-the-library';
/** A stand-in for a private service, that remembers what it was asked. */
async function service(run) {
  const asks = [];
  const film = Buffer.alloc(3_000_000, "film");
  let elsewhere;
  let sent = 0;
  let left = false;
  const answer = (req, res) => {
    asks.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.headers.authorization !== `Bearer ${SECRET}`) { res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" }); return res.end('{"error":"Who are you?"}'); }
    const path = req.url.replace(/^\/v1/, "");
    if (path.startsWith("/items")) { res.writeHead(200, { "content-type": "application/json", "set-cookie": "session=1", "x-total": "2", "access-control-allow-origin": "*", "clear-site-data": '"*"', etag: '"a"' }); return res.end('[{"id":1},{"id":2}]'); }
    if (path === "/film") {
      const [, from, to] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "") ?? [];
      const part = from === undefined ? film : film.subarray(+from, to ? +to + 1 : undefined);
      res.writeHead(from === undefined ? 200 : 206, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": part.length, ...(from !== undefined && { "content-range": `bytes ${from}-${+from + part.length - 1}/${film.length}` }) });
      return res.end(req.method === "HEAD" ? undefined : part);
    }
    if (path === "/same") return res.writeHead(req.headers["if-none-match"] === '"a"' ? 304 : 200, { etag: '"a"' }).end();
    if (path === "/slow") { res.writeHead(200, { "content-type": "text/plain" }); res.write("one "); return setTimeout(() => res.end("two"), 400); }
    if (path === "/broken") { res.writeHead(200, { "content-type": "text/plain" }); res.write("half"); return setTimeout(() => res.destroy(), 100); }
    if (path === "/endless") { res.writeHead(200, { "content-type": "video/mp4" }); res.on("close", () => { left = true; }); const more = () => { while (!res.destroyed && res.write(film.subarray(0, 65_536))) sent += 65_536; }; res.on("drain", more); return more(); }
    if (path === "/quiet") { res.on("close", () => { left = true; }); return; }
    if (path === "/moved") return res.writeHead(302, { location: "items?moved=1" }).end();
    if (path === "/away") return res.writeHead(302, { location: `http://127.0.0.1:${elsewhere.address().port}/items` }).end();
    if (path === "/round") return res.writeHead(302, { location: "/v1/round" }).end();
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"error":"No such item"}');
  };
  const listen = (handler) => new Promise((done) => { const s = createService(handler).listen(0, "127.0.0.1", () => done(s)); });
  const main = await listen(answer);
  const stolen = [];
  elsewhere = await listen((req, res) => { stolen.push(req.headers); res.end("[]"); });
  try {
    await run({ at: `http://127.0.0.1:${main.address().port}/v1`, asks, stolen, film, sent: () => sent, left: () => left, forget: () => { left = false; } });
  } finally {
    for (const s of [main, elsewhere]) { s.closeAllConnections(); s.close(); }
  }
}
const until = async (what, fits) => { for (let i = 0; i < 100; i++) { if (fits()) return; await sleep(50); } assert.fail(what); };

test("a source is read with its secret, which nobody else ever sees", () => service(async ({ at, asks, stolen, film }) => {
  const said = easel(["source", "add", "library", at, "--secret-stdin"], `${SECRET}\n`);
  assert.match(said, /\/source\/library\//);
  const items = await ask(url("/source/library/items?of=me&q=a%20b"));
  assert.deepEqual([items.status, items.body], [200, [{ id: 1 }, { id: 2 }]]);
  assert.equal(asks.at(-1).url, "/v1/items?of=me&q=a%20b");
  for (const gone of ["set-cookie", "access-control-allow-origin", "clear-site-data"]) assert.equal(items.headers.get(gone), null, gone);
  assert.deepEqual(["x-total", "etag", "content-type", "content-security-policy", "x-content-type-options"].map((h) => items.headers.get(h)), ["2", '"a"', "application/json", "sandbox", "nosniff"]);
  // What the browser knows about the page and the person stays here.
  await ask(url("/source/library/items"), { headers: { cookie: "a=b", authorization: "Bearer mine", referer: url("/"), "x-other": "1", accept: "application/json" } });
  assert.deepEqual(["cookie", "referer", "x-other", "accept", "authorization"].map((h) => asks.at(-1).headers[h]), [undefined, undefined, undefined, "application/json", `Bearer ${SECRET}`]);

  const whole = await fetch(url("/source/library/film"));
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(film));
  const part = await fetch(url("/source/library/film"), { headers: { range: "bytes=1000001-1500000" } });
  assert.deepEqual([part.status, part.headers.get("content-range"), part.headers.get("accept-ranges")], [206, "bytes 1000001-1500000/3000000", "bytes"]);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(film.subarray(1_000_001, 1_500_001)));
  const head = await rawAnswer("/source/library/film", {}, "HEAD");
  assert.deepEqual([head.status, head.headers["content-length"], head.body, asks.at(-1).method], [200, "3000000", "", "HEAD"]);
  assert.equal((await rawAnswer("/source/library/same", { "if-none-match": '"a"' })).status, 304);

  const before = asks.length;
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) assert.equal((await ask(url("/source/library/items"), { method })).status, 405, method);
  for (const path of ["/source/library/%2e%2e/secret", "/source/library/a/..%2f..%2fsecret", "/source/library/../../secret", "/source/library/%5c..%5cx"]) assert.equal(await raw(path), 400, path);
  assert.equal(await raw("/source/librarian/items"), 404);
  assert.equal(await raw("/source/library.evil.com/items"), 404);
  assert.equal(asks.length, before, "none of these reached the service");

  assert.deepEqual((await ask(url("/source/library/moved"))).body, [{ id: 1 }, { id: 2 }]);
  const away = await ask(url("/source/library/away"));
  assert.equal(away.status, 502);
  assert.match(away.body.error, /"library".*redirects to http:\/\/127/);
  assert.match((await ask(url("/source/library/round"))).body.error, /in circles/);
  assert.deepEqual(stolen, [], "nothing went to the other host");

  // The secret is in the keychain and nowhere else.
  assert.doesNotMatch(said, /k3y/);
  assert.deepEqual(JSON.parse(easel(["source", "ls", "--json"])), [{ name: "library", url: at, secret: true }]);
  assert.deepEqual(JSON.parse(readFileSync(join(state, "sources.json"), "utf8")), { library: { url: at } });
  assert.throws(() => execFileSync("grep", ["-rlE", `k3y-|${Buffer.from("k3y-").toString("hex")}`, state, join(tmp, "server.log")]), { status: 1 });
}));

test("a source streams as it comes, and stops when the page is gone", () => service(async ({ at, sent, left, forget }) => {
  easel(["source", "add", "library", at, "--secret-stdin"], SECRET);
  const start = performance.now();
  const slow = (await fetch(url("/source/library/slow"))).body.getReader();
  assert.equal(new TextDecoder().decode((await slow.read()).value), "one ");
  assert.ok(performance.now() - start < 390, "the first part did not wait for the second");
  assert.equal(new TextDecoder().decode((await slow.read()).value), "two");
  assert.equal((await slow.read()).done, true);
  await assert.rejects(fetch(url("/source/library/broken")).then((r) => r.text()), "half an answer must not look whole");

  const leave = new AbortController();
  await fetch(url("/source/library/endless"), { signal: leave.signal });
  await sleep(1000);
  const held = sent();
  await sleep(500);
  assert.equal(sent(), held, "a page that does not read does not fill the server");
  assert.ok(held < 20_000_000, `${held} bytes were taken in`);
  assert.equal(await raw("/api/health"), 200);
  leave.abort();
  await until("the endless one was not ended", left);
  forget();
  const quiet = new AbortController();
  const waiting = fetch(url("/source/library/quiet"), { signal: quiet.signal }).catch(() => {});
  await sleep(300);
  quiet.abort();
  await waiting;
  await until("the quiet one was not ended", left);
}));

test("a source that fails says why, and a changed one never mixes old and new", () => service(async ({ at, asks }) => {
  easel(["source", "add", "library", at, "--secret-stdin"], "wrong-key");
  const wrong = await ask(url("/source/library/items"));
  assert.deepEqual([wrong.status, wrong.body, wrong.headers.get("www-authenticate")], [401, { error: "Who are you?" }, null]);
  easel(["source", "add", "library", at, "--secret-stdin"], "");
  assert.equal((await ask(url("/source/library/items"))).status, 401);
  assert.equal(asks.at(-1).headers.authorization, undefined, "the old secret is gone");
  easel(["source", "add", "library", "http://127.0.0.1:9", "--secret-stdin"], SECRET);
  const off = await ask(url("/source/library/items"));
  assert.equal(off.status, 502);
  assert.match(off.body.error, /^Source "library": /);
  assert.doesNotMatch(JSON.stringify(off.body), /k3y/);
  // One that was written into the file by hand has to be as safe as one that was added.
  put(join(state, "sources.json"), '{"library":{"url":"http://example.com"}}');
  assert.match((await ask(url("/source/library/items"))).body.error, /https/);
  easel(["source", "add", "library", at, "--secret-stdin"], SECRET);
  easel(["source", "rm", "library"]);
  assert.equal((await ask(url("/source/library/items"))).status, 404);
  assert.throws(() => security("find-generic-password", "-s", "easel", "-a", "library", keychain));
  assert.throws(() => easel(["source", "add", "plain", "http://example.com", "--secret-stdin"], SECRET), /https/);
}));

test("shot without the app is a 503, and an unknown frame a 404", async () => {
  assert.equal((await post(api("/shot"), { frames: ["design"] })).status, 503);
  assert.equal((await post(api("/shot"), { frames: ["nope"] })).status, 404);
});

test("the queue draws alike components together, two jobs at a time, and says when it is through", async () => {
  const canvas = await page(id);
  const app = await renderer({ hold: true });
  const wanted = Object.keys(frames);
  await post(api("/view"), { frames: wanted });
  for (let i = 0; i < 400 && app.jobs.length < 2; i++) await sleep(25);
  await sleep(200);
  assert.equal(app.jobs.length, 2);
  const [first, second] = app.jobs;
  assert.deepEqual([first.frame, first.items, first.png, first.width, first.height], ["design", null, false, 480, null]);
  assert.match(first.url, new RegExp(`^/frame/${id}/design\\?theme=dark&still`));
  assert.equal(first.path, join(state, "shots", id, "design.png"));
  assert.equal(second.frame, "tall");
  await app.answer(first);
  const { pictures } = await canvas.next("taken");
  assert.equal(pictures.design.ratio, 150 / 480);
  assert.equal(pictures.design.sharp, false);
  await app.answer(second);
  for (let i = 0; i < 400 && app.jobs.length < 4; i++) await sleep(25);
  // Both were asked for at once, and the smaller can be ready first.
  const [third, fourth] = app.jobs.filter(({ frame }) => frame !== "cover").slice(2, 4).sort((a, b) => b.items.length - a.items.length);
  assert.equal(third.items.length, 16);
  assert.match(third.url, new RegExp(`^/frame/${id}/GALLERY\\?theme=dark&still`));
  assert.deepEqual(Object.keys(third.items[0]).sort(), ["fields", "frame", "name", "path", "props", "seed", "url"]);
  assert.ok(Array.isArray(third.needs));
  assert.equal(fourth.items.length, 5);
  await Promise.all([app.answer(third), app.answer(fourth)]);
  const { stale } = await canvas.next("through");
  assert.deepEqual(stale, []);
  const { body } = await ask(api("/canvas"));
  assert.deepEqual([body.stale, Object.keys(body.pictures).length, body.failed], [[], wanted.length, {}]);
  // Nothing is old, so asking again draws nothing.
  const count = app.jobs.filter(({ frame }) => frame !== "cover").length;
  await post(api("/view"), { frames: wanted });
  await sleep(300);
  assert.equal(app.jobs.filter(({ frame }) => frame !== "cover").length, count);
  await app.close();
  await canvas.close();
});

test("shot takes PNGs, reports errors and missing data, and a cover follows", async () => {
  const app = await renderer({ fails: { "card-1": "It broke" } });
  await ask(url(`/data/${id}/@card-0/api/v1/none`));
  const { status, body } = await post(api("/shot"), { frames: ["tall", "card-0", "card-1"] });
  assert.equal(status, 200);
  assert.deepEqual(body, [
    { frame: "tall", path: join(state, "shots", id, "tall.png"), error: null, notes: [] },
    { frame: "card-0", path: join(state, "shots", id, "card-0.png"), error: null, notes: ["No sample data for GET /none"] },
    { frame: "card-1", path: join(state, "shots", id, "card-1.png"), error: "It broke", notes: [] },
  ]);
  assert.ok(app.jobs.every(({ png }) => png));
  for (let i = 0; i < 200 && !app.jobs.some(({ frame }) => frame === "cover"); i++) await sleep(25);
  const cover = app.jobs.find(({ frame }) => frame === "cover");
  assert.deepEqual([cover.url, cover.width, cover.height, cover.items], [`/canvas/${id}?cover`, 1280, 800, null]);
  const canvas = (await ask(api("/canvas"))).body;
  assert.equal(canvas.failed["card-1"], "It broke");
  assert.equal(canvas.pictures["card-0"].sharp, true);
  // One that failed is not drawn again until something it is made of was saved.
  assert.ok(!canvas.stale.includes("card-1"));
  await app.close();
});

test("a component that is gone does not take the others with it", async () => {
  const app = await renderer();
  writeCanvas({ frames: { ...frames, lost: component("Lost") } });
  const { body } = await post(api("/shot"), { frames: ["card-2", "lost"] });
  assert.equal(body[0].error, null);
  assert.match(body[1].error, /Lost\.tsx/);
  writeCanvas();
  await app.close();
});

test("a batch that never comes back is drawn one by one, to find the one to blame", async () => {
  await post(api("/shot"), { frames: [] });
  const canvas = await page(id);
  const app = await page("renderer");
  for (const f of ["card-4", "card-5", "card-6"]) frames[f].component.props = { title: "Changed" };
  writeCanvas();
  await canvas.next("canvas");
  await post(api("/view"), { frames: ["card-4", "card-5", "card-6"] });
  const batch = await app.next((m) => m.items?.length === 3);
  await app.close();
  const again = await renderer({ fails: { "card-5": "It never finished drawing, after 15 s" } });
  const { stale } = await canvas.next("through");
  assert.deepEqual(stale.filter((f) => ["card-4", "card-5", "card-6"].includes(f)), []);
  assert.ok(batch && again.jobs.filter(({ items }) => items).every(({ items }) => items.length === 1), JSON.stringify(again.jobs.map(({ items }) => items?.length)));
  assert.deepEqual(Object.keys((await ask(api("/canvas"))).body.failed).filter((f) => f === "card-4" || f === "card-5"), ["card-5"]);
  await again.close();
  await canvas.close();
});

test("a page that goes takes only its own work with it, also when the next one is already there", async () => {
  const old = await renderer({ hold: true });
  const lost = post(api("/shot"), { frames: ["design"] });
  for (let i = 0; i < 400 && old.jobs.length === 0; i++) await sleep(10);
  const next = await renderer({ hold: true });
  const kept = post(api("/shot"), { frames: ["tall"] });
  for (let i = 0; i < 400 && next.jobs.length === 0; i++) await sleep(10);
  const at = performance.now();
  await old.close();
  assert.match((await lost).body[0].error, /never finished/);
  assert.ok(performance.now() - at < 2000);
  await next.answer(next.jobs.find(({ frame }) => frame === "tall"));
  assert.equal((await kept).body[0].error, null);
  await next.close();
});

test("a page that is leaving gets nothing new, and the next page goes on with the rest", async () => {
  const old = await renderer({ hold: true });
  const one = post(api("/shot"), { frames: ["design"] });
  for (let i = 0; i < 400 && old.jobs.length === 0; i++) await sleep(10);
  await post(url(`/api/jobs/${old.jobs[0].job}`), { results: { design: { height: 100 } }, leaving: true });
  assert.equal((await one).body[0].error, null);
  const two = post(api("/shot"), { frames: ["tall"] });
  await sleep(200);
  assert.equal(old.jobs.length, 1);
  await old.close();
  await sleep(200);
  const next = await renderer();
  assert.equal((await two).body[0].error, null);
  await next.close();
});

test("a project whose repo has no adapter fails by itself", async () => {
  const other = join(tmp, "plain");
  put(join(other, ".easel/q/canvas.json"), JSON.stringify({ title: "Q", api: "sample", sections: [], frames: { v1: { width: 480, height: null, theme: "dark" }, c1: component("Card") } }));
  put(join(other, ".easel/q/v1.tsx"), "export default () => null;");
  writeFileSync(join(state, "projects/q-bbbbbb.json"), JSON.stringify({ id: "q-bbbbbb", root: other, slug: "q" }));
  const app = await renderer();
  const canvas = await page("q-bbbbbb");
  const html = await ask(url("/frame/q-bbbbbb/v1"));
  assert.equal(html.status, 400);
  assert.match(html.body.error, /no adapter/);
  const { body } = await post(url("/api/projects/q-bbbbbb/shot"), { frames: ["c1"] });
  assert.match(body[0].error, /no adapter/);
  await post(url("/api/projects/q-bbbbbb/view"), { frames: ["v1", "c1"] });
  await sleep(300);
  assert.equal((await ask(url("/api/health"))).status, 200);
  assert.equal((await post(api("/shot"), { frames: ["design"] })).body[0].error, null);
  await app.close();
  await canvas.close();
});

test("components that hang are given up after 5 s, and the clock waits while another is drawn", async () => {
  const app = await renderer({ hold: true });
  const at = performance.now();
  const design = post(api("/shot"), { frames: ["design"] }).then((r) => [r, performance.now() - at]);
  const card = post(api("/shot"), { frames: ["card-7"] }).then((r) => [r, performance.now() - at]);
  for (let i = 0; i < 400 && app.jobs.length < 2; i++) await sleep(10);
  await sleep(2000);
  await app.answer(app.jobs.find(({ frame }) => frame === "design"));
  const [r, ms] = await card;
  assert.match(r.body[0].error, /never finished drawing, after 5 s/);
  assert.ok(ms > 6500 && ms < 9000, `${ms} ms`);
  assert.equal((await design)[0].body[0].error, null);
  await app.close();
});

test("when the app closes, a waiting shot is told so", async () => {
  const app = await renderer({ hold: true });
  const waiting = post(api("/shot"), { frames: ["card-3"] });
  for (let i = 0; i < 400 && app.jobs.length === 0; i++) await sleep(25);
  await app.close();
  assert.match((await waiting).body[0].error, /never finished/);
  // The page also goes away for a moment when it starts anew, so the next one waits for it, but not forever.
  const at = performance.now();
  assert.equal((await post(api("/shot"), { frames: ["card-3"] })).status, 503);
  assert.ok(performance.now() - at > 3000);
  const known = performance.now();
  assert.equal((await post(api("/shot"), { frames: ["card-3"] })).status, 503);
  assert.ok(performance.now() - known < 1000, "and now it is known at once");
});

test("a shot asked for while the picture page starts anew waits for it", async () => {
  await (await renderer()).close();
  const waiting = post(api("/shot"), { frames: ["design", "card-1"] });
  await sleep(1000);
  const next = await renderer();
  const { status, body } = await waiting;
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.map(({ error }) => error), [null, null]);
  await next.close();
});

const edit = (name, text) => put(join(root, "apps/web/src", name), text);

test("a save reaches an open page as an address to load again, and old pictures are named", async () => {
  const app = await renderer();
  await post(api("/shot"), {});
  const canvas = await page(id);
  await ask(url(`/frame/${id}/design?theme=dark`));
  await ask(url(`/w/${key}/f${dir}/design.tsx`));
  await ask(url(`/w/${key}/f${root}/apps/web/src/Card.tsx`));
  await ask(url(`/w/${key}/f${root}/apps/web/src/label.ts`));
  const live = await page(`code-${key}`);
  const gallery = await page(`code-${key}-still`);
  // The system may still tell of saves from before the watch.
  await sleep(700);
  live.heard.length = canvas.heard.length = gallery.heard.length = 0;
  const at = performance.now();
  edit("Card.tsx", 'import { label } from "./label";\nexport function Card({ title }: { title: string }) { return <em>{title}{label}</em>; }\n');
  const update = await live.next("update");
  console.log(`save to page: ${(update.at - at).toFixed(1)} ms`);
  assert.equal(update.urls.length, 1);
  assert.match(update.urls[0], new RegExp(`^/w/${key}/f${root}/apps/web/src/Card.tsx\\?t=\\d+$`));
  assert.match((await ask(url(update.urls[0]))).body, /"em"/);
  await gallery.next("reload");
  const { frames: old } = await canvas.next((m) => m.type === "stale" && m.frames.length > 5);
  assert.ok(old.includes("card-0") && !old.includes("other"), JSON.stringify(old));
  // A file no page can swap in place: the component that uses it takes the change.
  edit("label.ts", 'export const label = "two";\n');
  assert.match((await live.next("update")).urls[0], /Card\.tsx/);
  await canvas.next((m) => m.type === "stale" && m.frames.includes("card-0"));
  const state = (await ask(api("/canvas"))).body;
  assert.ok(state.stale.includes("card-0") && !state.stale.includes("other"));
  assert.ok(Number((await ask(url(`/w/${key}/changed/`))).body) > Date.now() - 5000);
  for (const each of [canvas, live, gallery, app]) await each.close();
});

test("a rest loses nothing: a page made before it is patched after it, and the next one too", async () => {
  const app = await renderer();
  // As its page does, so it is known what the design is made of.
  await ask(url(`/frame/${id}/design?theme=dark`));
  await ask(url(`/w/${key}/f${dir}/design.tsx`));
  await ask(url(`/w/${key}/f${root}/apps/web/src/Card.tsx`));
  await post(api("/shot"), {});
  const canvas = await page(id);
  const old = await page(`code-${key}`);
  const gallery = await page(`code-${key}-still`);
  await sleep(REST_MS + 800);
  assert.match(readFileSync(join(tmp, "server.log"), "utf8").trim().split("\n").at(-1), /Compiler rests/);
  old.heard.length = canvas.heard.length = gallery.heard.length = 0;
  const at = performance.now();
  edit("Card.tsx", "export function Card({ title }: { title: string }) { return <u>{title}</u>; }\n");
  const update = await old.next("update");
  console.log(`save to page while the compiler rests: ${(update.at - at).toFixed(1)} ms`);
  assert.match(update.urls[0], /Card\.tsx\?t=\d+$/);
  assert.match((await ask(url(update.urls[0]))).body, /"u"/);
  await gallery.next("reload");
  assert.ok((await canvas.next("stale")).frames.includes("card-0"));
  assert.ok(Number((await ask(url(`/w/${key}/changed/`))).body) > Date.now() - 5000);
  const fresh = await page(`code-${key}`);
  await sleep(300);
  edit("Card.tsx", "export function Card({ title }: { title: string }) { return <s>{title}</s>; }\n");
  await fresh.next("update");
  await old.next("update");
  assert.deepEqual([...old.heard, ...fresh.heard].filter(({ type }) => type === "reload"), []);
  // What the compiler knew is gone, so nothing is left but to start again.
  await sleep(REST_MS + 800);
  rmSync(join(state, "cache", key, "memory.json"));
  edit("Card.tsx", "export function Card({ title }: { title: string }) { return <p>{title}</p>; }\n");
  await old.next("reload");
  for (const each of [canvas, old, fresh, gallery, app]) await each.close();
});

test("while the compiler rests, only a save of a file a page can be made of wakes it", async () => {
  await stop();
  await start();
  await ask(url(`/frame/${id}/tall?theme=dark`));
  await ask(url(`/w/${key}/f${dir}/tall.tsx`));
  const app = await renderer();
  await post(api("/shot"), { frames: ["tall"] });
  await app.close();
  // No canvas is open, only this page.
  const live = await page(`code-${key}`);
  await sleep(REST_MS + 800);
  live.heard.length = 0;
  edit("Other.tsx", "export function Other({ n }: { n: number }) { return <b>{n}</b>; }\n");
  await sleep(500);
  assert.deepEqual(live.heard, []);
  put(join(dir, "tall.tsx"), "export default function Tall() { return <p>Taller</p>; }\n");
  await live.next("update");
});

test("a compiler that dies is replaced", async () => {
  await ask(url(`/w/${key}/f${root}/apps/web/src/label.ts`));
  const { execFileSync } = await import("node:child_process");
  const pids = execFileSync("ps", ["axo", "pid,ppid,command"], { encoding: "utf8" }).split("\n").filter((line) => line.includes("compile-service.ts"));
  const mine = pids.map((line) => line.trim().split(/\s+/)[0]).filter((pid) => { try { return execFileSync("lsof", ["-p", pid, "-a", "-U"], { encoding: "utf8" }).includes(`easel-${port}.sock`); } catch { return false; } });
  assert.equal(mine.length, 1);
  process.kill(Number(mine[0]), "SIGKILL");
  await sleep(200);
  assert.equal((await ask(url(`/w/${key}/f${root}/apps/web/src/label.ts`))).status, 200);
});

test("data.ts can keep one design loading and have another fail, and shot names answers that were made up or came too late", async () => {
  const data = (path, frame) => ask(url(`/data/${id}/@${frame}/api/v1${path}`));
  // A browser answers all who ask for the same address at once with one answer.
  for (const frame of ["design", "tall"]) assert.match((await ask(url(`/frame/${id}/${frame}?theme=dark&still`))).body, new RegExp(`"api":"/data/${id}/@${frame}/api/v1/"`));
  const never = await data("/state", "design");
  assert.deepEqual([never.status, never.headers.get("x-easel-never"), never.body], [200, "1", ""]);
  assert.equal((await data("/state", "tall")).status, 503);
  assert.deepEqual((await data("/state", "card-1")).body, { frame: "card-1" });
  assert.equal((await data("/broken", "design")).status, 500);
  for (const frame of ["design", "tall", "card-1"]) assert.equal((await data("/state", frame)).headers.get("cache-control"), "no-store");

  const app = await renderer({ hold: true });
  const shot = post(api("/shot"), { frames: ["design", "card-2"] });
  for (let i = 0; i < 400 && app.jobs.length < 2; i++) await sleep(10);
  const job = app.jobs.find(({ frame }) => frame === "design");
  await ask(url(job.url));
  assert.ok(Array.isArray((await data("/plants", "design")).body));
  await data("/plants", "design");
  // A component drawn by itself has nothing but made-up data, which is no news.
  await data("/plants", "card-2");
  await post(url(`/api/jobs/${job.job}`), { results: { design: { height: 100, late: ["GET /source/library/slow"] } } });
  await app.answer(app.jobs.find((each) => each !== job));
  const { body } = await shot;
  assert.deepEqual(body.map(({ frame, error, notes }) => [frame, error, notes]), [["design", null, ["Pictured before this came: GET /source/library/slow", "Made-up answers, for want of data.ts: GET /plants"]], ["card-2", null, []]]);
  // What was so before is not said of a new picture.
  const next = post(api("/shot"), { frames: ["design"] });
  for (let i = 0; i < 400 && app.jobs.length < 3; i++) await sleep(10);
  await app.answer(app.jobs.at(-1));
  assert.deepEqual((await next).body[0].notes, []);
  await app.close();
});

test("an import of something that is not there is named by file, line and package", async () => {
  const why = async (code) => {
    put(join(dir, "tall.tsx"), code);
    await sleep(100);
    return (await ask(api("/why/tall"))).body.error;
  };
  put(join(root, "apps/web/node_modules/@heroui/react/package.json"), JSON.stringify({ name: "@heroui/react", version: "1.0.0", type: "module", main: "index.js" }));
  put(join(root, "apps/web/node_modules/@heroui/react/index.js"), "export const grow = () => 1;\n");
  put(join(root, "apps/web/src/all.ts"), 'export * from "./label";\nexport const own = 1;\n');
  assert.equal(await why('import { label, own } from "@/all";\nexport default () => label + own;\n'), null);
  assert.equal(await why('import { grow } from "@heroui/react";\nexport default () => grow();\n'), null);
  assert.match(await why('// A line above.\nimport leaf from "@heroui/react";\nexport default () => leaf();\n'), /^\.easel\/p\/tall\.tsx:2\nImports a default export from the package @heroui\/react, which has none\. It exports grow/);
  assert.match(await why('import { label, colour } from "@/all";\nexport default () => label + colour;\n'), /^\.easel\/p\/tall\.tsx:1\nImports "colour" from apps\/web\/src\/all\.ts, which does not export it\. It exports .*label/);
  put(join(dir, "tall.tsx"), TALL);
});
