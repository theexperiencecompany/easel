import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Bundles } from "./bundles.ts";
import { makeCatalog } from "./catalog.ts";
import type { Memory } from "./compiler.ts";
import { Libraries } from "./libraries.ts";
import { HOME, ORIGIN, STATE } from "./paths.ts";
import { type ComponentSource, getProject, type Project, pictureFile, readCanvas, sourceFile, UserError } from "./projects.ts";
import { Fails, Never, sampleAnswer } from "./sample.ts";
import { type Compiled, type Named, originalSource, sourceOfNames } from "./source.ts";
import { compilerFor, frameEntry, framePage, GALLERY, galleryItems, missingCode, type Use, type Workspace, Workspaces } from "./workspace.ts";

/**
 * The half of Easel that compiles. `easel serve` starts it on a socket of its own when a page needs code,
 * passes such requests on to it, and ends it when nobody has asked for a minute.
 */

// Compiling makes a lot of short-lived text. A small young heap returns it sooner, at no measured cost in speed.
setFlagsFromString("--max-semi-space-size=4");
setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

const FOREVER = "max-age=31536000, immutable";
const QUIET_MS = 3000;
/** Names this run. Pages know which one made them. */
const RUN = Number(process.env.EASEL_COMPILE_RUN ?? 0);
const SOCKET = process.env.EASEL_COMPILE_SOCKET ?? "";
const TYPES: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".jpeg": "image/jpeg", ".mp3": "audio/mpeg", ".mp4": "video/mp4" };

/** `easel serve`, which passes on what its pages should hear. One JSON value on each line. */
let listener: ServerResponse | null = null;
/** Told before it listened. */
const untold: string[] = [];
function tell(news: object) {
  const line = `${JSON.stringify(news)}\n`;
  if (listener) listener.write(line);
  else untold.push(line);
}

const workspaces = new Workspaces((topic, data) => tell({ topic, data }), (root, files) => tell({ root, saved: files }));
/** Open worktrees, and whether each has taken in what was saved while nobody watched. */
const opened = new Map<string, Promise<void>>();
let quiet: NodeJS.Timeout | undefined;

const memoryFile = ({ key }: Workspace) => path.join(STATE, "cache", key, "memory.json");

/** The worktree, going on where the run before this one stopped. */
async function open(root: string): Promise<Workspace> {
  const workspace = workspaces.open(root);
  let ready = opened.get(root);
  if (!ready) {
    const file = memoryFile(workspace);
    const saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { run: number; memory: Memory }) : null;
    const resumed = saved && workspace.compiler.restore(saved.memory) ? saved : null;
    // From now on this process watches the worktree's files itself.
    tell({ root, watching: true, resumed: resumed?.run ?? 0 });
    ready = resumed ? workspace.compiler.catchUp(resumed.memory.at).catch((error: unknown) => console.error("Saved meanwhile:", error)) : Promise.resolve();
    opened.set(root, ready);
  }
  await ready;
  return workspace;
}

/** Keeps what is known for the next run, and ends. */
async function rest() {
  for (const root of opened.keys()) {
    const workspace = workspaces.open(root);
    const file = memoryFile(workspace);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ run: RUN, memory: await workspace.compiler.remember() }));
    renameSync(`${file}.tmp`, file);
  }
}

