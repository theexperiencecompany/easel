// What a page, an agent and the app's renderer see of the server, over HTTP and WebSocket, in a
// small made-up worktree. Needs build/easel:
//   blood build easel.cli.main -o build/easel && node --test serve/server.test.mjs
// The renderer is a stand-in that takes no pictures. Pages are stand-ins that load no code by themselves.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { get, request } from "node:http";
import { createServer } from "node:net";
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
const test = (name, run) => nodeTest(name, { timeout: 90_000 }, run);
let port;
let server;
/** Closed after each test, so one that fails does not disturb the next. */
const open = new Set();

const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.new`, text); renameSync(`${file}.new`, file); };
const component = (name, seed = 0) => ({ width: 300, height: null, theme: "dark", component: { file: `apps/web/src/${name}.tsx`, export: name, seed, props: {} } });
const frames = { design: { width: 480, height: null, theme: "dark" }, tall: { width: 480, height: 900, theme: "light" }, ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`card-${i}`, component("Card", i)])), other: component("Other") };
const canvasFile = join(dir, "canvas.json");
const writeCanvas = (more = {}) => put(canvasFile, `${JSON.stringify({ title: "P", api: "sample", sections: [{ title: "All", columns: Object.keys(frames).map((f) => [f]) }], frames, extra: { kept: [1, 2] }, ...more }, null, 2)}\n`);

async function start() {
  const log = openSync(join(tmp, "server.log"), "a");
  server = spawn(bin, ["serve"], { cwd: tmp, env: { ...process.env, EASEL_DIR: state, EASEL_PORT: String(port), EASEL_REST_MS: String(REST_MS) }, stdio: ["ignore", log, log] });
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
const raw = (path, headers) => new Promise((done, fail) => { get({ port, host: "127.0.0.1", path, headers, agent: false }, (r) => { r.resume(); done(r.statusCode); }).on("error", fail); });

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
const comments = async () => (await ask(api("/comments"))).body;

afterEach(async () => { for (const socket of open) await new Promise((done) => { socket.once("close", done); socket.close(); }); });
before(async () => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(state, "projects"), { recursive: true });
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
  put(join(dir, "design.tsx"), 'import { Card } from "@/Card";\nexport default function Design() { return <Card title="Hi" />; }\n');
  put(join(dir, "tall.tsx"), "export default function Tall() { return <p>Tall</p>; }\n");
  writeCanvas();
  port = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  await start();
});
after(async () => {
  await stop();
  if (!process.env.EASEL_KEEP) rmSync(tmp, { recursive: true, force: true });
});

test("only Easel's own pages and commands are answered", async () => {
  assert.deepEqual((await ask(url("/api/health"))).body, { ok: true });
  assert.equal(await raw("/api/health", { host: "evil.com" }), 403);
  assert.equal(await raw("/api/health", { origin: "http://evil.com" }), 403);
  assert.equal(await raw("/api/health", { origin: "http://localhost:3000", host: `localhost:${port}` }), 200);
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

test("many small pictures in one answer, and the stress signal", async () => {
  mkdirSync(join(state, "shots", id), { recursive: true });
  writeFileSync(join(state, "shots", id, "design.s.jpg"), "DESIGN");
  writeFileSync(join(state, "shots", id, "tall.s.jpg"), "TALL");
  const r = await fetch(url(`/small/${id}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ names: ["design", "nope", "tall", "../../home"] }) });
  const body = Buffer.from(await r.arrayBuffer());
  assert.deepEqual([0, 4, 8, 12].map((at) => body.readUInt32LE(at)), [6, 0, 4, 0]);
  assert.equal(body.subarray(16).toString(), "DESIGNTALL");
  assert.deepEqual([(await post(api("/stress"))).status, (await post(api("/ready"))).status], [409, 409]);
  const canvas = await page(id);
  assert.equal((await post(api("/ready"))).status, 200);
  assert.equal((await post(api("/stress"))).status, 200);
  await canvas.next("stress");
  await canvas.close();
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
  put(join(dir, "data.ts"), 'export default { "GET /todos": [{ id: 1 }], "GET /todos/:id": ({ params }) => ({ id: params.id }) };\n');
  await canvas.next("data");
  await sleep(300);
  assert.deepEqual(canvas.heard.filter(({ type }) => type === "canvas" || type === "data"), []);
  writeCanvas();
  await canvas.next("canvas");
  await canvas.close();
});

