import { createReadStream, existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Annotation } from "agentation";
import { Comments } from "./comments.ts";
import { makeCatalog } from "./catalog.ts";
import { Hub, isOwnPage } from "./events.ts";
import { Freshness, type Picture } from "./freshness.ts";
import { HOME, ORIGIN, PORT } from "./paths.ts";
import { COVER, Pictures, RENDERER, type Result } from "./pictures.ts";
import { changedAt, getProject, type Project, pictureFile, readCanvas, sourceFile, UserError, watchProject } from "./projects.ts";
import { sampleAnswer } from "./sample.ts";
import { type Compiled, originalSource } from "./source.ts";
import { Libraries } from "./libraries.ts";
import { frameEntry, framePage, GALLERY, type Workspace, Workspaces } from "./workspace.ts";

// Compiling makes a lot of short-lived text. A small young heap returns it sooner, at no measured cost in speed.
setFlagsFromString("--max-semi-space-size=4");
setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

const WAIT_MS = 50_000;
const QUIET_MS = 3000;
const COVER_DELAY_MS = 1500;
const EXIT_AFTER_IDLE_MS = 10 * 60_000;
const PAGES = path.join(HOME, "canvas/dist");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".jpeg": "image/jpeg", ".mp3": "audio/mpeg", ".mp4": "video/mp4" };

const hub = new Hub();
const workspaces = new Workspaces(hub, filesReached);
const pictures = new Pictures(hub, workspaces, isOld, pictureTaken, (project) => hub.send(project.id, { type: "through", stale: freshnessOf(project).stale(readCanvas(project)) }));
const comments = new Map<string, Comments>();
/** Calls a design made that its sample data does not answer, by project then frame. */
const missing = new Map<string, Map<string, Set<string>>>();
const coverTimers = new Map<string, NodeJS.Timeout>();
const freshness = new Map<string, Freshness>();
const openCanvases = new Set<string>();
const taken = new Map<string, { type: "taken"; pictures: Record<string, Picture | null>; failed: Record<string, string> }>();
let lastRequest = Date.now();
let quiet: NodeJS.Timeout | undefined;