const http = createServer((req, res) => {
  // Node keeps compile garbage until it needs the room. Hand it back once the page has what it asked for.
  clearTimeout(quiet);
  quiet = setTimeout(collectGarbage, QUIET_MS);
  handle(req, res).catch((error: unknown) => {
    if (!(error instanceof UserError)) console.error(new Date().toISOString(), req.method, req.url, error);
    if (res.headersSent) return res.destroy();
    json(res, error instanceof UserError ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const [area = "", id = "", ...rest] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  switch (area) {
    case "w": {
      const root = req.headers["x-easel-root"];
      if (typeof root === "string") await open(root);
      return code(req, res, url, id);
    }
    case "frame": return frame(res, getProject(id), rest[0] ?? "", url.searchParams.get("theme") === "light" ? "light" : "dark", url.searchParams.has("still") ? "still" : url.searchParams.has("quick") ? "quick" : "live", url.searchParams.has("alone"));
    case "data": return data(req, res, getProject(id), url);
    case "api": return api(req, res, getProject(rest[0] ?? ""), rest.slice(1));
    case "internal": return internal(req, res, id);
    default: throw new UserError(404, "Not found");
  }
}

async function api(req: IncomingMessage, res: ServerResponse, project: Project, [action = "", name = ""]: string[]) {
  if (action === "why") {
    const workspace = await open(project.root);
    const { adapter, compiler } = workspace;
    // The page components are drawn together on is no design of its own. It is made of what surrounds them.
    if (name === GALLERY) return json(res, 200, { error: (await workspace.still.problem(adapter.providers)) ?? (await workspace.still.problem(adapter.knowledge)) });
    return json(res, 200, { error: await compiler.problem(sourceFile(project, name, readCanvas(project).frames[name])) });
  }
  if (action !== "catalog") throw new UserError(404, "Not found");
  const { folder = ".", variations = 4 } = (await body(req)) as { folder?: string; variations?: number };
  return json(res, 200, await makeCatalog(await open(project.root), folder, variations));
}

/** What only `easel serve` asks. */
async function internal(req: IncomingMessage, res: ServerResponse, action: string) {
  if (action === "news") {
    listener = res;
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.flushHeaders();
    for (const line of untold.splice(0)) res.write(line);
    // Nobody is left to work for.
    req.socket.on("close", () => void rest().catch((error: unknown) => console.error("At rest:", error)).finally(() => process.exit(0)));
    return;
  }
  const asked = (await body(req)) as { project: string; root?: string; frames?: string[]; wanted?: { frame: string; component: ComponentSource }[]; compiled?: Compiled | Named };
  if (action === "origin") {
    if (!asked.compiled) return json(res, 200, { source: null });
    if (!("names" in asked.compiled)) return json(res, 200, { source: await originalSource(workspaces, asked.compiled) });
    const { frame, names } = asked.compiled;
    const project = getProject(asked.compiled.project);
    const workspace = await open(project.root);
    return json(res, 200, sourceOfNames(project, workspace.bundles.parts(project, frame) ?? [], names));
  }
  if (action === "wake") {
    await open(asked.root ?? "");
    return json(res, 200, { ok: true });
  }
  const project = getProject(asked.project);
  const workspace = await open(project.root);
  if (action === "items") {
    const wanted = asked.wanted ?? [];
    const drawn = await galleryItems(workspace, wanted);
    return json(res, 200, {
      needs: await workspace.still.needs(wanted.map(({ component }) => path.join(project.root, component.file))),
      items: drawn.flatMap((item) => ("error" in item ? [] : [{ ...item, path: pictureFile(project, item.frame) }])),
      broken: Object.fromEntries(drawn.flatMap((item) => ("error" in item ? [[item.frame, item.error ?? ""]] : []))),
    });
  }
  if (action === "ready") {
    const { frames } = readCanvas(project);
    const cards = (asked.frames ?? []).flatMap((frame) => { const component = frames[frame]?.component; return component ? [{ frame, component }] : []; });
    await galleryItems(workspace, cards);
    await workspace.compiler.needs(cards.map(({ component }) => path.join(project.root, component.file)));
    return json(res, 200, { ok: true });
  }
  if (action === "parts") {
    const { frames } = readCanvas(project);
    return json(res, 200, { parts: Object.fromEntries((asked.frames ?? []).map((name) => [name, workspace.bundles.parts(project, name) ?? compilerFor(workspace, frames[name]?.component ? GALLERY : name).parts(sourceFile(project, name, frames[name]))])) });
  }
  throw new UserError(404, "Not found");
}

async function frame(res: ServerResponse, project: Project, name: string, theme: string, use: Use, alone: boolean) {
  if (name !== GALLERY && !existsSync(sourceFile(project, name, readCanvas(project).frames[name]))) throw new UserError(404, `No design ${name}.tsx in ${project.dir}`);
  send(res, 200, { "content-type": "text/html", "cache-control": "no-store" }, await framePage(await open(project.root), project, name, theme, use, alone));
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
      const text = await compiler.script(name);
      // Compiling can build the packages anew, or meet a save. Then it is not sure which of the two this is.
      const sure = (await compiler.tag(name)) === tag;
      return script(res, text, { ...(sure && { etag: tag }), "cache-control": "no-cache" });
    }
    case "lib": {
      const library = await Libraries.read(compiler.base, compiler.standIns, name.slice(1));
      if (library === null) throw new UserError(404, `No library ${name}`);
      return script(res, library, { "cache-control": FOREVER });
    }
    case "entry": {
      const [, id = "", frame = ""] = name.match(/^\/([^/]+)\/([^/]+)\.js$/) ?? [];
      return script(res, await frameEntry(workspace, compiler, getProject(id), frame), { "cache-control": "no-store" });
    }
    case "none": return script(res, missingCode(rest), { "cache-control": "no-cache" });
    case "still": {
      const [, id = "", built = ""] = name.match(/^\/([^/]+)\/([^/]+\.js)$/) ?? [];
      const known = path.join(Bundles.folder(getProject(id)), built);
      if (!existsSync(known)) throw new UserError(404, `No file ${built}`);
      return script(res, readFileSync(known, "utf8"), { "cache-control": FOREVER });
    }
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

async function data(req: IncomingMessage, res: ServerResponse, project: Project, url: URL) {
  const { adapter, answers } = await open(project.root);
  const { api: source, frames } = readCanvas(project);
  const method = req.method ?? "GET";
  const [, name = "", rest = ""] = url.pathname.slice(`/data/${project.id}`.length).match(/^\/@([^/]+)(\/.*)$/) ?? [];
  if (!rest) throw new UserError(404, "Not found");
  const inner = new URL(rest + url.search, ORIGIN);
  if (source !== "sample") return proxy(req, res, new URL(inner.pathname + inner.search, source));

  if (inner.pathname.startsWith(adapter.apiPrefix)) inner.pathname = inner.pathname.slice(adapter.apiPrefix.length);
  const call = `${method} ${inner.pathname}`;
  const answer = await sampleAnswer(project.dir, method, inner, method === "GET" ? null : await body(req), name);
  // The page keeps the call waiting by itself, so that no connection is held.
  if (answer instanceof Never) return send(res, 200, { "x-easel-never": "1", "cache-control": "no-store" }, "");
  if (answer instanceof Fails) return json(res, answer.status, { error: `data.ts has ${call} fail` });
  if (answer !== undefined) return json(res, 200, answer);

  const made = answers?.make(method, inner.pathname, frames[name]?.component?.seed ?? 0);
  if (made !== undefined) {
    // Everything about a component drawn by itself is made up, and it is known.
    if (frames[name] && !frames[name].component) tell({ made: call, project: project.id, frame: name });
    return json(res, 200, made);
  }

  if (frames[name]) tell({ missing: call, project: project.id, frame: name });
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

function send(res: ServerResponse, status: number, headers: Record<string, string>, text: string) {
  const bytes = Buffer.from(text);
  res.writeHead(status, { ...headers, "content-length": bytes.length }).end(bytes);
}

const script = (res: ServerResponse, code: string, headers: Record<string, string>) => send(res, 200, { "content-type": "text/javascript", ...headers }, code);
/** Never kept: designs load side by side, and the same call can have another answer in each. */
const json = (res: ServerResponse, status: number, value: unknown) => send(res, status, { "content-type": "application/json", "cache-control": "no-store" }, JSON.stringify(value));

function file(res: ServerResponse, name: string) {
  if (!existsSync(name)) throw new UserError(404, `No file ${path.basename(name)}`);
  res.writeHead(200, { "content-type": TYPES[path.extname(name)] ?? "application/octet-stream", "cache-control": "no-cache" });
  createReadStream(name).pipe(res);
}

http.listen(SOCKET);
http.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