test("a comment on a design goes to the waiting agent at once, and unsent ones stay behind", async () => {
  const canvas = await page(id);
  assert.equal((await post(agentation("/sessions/s/annotations"), annotation("a", "Still thinking"))).status, 201);
  const waiting = ask(api("/wait"));
  assert.equal((await canvas.next("waiting")).waiting, true);
  assert.equal((await ask(api("/canvas"))).body.waiting, true);
  assert.equal((await post(api("/say"), { frame: "tall", text: "  Go with this " })).status, 200);
  const { status, body } = await waiting;
  assert.equal(status, 200);
  assert.deepEqual(body, [{ n: 2, state: "taken", status: "open", frame: "tall", text: "Go with this", element: null, component: null, source: null, replies: [] }]);
  assert.equal((await canvas.next((m) => m.type === "waiting" && !m.waiting)).waiting, false);
  assert.deepEqual((await comments()).map(({ n, state, frame, element }) => ({ n, state, frame, element })), [{ n: 1, state: "draft", frame: "design", element: "button" }, { n: 2, state: "taken", frame: "tall", element: null }]);
  assert.equal((await post(api("/say"), { frame: "nope", text: "x" })).status, 400);
  assert.equal((await post(api("/say"), { frame: "tall", text: " " })).status, 400);
  await canvas.close();
});

test("Send takes every open comment; done and reply reach the canvas and Agentation", async () => {
  const canvas = await page(id);
  const events = await fetch(agentation("/sessions/s/events"));
  assert.match(events.headers.get("content-type"), /event-stream/);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /: open/);
  await post(api("/send"));
  // Nobody was waiting, so it answers the next call.
  assert.deepEqual((await ask(api("/wait"))).body.map(({ n }) => n), [1, 2]);
  assert.equal((await post(api("/comments/2/reply"), { text: "Which?" })).status, 200);
  assert.deepEqual(await canvas.next("note").then(({ about, text }) => ({ about, text })), { about: "Go with this", text: "Which?" });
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
    { n: 2, status: "done", state: "done", replies: [{ from: "agent", text: "Which?" }] },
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
  assert.deepEqual((await ask(api("/wait"))).body.map(({ text }) => text), ["For the next"]);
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
  assert.equal(await raw(path, { "if-none-match": code.headers.get("etag") }), 304);
  // Browsers send these as they are.
  put(join(root, "apps/web/src/[locale]/(a)/B.ts"), "export const b = 1;\n");
  assert.equal(await raw(`/w/${key}/f${root}/apps/web/src/[locale]/(a)/B.ts`, {}), 200);
  assert.equal((await ask(url(`/w/${key}/f/etc/hosts`))).status, 403);
  assert.equal((await ask(url("/w/00000000/f/x"))).status, 404);
  assert.equal((await ask(url(`/frame/${id}/nope`))).status, 404);
  assert.equal((await ask(api("/why/tall"))).status, 200);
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
  const data = (path) => ask(url(`/data/${id}/api/v1${path}`), { headers: { referer: url(`/frame/${id}/design?theme=dark`) } });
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
  heard.socket.on("message", (data) => { const job = JSON.parse(data); jobs.push(job); if (!hold || job.frame === "cover") void answer(job).catch(() => {}); });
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
  await ask(url(`/data/${id}/api/v1/none`), { headers: { referer: url(`/frame/${id}/card-0`) } });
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
  // With nobody there to draw, an agent is told so instead of being kept waiting.
  const first = await two;
  const next = await renderer();
  const again = first.body[0].error === null ? first : await post(api("/shot"), { frames: ["tall"] });
  assert.equal(again.body[0].error, null);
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
  assert.match((await waiting).body[0].error, /app closed|never finished/);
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
  await post(api("/shot"), {});
  const canvas = await page(id);
  await ask(url(`/frame/${id}/design?theme=dark`));
  await ask(url(`/w/${key}/f${dir}/design.tsx`));
  await ask(url(`/w/${key}/f${root}/apps/web/src/Card.tsx`));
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