const http = createServer((req, res) => {
  lastRequest = Date.now();
  // Node keeps compile garbage until it needs the room. Hand it back once the page has what it asked for.
  clearTimeout(quiet);
  quiet = setTimeout(collectGarbage, QUIET_MS);
  handle(req, res).catch((error: unknown) => {
    if (!(error instanceof UserError)) console.error(new Date().toISOString(), req.method, req.url, error);
    if (res.headersSent) return res.end();
    json(res, error instanceof UserError ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  if (!isOwnPage(req)) throw new UserError(403, "Easel only answers its own pages and commands on this Mac");

  const [area = "", id = "", ...rest] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  switch (area) {
    case "w": return code(req, res, url, id);
    case "canvas": case "render": return file(res, path.join(PAGES, "index.html"));
    case "sample.svg": return file(res, path.join(HOME, "server/runtime/sample.svg"));
    case "assets": return file(res, path.join(PAGES, "assets", path.basename(url.pathname)), true);
    case "shots": return file(res, path.join(path.dirname(pictureFile(getProject(id), "")), path.basename(rest[0] ?? "")), true);
    case "small": return small(req, res, getProject(id));
    case "frame": return frame(res, getProject(id), rest[0] ?? "", url.searchParams.get("theme") === "light" ? "light" : "dark", url.searchParams.has("still"));
    case "data": return data(req, res, getProject(id), url);
    case "agentation": return agentation(req, res, getProject(id), rest);
    case "api": return api(req, res, method, id, rest);
    default: throw new UserError(404, "Not found");
  }
}

async function api(req: IncomingMessage, res: ServerResponse, method: string, area: string, [id = "", action = "", ...rest]: string[]) {
  if (area === "health") return json(res, 200, { ok: true });
  if (area === "jobs" && method === "POST") {
    const { results, leaving = false } = (await body(req)) as { results: Record<string, Result>; leaving?: boolean };
    if (leaving) pictures.leaving();
    pictures.answered(id, results);
    return json(res, 200, { ok: true });
  }
  if (area === "log" && method === "POST") {
    console.log("page", ((await body(req)) as { text: string }).text);
    return json(res, 200, { ok: true });
  }
  if (area !== "projects") throw new UserError(404, "Not found");
  const project = getProject(id);
  switch (`${method} ${action}`) {
    case "GET canvas": return json(res, 200, canvasState(project));
    case "GET why": return json(res, 200, { error: await open(project).compiler.problem(sourceFile(project, rest[0] ?? "", readCanvas(project).frames[rest[0] ?? ""])) });
    case "GET comments": return json(res, 200, commentsOf(project).list());
    case "GET wait": return wait(res, project);
    case "POST say": {
      const { frame: name, text } = (await body(req)) as { frame: string; text: string };
      if (!readCanvas(project).frames[name] || !text?.trim()) throw new UserError(400, "A comment needs a design and some text");
      commentsOf(project).say(name, text.trim());
      return json(res, 200, { ok: true });
    }
    case "POST view": {
      const { frames, sharp = false } = (await body(req)) as { frames: string[]; sharp?: boolean };
      pictures.want(project, frames, sharp);
      return json(res, 200, { ok: true });
    }
    case "POST catalog": {
      const { folder = ".", variations = 4 } = (await body(req)) as { folder?: string; variations?: number };
      return json(res, 200, await makeCatalog(open(project), folder, variations));
    }
    case "POST ready": return json(res, hub.has(project.id) ? 200 : 409, {});
    // Runs the hard smoothness test in the open canvas. The results go to the log.
    case "POST stress":
      if (!hub.has(project.id)) throw new UserError(409, "The project is not open in the app");
      hub.send(project.id, { type: "stress" });
      return json(res, 200, { ok: true });
    case "POST send":
      commentsOf(project).send();
      return json(res, 200, { ok: true });
    case "POST origin": {
      const { component, compiled } = (await body(req)) as { component: string | null; compiled: Compiled | null };
      commentsOf(project).setOrigin(rest[0] ?? "", { component, source: compiled && (await originalSource(workspaces, compiled)) });
      return json(res, 200, { ok: true });
    }
    case "POST shot": return shot(req, res, project);
    case "POST comments": {
      const n = Number(rest[0]);
      const { note, text } = (await body(req)) as { note?: string; text?: string };
      if (rest[1] === "done") {
        const { annotation, text: about } = commentsOf(project).done(n, note);
        if (annotation) hub.send(`agentation/${project.id}`, { type: "annotation.updated", payload: { ...annotation, status: "resolved", resolvedBy: "agent" } }, "annotation.updated");
        hub.send(project.id, { type: "note", about, text: note ?? "Done" });
      } else if (rest[1] === "reply" && text) {
        const { text: about } = commentsOf(project).reply(n, text);
        hub.send(project.id, { type: "note", about, text });
      } else throw new UserError(404, "Not found");
      return json(res, 200, { ok: true });
    }
    default: throw new UserError(404, "Not found");
  }
}

const open = (project: Project) => workspaces.open(project.root);

function commentsOf(project: Project): Comments {
  let store = comments.get(project.id);
  if (!store) {
    const made = new Comments(project, () => hub.send(project.id, { type: "comments", comments: made.list() }));
    comments.set(project.id, (store = made));
  }
  return store;
}

function canvasState(project: Project) {
  const canvas = readCanvas(project);
  const pictures = Object.keys(canvas.frames).flatMap((name) => {
    const picture = freshnessOf(project).picture(name);
    return picture ? [[name, picture] as const] : [];
  });
  return { id: project.id, ...canvas, pictures: Object.fromEntries(pictures), stale: freshnessOf(project).stale(canvas), failed: freshnessOf(project).failed, waiting: commentsOf(project).waiting, comments: commentsOf(project).list(), missing: missingOf(project) };
}

function freshnessOf(project: Project): Freshness {
  let known = freshness.get(project.id);
  if (!known) freshness.set(project.id, (known = new Freshness(project)));
  return known;
}

const missingOf = (project: Project) => Object.fromEntries([...(missing.get(project.id) ?? [])].map(([name, calls]) => [name, [...calls]]));

async function frame(res: ServerResponse, project: Project, name: string, theme: string, still: boolean) {
  if (name !== GALLERY && !existsSync(sourceFile(project, name, readCanvas(project).frames[name]))) throw new UserError(404, `No design ${name}.tsx in ${project.dir}`);
  missing.get(project.id)?.delete(name);
  res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  res.end(await framePage(open(project), project, name, theme, still));
}

/** Everything a design's page loads: `f` is a file as code, `a` a file as it is, `lib` a package, `public` the app's public folder. */
async function code(req: IncomingMessage, res: ServerResponse, url: URL, key: string) {
  const found = workspaces.byKey(key);
  if (!found) throw new UserError(404, "This page is from before Easel restarted. Reload it");
  const { workspace, compiler } = found;
  const [, kind = "", rest = ""] = url.pathname.slice(compiler.base.length - 1).match(/^\/(\w+)(\/.*)$/) ?? [];
  const name = decodeURIComponent(rest);
  switch (kind) {
    case "f": {
      const tag = await compiler.tag(allowed(workspace, name));
      if (req.headers["if-none-match"] === tag) return res.writeHead(304, { etag: tag }).end();
      return script(res, await compiler.script(name), { etag: tag, "cache-control": "no-cache" });
    }
    case "lib": {
      const library = await Libraries.read(compiler.base, compiler.standIns, name.slice(1));
      if (library === null) throw new UserError(404, `No library ${name}`);
      return script(res, library, { "cache-control": "max-age=31536000, immutable" });
    }
    case "entry": {
      const [, id = "", frame = ""] = name.match(/^\/([^/]+)\/([^/]+)\.js$/) ?? [];
      return script(res, await frameEntry(workspace, getProject(id), frame), { "cache-control": "no-store" });
    }
    case "none": {
      const [from = "", names = ""] = rest.slice(1).split("/");
      const fail = (name: string) => `() => { throw new Error(${JSON.stringify(`${name} from ${decodeURIComponent(from)} only works on the server`)}); }`;
      return script(res, names.split(",").filter(Boolean).map((name) => (name === "default" ? `export default ${fail(name)};` : `export const ${name} = ${fail(name)};`)).join("\n"), { "cache-control": "no-cache" });
    }
    case "changed": return res.end(String(compiler.changedAt));
    case "a": return file(res, allowed(workspace, name));
    case "public": return file(res, path.join(workspace.app, "public", path.normalize(name)));
    default: throw new UserError(404, "Not found");
  }
}

/** Pages may load the worktree and Easel's own runtime, and nothing else on this Mac. */
function allowed({ root }: Workspace, name: string): string {
  const real = realpathSync(name, { encoding: "utf8" });
  if (![root, realpathSync(root), HOME].some((folder) => name.startsWith(`${folder}/`) || real.startsWith(`${folder}/`))) throw new UserError(403, `${name} is outside this worktree`);
  return name;
}

function script(res: ServerResponse, code: string, headers: Record<string, string>) {
  res.writeHead(200, { "content-type": "text/javascript", ...headers });
  res.end(code);
}

/** The smallest size of many pictures in one answer: their lengths as 32 bit numbers, then the files after each other. 0 for one that is not there. */
async function small(req: IncomingMessage, res: ServerResponse, project: Project) {
  const { names } = (await body(req)) as { names: string[] };
  const folder = path.dirname(pictureFile(project, ""));
  const files = await Promise.all(names.map((name) => readFile(path.join(folder, `${path.basename(name)}.s.jpg`)).catch(() => Buffer.alloc(0))));
  res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
  res.end(Buffer.concat([Buffer.from(Uint32Array.from(files, ({ length }) => length).buffer), ...files]));
}

async function data(req: IncomingMessage, res: ServerResponse, project: Project, url: URL) {
  const { adapter } = open(project);
  const { api: source } = readCanvas(project);
  const method = req.method ?? "GET";
  const inner = new URL(url.pathname.slice(`/data/${project.id}`.length) + url.search, ORIGIN);
  if (source !== "sample") return proxy(req, res, new URL(inner.pathname + inner.search, source));

  if (inner.pathname.startsWith(adapter.apiPrefix)) inner.pathname = inner.pathname.slice(adapter.apiPrefix.length);
  const answer = await sampleAnswer(project.dir, method, inner, method === "GET" ? null : await body(req));
  if (answer !== undefined) return json(res, 200, answer);

  const name = new URL(req.headers.referer ?? ORIGIN).pathname.split("/")[3];
  const seed = readCanvas(project).frames[name ?? ""]?.component?.seed ?? 0;
  const made = open(project).answers?.make(method, inner.pathname, seed);
  if (made !== undefined) return json(res, 200, made);

  const call = `${method} ${inner.pathname}`;
  if (name) {
    const frames = missing.get(project.id) ?? new Map<string, Set<string>>();
    missing.set(project.id, frames.set(name, (frames.get(name) ?? new Set()).add(call)));
    hub.send(project.id, { type: "missing", missing: missingOf(project) });
  }
  // 404, because GAIA retries server errors and would slow the design down.
  json(res, 404, { error: `No sample data for ${call}. Add "${call}" to ${path.join(project.dir, "data.ts")}` });
}

async function proxy(req: IncomingMessage, res: ServerResponse, target: URL) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (value && !["host", "origin", "referer", "connection", "content-length"].includes(name)) headers.set(name, String(value));
  const hasBody = !["GET", "HEAD"].includes(req.method ?? "GET");
  const answer = await fetch(target, { method: req.method, headers, body: hasBody ? await raw(req) : undefined, redirect: "manual" }).catch((error: Error) => {
    throw new UserError(502, `The API at ${target.origin} does not answer: ${error.message}`);
  });
  res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
  if (!answer.body) return res.end();
  await pipeline(Readable.fromWeb(answer.body as WebStream), res);
}

async function wait(res: ServerResponse, project: Project) {
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const store = commentsOf(project);
  const pending = store.wait(WAIT_MS, gone.signal);
  hub.send(project.id, { type: "waiting", waiting: store.waiting });
  const sent = await pending;
  // The command calls again straight after a timeout, so only a real stop changes what the person sees.
  setTimeout(() => hub.send(project.id, { type: "waiting", waiting: store.waiting }), 1000);
  if (sent) return json(res, 200, sent);
  res.writeHead(204).end();
}

async function shot(req: IncomingMessage, res: ServerResponse, project: Project) {
  const { frames } = readCanvas(project);
  const asked = ((await body(req)) as { frames?: string[] }).frames ?? [];
  const unknown = asked.find((name) => !frames[name]);
  if (unknown) throw new UserError(404, `No frame ${unknown}. Run: easel layout`);
  const taken = await Promise.all((asked.length > 0 ? asked : Object.keys(frames)).map(async (name) => {
    const error = await pictures.take(project, name);
    return { frame: name, path: pictureFile(project, name), error, notes: [...(missing.get(project.id)?.get(name) ?? [])].map((call) => `No sample data for ${call}`) };
  }));
  json(res, 200, taken);
}

/** A design that failed is not tried again until something it is made of was saved. */
function isOld(project: Project, name: string, png: boolean): boolean {
  const frame = readCanvas(project).frames[name];
  if (!frame) return false;
  const known = freshnessOf(project);
  return known.stale({ frames: { [name]: frame } }).length > 0 || (png && known.picture(name)?.sharp === false);
}

function pictureTaken(project: Project, name: string, result: Result, png: boolean) {
  if (name === COVER) return;
  const frame = readCanvas(project).frames[name];
  if (!frame) return;
  freshnessOf(project).took(name, frame, (frame.component ? open(project).still : open(project).compiler).parts(sourceFile(project, name, frame)), result, png);
  const news = taken.get(project.id) ?? { type: "taken" as const, pictures: {}, failed: {} };
  if ("error" in result) news.failed[name] = result.error;
  else news.pictures[name] = freshnessOf(project).picture(name);
  // Pictures come many at a time, and one message is one redraw.
  if (!taken.has(project.id)) queueMicrotask(() => {
    taken.delete(project.id);
    hub.send(project.id, news);
    coverSoon(project);
  });
  taken.set(project.id, news);
}

/** The home page's picture of a project, once its canvas has stopped changing. */
function coverSoon(project: Project) {
  clearTimeout(coverTimers.get(project.id));
  coverTimers.set(project.id, setTimeout(() => {
    coverTimers.delete(project.id);
    // It needs a page of its own, and would cost the others the one they share. So it waits for its turn at the end.
    if (hub.has(RENDERER) && !pictures.isIdle) return coverSoon(project);
    if (hub.has(RENDERER)) pictures.take(project, COVER).catch((error: unknown) => console.error(project.id, error));
  }, COVER_DELAY_MS));
}

/** Files were saved: tell the open canvases which of their pictures are old now. They ask for the ones in view. */
function filesReached(root: string, files: string[]) {
  const reached = new Set(files);
  for (const id of openCanvases) {
    const project = getProject(id);
    if (project.root !== root) continue;
    const stale = Object.entries(readCanvas(project).frames).filter(([name, frame]) => reached.has(sourceFile(project, name, frame))).map(([name]) => name);
    if (stale.length > 0) hub.send(id, { type: "stale", frames: stale });
  }
}

function watchCanvas(project: Project): () => void {
  openCanvases.add(project.id);
  const stop = watchProject(project, (name) => {
    if (name === "canvas.json" && existsSync(path.join(project.dir, name))) hub.send(project.id, { type: "canvas", canvas: canvasState(project) });
    else if (name === "data.ts") hub.send(project.id, { type: "data" });
  });
  if (changedAt(pictureFile(project, COVER)) < changedAt(path.join(project.dir, "canvas.json"))) coverSoon(project);
  return () => {
    stop();
    if (hub.has(project.id)) return;
    openCanvases.delete(project.id);
    pictures.want(project, [], false);
  };
}

/** The part of Agentation's sync protocol its toolbar uses. Every project is one session. */
async function agentation(req: IncomingMessage, res: ServerResponse, project: Project, [area = "", id = "", action = ""]: string[]) {
  const store = commentsOf(project);
  const session = { id: store.session, url: `${ORIGIN}/canvas/${project.id}`, status: "active", createdAt: new Date(0).toISOString() };
  switch (`${req.method} ${area}${action && `/${action}`}`) {
    case "GET health": return json(res, 200, { status: "ok" });
    case "GET sessions": return id ? json(res, 200, { ...session, annotations: store.annotations }) : json(res, 200, [session]);
    case "POST sessions": return json(res, 201, session);
    case "GET sessions/events": return hub.stream(req, res, `agentation/${project.id}`);
    case "POST sessions/annotations": return json(res, 201, store.put((await body(req)) as Annotation));
    case "PATCH annotations": return json(res, 200, store.edit(id, (await body(req)) as Partial<Annotation>));
    case "DELETE annotations":
      store.remove(id);
      return json(res, 200, { success: true });
    default: throw new UserError(404, "Not found");
  }
}

async function raw(req: IncomingMessage): Promise<Buffer<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function body(req: IncomingMessage): Promise<unknown> {
  const text = (await raw(req)).toString();
  if (!text) return {};
  if (!req.headers["content-type"]?.includes("json")) return text;
  return JSON.parse(text);
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

function file(res: ServerResponse, name: string, forever = false) {
  if (!existsSync(name)) throw new UserError(404, `No file ${path.basename(name)}`);
  res.writeHead(200, { "content-type": TYPES[path.extname(name)] ?? "application/octet-stream", "cache-control": forever ? "max-age=31536000, immutable" : "no-cache" });
  if (name.endsWith(".html")) return res.end(readFileSync(name));
  createReadStream(name).pipe(res);
}

hub.attach(http, (topic) => {
  // Measuring the canvas needs quiet: without this, pictures are drawn in the background all along.
  if (topic === RENDERER && process.env.EASEL_PICTURES === "off") return () => {};
  if (topic === RENDERER) {
    const page = pictures.started();
    return () => pictures.stopped(page);
  }
  if (topic.startsWith("code-")) return () => {};
  try {
    return watchCanvas(getProject(topic));
  } catch (error) {
    console.error(topic, error);
    return () => {};
  }
});
http.listen(PORT, "127.0.0.1", () => console.log(`Easel is on ${ORIGIN}`));
http.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${PORT} is taken. Another Easel is running, or set EASEL_PORT` : error);
  process.exit(1);
});
setInterval(() => {
  if (hub.idle && Date.now() - lastRequest > EXIT_AFTER_IDLE_MS) process.exit(0);
}, 60_000).unref();
