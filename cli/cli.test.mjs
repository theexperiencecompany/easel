// Runs the built `easel` command as an agent would, in a throwaway repository with a worktree.
// The server and the app are small stand-ins, so this proves the command's side of CONTRACT.md only.
// blood build easel.cli.main -o build/easel && node --test cli/cli.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { after, before, test as nodeTest } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const bin = process.env.EASEL_BIN ?? join(here, "../build/easel");
const tmp = join(here, "../.tmp/cli-test");
const state = join(tmp, "state");
const home = join(tmp, "home");
const repo = join(tmp, "repo");
const tree = join(tmp, "tree");
let env;
const test = (name, run) => nodeTest(name, { timeout: 60_000 }, run);

// Remembers what it was asked in asks.json. `send` and `app` are files the tests make to press Send and to open the app.
const SERVER = `
import { createServer } from "node:http";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const dir = process.env.EASEL_DIR;
writeFileSync(dir + "/server.pid", String(process.pid));
appendFileSync(dir + "/starts", "x");
const comments = [
  { n: 1, status: "open", state: "sent", frame: "v1", text: "Bigger\\nplease", element: 'button "Add"', component: "Sidebar > Button", source: "src/Sidebar.tsx:41", replies: [{ from: "agent", text: "How big?" }] },
  { n: 2, status: "done", state: "done", frame: "v1", text: "Old", element: null, component: null, source: null, replies: [] },
  { n: 3, status: "open", state: "sent", frame: null, text: "Nice", element: null, component: null, source: null, replies: [] },
  { n: 4, status: "open", state: "taken", frame: "v1", text: "Half a thought", element: "h1", component: null, source: null, replies: [] },
  { n: 5, status: "done", state: "done", frame: "v1", text: "This one", pick: true, element: null, component: null, source: null, replies: [] },
];
createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const answer = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(status === 204 ? undefined : JSON.stringify(value)); };
  if (req.url === "/api/health") return answer(200, { ok: true });
  appendFileSync(dir + "/asks", req.method + " " + req.url.replace(/.*projects\\//, "") + " " + body + "\\n");
  if (req.url.endsWith("/comments")) return answer(200, comments);
  if (req.url.includes("/wait?by=")) {
    for (let i = 0; i < 10; i++) {
      if (existsSync(dir + "/send")) { rmSync(dir + "/send"); return answer(200, comments.filter((c) => c.state === "sent")); }
      await new Promise((r) => setTimeout(r, 100));
    }
    return answer(204);
  }
  if (req.url.endsWith("/comments/99/done")) return answer(404, { error: "There is no comment 99." });
  if (req.url.endsWith("/catalog")) {
    const { folder, variations } = JSON.parse(body);
    const all = JSON.parse(readFileSync(dir + "/components", "utf8"));
    const components = all.filter(([file]) => file.startsWith(folder)).map(([file, group, name]) => ({ group, name, file, export: name, width: 300, height: null, variations: Array.from({ length: variations }, (_, seed) => ({ seed, label: "look " + seed })) }));
    return answer(200, { components, skipped: Array.from({ length: 30 }, (_, i) => ({ file: "s" + i + ".tsx", reason: i < 20 ? "no exported component" : "reason " + i })) });
  }
  if (req.url.endsWith("/shot")) {
    if (!existsSync(dir + "/app")) return answer(503, { error: "no app" });
    const { frames } = JSON.parse(body);
    return answer(200, (frames.length ? frames : ["v1"]).map((frame) => frame === "broken"
      ? { frame, path: null, error: "Cannot find module\\nat x", notes: [] }
      : { frame, path: "/shots/" + frame + ".png", error: null, notes: ["No sample data for GET /user/me"] }));
  }
  answer(200, {});
}).listen(Number(process.env.EASEL_PORT), "127.0.0.1");
`;

function easel(args, { cwd = repo, extra = {} } = {}) {
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd, env: { ...env, ...extra } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => done({ code, out, err }));
  });
}
async function ok(...args) {
  const r = await easel(...args);
  assert.equal(r.code, 0, r.err);
  return r.out;
}
const canvas = (root, slug) => JSON.parse(readFileSync(join(root, ".easel", slug, "canvas.json"), "utf8"));
const placed = (c) => c.sections.flatMap((s) => s.columns.flat());
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const stopServer = () => { if (existsSync(join(state, "server.pid"))) { try { process.kill(Number(readFileSync(join(state, "server.pid"), "utf8"))); } catch {} } };

before(async () => {
  rmSync(tmp, { recursive: true, force: true });
  for (const d of [state, repo, join(home, "build/Easel.app"), join(tmp, "bin")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, "server.mjs"), SERVER);
  writeFileSync(join(home, "build/easel"), `#!/bin/sh\n[ "$1" = serve ] && exec "${process.execPath}" "${join(home, "server.mjs")}"\n`, { mode: 0o755 });
  writeFileSync(join(state, "home"), `${home}\n`);
  writeFileSync(join(tmp, "bin/open"), `#!/bin/sh\necho "$@" >> "${state}/opens"\ntouch "${state}/app"\n`, { mode: 0o755 });
  const port = await new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); });
  });
  env = { ...process.env, EASEL_DIR: state, EASEL_PORT: String(port), EASEL_PROJECT: "", PATH: `${join(tmp, "bin")}:${process.env.PATH}` };
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/TodoItem.tsx"), "export type Props = {};\nexport function TodoItem() {}\nexport function Row() {}\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "second");
  git("worktree", "add", "-q", "-b", "side", tree);
});
after(stopServer);

test("a project in a repository and one in its worktree, both hidden from git", async () => {
  assert.match(await ok(["new", "Todo sidebar"]), /easel add v1/);
  await ok(["new", "Todo sidebar"], { cwd: tree });
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(execFileSync("git", ["-C", tree, "status", "--porcelain"], { encoding: "utf8" }), "");
  assert.equal(readFileSync(join(repo, ".git/info/exclude"), "utf8").match(/^\.easel\/$/gm).length, 1);
  const all = JSON.parse(await ok(["ls", "--json"], { cwd: "/" }));
  assert.deepEqual(all.map((p) => [p.root, p.branch, p.title]).sort(), [[realpathSync(repo), "main", "Todo sidebar"], [realpathSync(tree), "side", "Todo sidebar"]].sort());
  assert.equal((await easel(["new", "Todo sidebar"])).code, 2);
  assert.match((await easel(["new", "x"], { cwd: "/" })).err, /not in a git repository/);
});

test("frames, their files, copies, and where they are", async () => {
  await ok(["add", "v1"]);
  const file = join(repo, ".easel/todo-sidebar/v1.tsx");
  assert.match(readFileSync(file, "utf8"), /export default function V1\(\)/);
  writeFileSync(file, "MINE");
  await ok(["set", "v1", "--theme", "light", "--size", "600"]);
  await ok(["add", "v2", "--copy", "v1"]);
  assert.equal(readFileSync(join(repo, ".easel/todo-sidebar/v2.tsx"), "utf8"), "MINE");
  await ok(["add", "v2-phone", "--under", "v2", "--size", "phone"]);
  await ok(["add", "empty", "--section", "States"]);
  await ok(["move", "v1", "--after", "v2"]);
  await ok(["section", "Designs", "--rename", "Versions"]);
  const c = canvas(repo, "todo-sidebar");
  assert.deepEqual(c.sections, [{ title: "Versions", columns: [["v2", "v2-phone"], ["v1"]] }, { title: "States", columns: [["empty"]] }]);
  assert.deepEqual(c.frames.v2, { width: 600, height: null, theme: "light" });
  assert.deepEqual(c.frames["v2-phone"], { width: 390, height: 844, theme: "dark" });
  assert.match(await ok(["layout"]), /Versions\n  column 1\n    v2  600 wide, light\n    v2-phone  390x844, dark/);
  // A file that is there already is never replaced.
  writeFileSync(join(repo, ".easel/todo-sidebar/kept.tsx"), "export default KEPT");
  assert.equal((await easel(["add", "kept", "--copy", "v1"])).code, 2);
  await ok(["add", "kept"]);
  assert.equal(readFileSync(join(repo, ".easel/todo-sidebar/kept.tsx"), "utf8"), "export default KEPT");
  await ok(["rm", "kept"]);
  assert.ok(!existsSync(join(repo, ".easel/todo-sidebar/kept.tsx")));
});

test("wrong names and flags fail with 2, the closest name, and no change", async () => {
  const was = readFileSync(join(repo, ".easel/todo-sidebar/canvas.json"), "utf8");
  for (const [args, says] of [
    [["add", "x", "--after", "v2-phnoe"], /Did you mean "v2-phone"/],
    [["shot", "emty"], /Did you mean "empty"/],
    [["add", "x", "--sectoin", "S"], /'--section'/],
    [["layuot"], /'layout'/],
    [["add", "x", "--after", "v1", "--under", "v1"], /cannot be used with/],
    [["add", "x", "--size", "phnoe"], /phone, tablet, desktop/],
    [["add", "x", "y", "x"], /given twice/],
    [["add"], /Name the frames/],
    [["move", "v1"], /Say where/],
    [["set", "v1"], /--size, --theme/],
    [["layout", "-p", "todo-sidebr"], /Did you mean "todo-sidebar"/],
    [["section", "Version", "--first"], /Did you mean "Versions"/],
    [["section", "Versions"], /Say what to change/],
    [["add", "x", "--props", "{}"], /has its own file/],
    [["add", "x", "--group", "g"], /name it with --section/],
    [["add", "x", "--component", "src/TodoItem.tsx", "--props", "[1]"], /must be a JSON object/],
    [["add", "x", "--component", "src/TodoItem.tsx", "--props", "{title: 1}"], /not valid JSON/],
    [["add", "x", "--component", "src/TodoItem.tsx#TodoItm"], /Did you mean "TodoItem"/],
    [["add", "x", "--component", "src/Nope.tsx"], /There is no src\/Nope.tsx/],
    [["add", "x", "--component", "src"], /easel catalog src/],
    [["catalog", "src/nope"], /There is no src\/nope/],
    [["catalog", "--variations", "0"], /1 to 50/],
    [["layout", "--section", "Stats"], /Did you mean "States"/],
    [["done", "fixed"], /comment numbers first/],
    [["api", "localhost:8000"], /neither sample nor a URL/],
    [["rm-project", "todo-sidebar"], /--yes/],
  ]) {
    const r = await easel(args);
    assert.equal(r.code, 2, `${args}: ${r.err}`);
    assert.match(r.err, says);
  }
  assert.equal(readFileSync(join(repo, ".easel/todo-sidebar/canvas.json"), "utf8"), was);
});

test("a frame can be a component with no file, and an agent can change its look", async () => {
  await ok(["new", "Parts"]);
  const at = { extra: { EASEL_PROJECT: "parts" } };
  assert.match(await ok(["add", "a", "b", "--component", "TodoItem.tsx", "--seed", "3", "--section", "Rows", "--group", "todo", "--note", "all rows"], { ...at, cwd: join(repo, "src") }), /^a  src\/TodoItem.tsx#TodoItem seed 3/);
  await ok(["add", "c", "--copy", "a", "--props", '{ "title": "Hi" }', "--label", "greets"], at);
  await ok(["set", "b", "--seed", "9", "--label", "nine"], at);
  assert.deepEqual(canvas(repo, "parts"), {
    title: "Parts", api: "sample",
    sections: [{ title: "Rows", group: "todo", note: "all rows", columns: [["a"], ["b"], ["c"]] }],
    frames: {
      a: { width: 480, height: null, theme: "dark", component: { file: "src/TodoItem.tsx", export: "TodoItem", seed: 3, props: {} } },
      b: { width: 480, height: null, theme: "dark", label: "nine", component: { file: "src/TodoItem.tsx", export: "TodoItem", seed: 9, props: {} } },
      c: { width: 480, height: null, theme: "dark", label: "greets", component: { file: "src/TodoItem.tsx", export: "TodoItem", seed: 3, props: { title: "Hi" } } },
    },
  });
  assert.ok(!existsSync(join(repo, ".easel/parts/a.tsx")));
  await ok(["rm", "b"], at);
  assert.deepEqual(placed(canvas(repo, "parts")), ["a", "c"]);
});

test("images and videos are cloned into the project, in their own shape", async () => {
  const from = join(here, "fixtures");
  // A photo taken with the camera on its side: orientation 6 in its EXIF.
  execFileSync("sips", ["-s", "format", "jpeg", join(from, "photo.png"), "--out", join(tmp, "Plain.jpg")], { stdio: "ignore" });
  const jpeg = readFileSync(join(tmp, "Plain.jpg"));
  const exif = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1")]);
  const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  // In place of the one it has.
  let own = 2;
  while (jpeg.readUInt16BE(own) !== 0xffe1) own += 2 + jpeg.readUInt16BE(own + 2);
  writeFileSync(join(tmp, "On its side.JPG"), Buffer.concat([jpeg.subarray(0, own), head, exif, jpeg.subarray(own + 2 + jpeg.readUInt16BE(own + 2))]));
  await ok(["new", "Wall"]);
  const at = { extra: { EASEL_PROJECT: "wall" } };
  await ok(["add", "--media", join(from, "clip.mp4"), join(from, "clip.webm"), join(from, "upright.mp4"), join(from, "photo.png"), join(tmp, "On its side.JPG"), "/source/acme/films/one.mp4?v=2", "--section", "Films", "--label", "wall"], at);
  await ok(["add", "intro", "--media", join(from, "clip.mp4"), "--size", "320"], at);
  const c = canvas(repo, "wall");
  const shown = Object.fromEntries(Object.entries(c.frames).map(([name, { width, height, media }]) => [name, [width, height, media]]));
  assert.deepEqual(shown, {
    clip: [64, 36, "media/clip.mp4"], "clip-2": [64, 36, "media/clip-2.webm"], upright: [36, 64, "media/upright.mp4"], photo: [64, 36, "media/photo.png"],
    "on-its-side": [36, 64, "media/on-its-side.jpg"], one: [480, null, "/source/acme/films/one.mp4?v=2"], intro: [320, 180, "media/intro.mp4"],
  });
  assert.equal(c.frames.clip.label, "wall");
  assert.deepEqual(readFileSync(join(repo, ".easel/wall/media/clip.mp4")), readFileSync(join(from, "clip.mp4")));
  await ok(["set", "intro", "--size", "160"], at);
  assert.equal(canvas(repo, "wall").frames.intro.height, 90);
  await ok(["move", "photo", "--under", "clip"], at);
  await ok(["link", "clip", "photo"], at);
  assert.match(await ok(["layout"], at), /photo  64x36, dark, "wall", media\/photo.png/);
  await ok(["rm", "clip"], at);
  assert.ok(!existsSync(join(repo, ".easel/wall/media/clip.mp4")) && existsSync(join(repo, ".easel/wall/media/clip-2.webm")));
  for (const [args, says] of [
    [["add", "--media", "nope.mp4"], /There is no file/],
    [["add", "--media", join(repo, "src/TodoItem.tsx")], /not an image or video/],
    [["add", "a", "b", "--media", join(from, "clip.mp4")], /a name for each/],
    [["add", "x", "--media", join(from, "clip.mp4"), "--component", "src/TodoItem.tsx"], /cannot be used with/],
    [["set", "photo", "--seed", "2"], /image or video/],
  ]) {
    const r = await easel(args, at);
    assert.equal(r.code, 2, `${args}: ${r.err}`);
    assert.match(r.err, says);
  }
  writeFileSync(join(tmp, "broken.mp4"), "this is no film at all, only text");
  assert.match((await easel(["add", "--media", join(tmp, "broken.mp4")], at)).err, /no size Easel can read/);
  await ok(["rm-project", "wall", "--yes"]);
});

test("a flow is a section of linked frames, and links can cross sections", async () => {
  await ok(["new", "Flows"]);
  const at = { extra: { EASEL_PROJECT: "flows" } };
  assert.match(await ok(["flow", "Sign in", "login", "home", "--size", "desktop", "--group", "auth"], at), /"Sign in": login -> home\n$/);
  await ok(["add", "signup", "--section", "Other"], at);
  assert.match(await ok(["link", "login", "signup", "--label", "No account"], at), /login -> signup "No account"\n  They are in different sections.*easel move signup --section "Sign in"/);
  assert.deepEqual(canvas(repo, "flows").links, [{ from: "login", to: "home" }, { from: "login", to: "signup", label: "No account" }]);
  assert.match(await ok(["layout"], at), /  login -> signup "No account"\n/);
  assert.equal((await easel(["link", "login", "login"], at)).code, 2);
  assert.equal((await easel(["flow", "X", "login"], at)).code, 2);
  await ok(["unlink", "login", "home"], at);
  await ok(["rm", "signup"], at);
  assert.equal(canvas(repo, "flows").links, undefined);
  await ok(["rm-project", "flows", "--yes"]);
});

test("never guesses between projects", async () => {
  await ok(["rm-project", "parts", "--yes"]);
  await ok(["new", "Second"]);
  assert.match((await easel(["layout"])).err, /2 projects.*second, todo-sidebar/);
  assert.match(await ok(["layout", "-p", "second"]), /^Second/);
  assert.match(await ok(["layout"], { extra: { EASEL_PROJECT: "second" } }), /^Second/);
  assert.match((await easel(["layout", "-p", "todo-sidebar"], { cwd: "/" })).err, /Several worktrees/);
  await ok(["rm-project", "second", "--yes"]);
  assert.ok(!existsSync(join(repo, ".easel/second")) && existsSync(join(repo, ".easel/todo-sidebar/v1.tsx")));
  assert.match(await ok(["layout"]), /^Todo sidebar/);
});

test("eight agents adding at once all keep their frame", async () => {
  await ok(["new", "Race"]);
  for (let round = 0; round < 10; round++) {
    const names = Array.from({ length: 8 }, (_, i) => `r${round}-${i}`);
    const all = await Promise.all(names.map((n) => easel(["add", n, "-p", "race"])));
    assert.deepEqual(all.map((r) => r.code), Array(8).fill(0), all.map((r) => r.err).join(""));
    const got = placed(canvas(repo, "race"));
    assert.equal(got.length, 8 * (round + 1));
    for (const n of names) assert.ok(got.includes(n), n);
  }
});

test("a killed holder's lock does not block the next command, a live one's does", async () => {
  const lock = join(repo, ".easel/race/.canvas.json.lock");
  const holder = spawn("perl", ["-e", `use Fcntl ":flock"; open(F, "+<", $ARGV[0]) or die; flock(F, LOCK_EX); $| = 1; print "held\n"; sleep 60`, lock]);
  await new Promise((done, fail) => { holder.stdout.once("data", done); holder.once("close", () => fail(new Error(`cannot hold ${lock}`))); });
  const waiting = easel(["add", "after-crash", "-p", "race"]);
  assert.equal(await Promise.race([waiting, sleep(700).then(() => "waiting")]), "waiting");
  holder.kill("SIGKILL");
  assert.equal((await waiting).code, 0);
  assert.ok(existsSync(lock));
  await ok(["add", "after-crash-2", "-p", "race"]);
});

test("commands killed at any moment leave a canvas that works", async () => {
  await ok(["new", "Crash"]);
  // The machine may be busy, so the kills are spread over as long as a command takes right now.
  const start = performance.now();
  for (let i = 0; i < 10; i++) await ok(["add", `full${i}`, "-p", "crash"]);
  const spread = ((performance.now() - start) / 10) * 1.5;
  let killed = 0;
  for (let i = 0; i < 150; i++) {
    const child = spawn(bin, ["add", `k${i}`, "-p", "crash"], { cwd: repo, env });
    const ended = new Promise((done) => child.on("close", (_, signal) => done(signal)));
    await sleep(Math.random() * spread);
    child.kill("SIGKILL");
    if (await ended) killed++;
  }
  assert.ok(killed > 10 && killed < 150, `killed ${killed} of 150, within ${spread} ms, so the kills missed the work`);
  assert.match(await ok(["add", "alive", "-p", "crash"]), /alive\.tsx/);
  const c = canvas(repo, "crash");
  assert.deepEqual(placed(c).sort(), Object.keys(c.frames).sort());
  for (const f of placed(c)) assert.ok(existsSync(join(repo, `.easel/crash/${f}.tsx`)), f);
});

test("five commands at once start one server, and comments read well", async () => {
  const all = await Promise.all(Array.from({ length: 5 }, () => easel(["comments", "-p", "todo-sidebar"])));
  assert.deepEqual(all.map((r) => r.code), [0, 0, 0, 0, 0], all.map((r) => r.err).join(""));
  assert.equal(readFileSync(join(state, "starts"), "utf8"), "x");
  assert.equal(all[0].out, `v1  .easel/todo-sidebar/v1.tsx
  #1 Bigger
     please
     on button "Add" in Sidebar > Button
     src/Sidebar.tsx:41
     agent: How big?
  #4 Half a thought
     on h1
Whole canvas
  #3 Nice
`);
  assert.match(await ok(["comments", "--all", "-p", "todo-sidebar"]), /#2 \(done\) Old[^]*#5 \(done\) PICKED: This one/);
  assert.equal(JSON.parse(await ok(["comments", "--all", "--json", "-p", "todo-sidebar"])).length, 5);
});

test("wait outlasts empty answers and a server restart, then prints what was sent", async () => {
  const waiting = easel(["wait", "-p", "todo-sidebar"]);
  await sleep(1500);
  stopServer();
  await sleep(1500);
  writeFileSync(join(state, "send"), "");
  const r = await waiting;
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /#1 Bigger[^]*#3 Nice[^]*easel done <n>[^]*easel wait again/);
  assert.doesNotMatch(r.out, /#4/);
});

test("wait --timeout gives up", async () => {
  const r = await easel(["wait", "--timeout", "0", "-p", "todo-sidebar"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /No comments came in time/);
});

test("done and reply reach the server as written", async () => {
  await ok(["done", "1", "3", "Moved \"it\"", "-p", "todo-sidebar"]);
  await ok(["reply", "#1", "Which → one?", "-p", "todo-sidebar"]);
  const id = JSON.parse(await ok(["ls", "--json"])).find((p) => p.slug === "todo-sidebar" && p.branch === "main").id;
  const asks = readFileSync(join(state, "asks"), "utf8");
  for (const line of [`POST ${id}/comments/1/done {"note":"Moved \\"it\\""}`, `POST ${id}/comments/3/done {"note":"Moved \\"it\\""}`, `POST ${id}/comments/1/reply {"text":"Which → one?"}`]) assert.ok(asks.includes(line), line);
  await ok(["done", "3", "-p", "todo-sidebar"]);
  assert.ok(readFileSync(join(state, "asks"), "utf8").endsWith("/comments/3/done {}\n"));
  const r = await easel(["done", "99", "-p", "todo-sidebar"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /There is no comment 99/);
});

test("shot opens the app in the background, prints paths and notes, and fails for a broken frame", async () => {
  const out = await ok(["shot", "v1", "-p", "todo-sidebar"]);
  assert.equal(out, "v1  /shots/v1.png\n  No sample data for GET /user/me\n");
  assert.match(readFileSync(join(state, "opens"), "utf8"), /^-g .*Easel\.app\n$/);
  await ok(["add", "broken", "-p", "todo-sidebar"]);
  const r = await easel(["shot", "v1", "broken", "-p", "todo-sidebar"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /broken  FAILED: Cannot find module/);
});

test("of many pictures only the failures and a count are printed", async () => {
  await ok(["add", ...Array.from({ length: 11 }, (_, i) => `m${i}`), "--section", "Many", "-p", "race"]);
  assert.equal(await ok(["shot", "--section", "Many", "-p", "race"]), "11 pictures are in /shots/<frame>.png\n11 notes, such as missing sample data. Name a frame to read its notes.\n");
  await ok(["add", "broken", "--under", "m3", "-p", "race"]);
  const r = await easel(["shot", "--section", "Many", "-p", "race"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /^broken  FAILED: Cannot find module\n11 pictures/);
});

test("a new project explains its data, rm takes several frames, and shared code is no frame", async () => {
  await ok(["new", "Shared"]);
  const dir = join(repo, ".easel/shared");
  const data = join(dir, "data.ts");
  assert.match(readFileSync(data, "utf8"), /"GET \/todos\/:id"/);
  assert.deepEqual((await import(data)).default, {});
  // The examples in it work once they are no comments any more.
  const live = join(dir, "live.mts");
  writeFileSync(live, readFileSync(data, "utf8").replace(/^ {2}\/\/ (?=["']| )/gm, "  "));
  const samples = (await import(live)).default;
  assert.deepEqual(samples["GET /todos/:id"]({ params: { id: "7" } }).id, "7");
  assert.equal(samples["GET /todos/counts"]({ frame: "failed", never: () => "never", fail: (status) => status }), 500);
  await ok(["add", "a", "b", "c", "-p", "shared"]);
  const wrong = await easel(["rm", "a", "nope", "-p", "shared"]);
  assert.equal(wrong.code, 2);
  assert.ok(existsSync(join(dir, "a.tsx")), "nothing is removed when one is not there");
  assert.equal((await ok(["rm", "a", "b", "a", "-p", "shared"])).split("\n").length, 3);
  assert.deepEqual([...Object.keys(canvas(repo, "shared").frames), existsSync(join(dir, "a.tsx")), existsSync(join(dir, "b.tsx"))], ["c", false, false]);
  writeFileSync(join(dir, "fixtures.tsx"), "export const one = 1;\n");
  const clash = await easel(["add", "fixtures", "-p", "shared"]);
  assert.equal(clash.code, 2);
  assert.match(clash.err, /fixtures\.tsx already exists and is no design.*parts\/fixtures\.tsx/);
  writeFileSync(join(dir, "ready.tsx"), "export default () => null;\n");
  await ok(["add", "ready", "-p", "shared"]);
});

test("rm and rm-project delete their pictures and no others", async () => {
  await ok(["new", "Pictures"]);
  await ok(["add", "v1", "v1-b", "-p", "pictures"]);
  const id = JSON.parse(await ok(["ls", "--json"])).find((p) => p.slug === "pictures").id;
  const shots = join(state, "shots", id);
  mkdirSync(shots, { recursive: true });
  for (const f of ["v1.png", "v1.l.jpg", "v1.m.jpg", "v1.s.jpg", "v1-b.png", "cover.png"]) writeFileSync(join(shots, f), "");
  await ok(["rm", "v1", "-p", "pictures"]);
  assert.deepEqual(readdirSync(shots).sort(), ["cover.png", "v1-b.png"]);
  await ok(["rm-project", "pictures", "--yes"]);
  assert.ok(!existsSync(shots) && existsSync(join(state, "shots")));
});

test("catalog makes a canvas, and a second run keeps what agents did", async () => {
  const components = (list) => writeFileSync(join(state, "components"), JSON.stringify(list));
  components([["src/a/Card.tsx", "a", "Card"], ["src/b/Card.tsx", "b", "Card"], ["src/a/Old.tsx", "a", "Old"]]);
  const first = await ok(["catalog", "src", "--variations", "2", "--title", "Every part"]);
  assert.match(first, /^Every part \(every-part\): 6 frames in 3 sections. Found 3 components.\n6 added, 0 removed, 0 kept as you changed them.\nSkipped 30 files:\n  20  no exported component\n/);
  assert.ok(first.split("\n").length < 20, first);
  assert.deepEqual(canvas(repo, "every-part").sections.map((s) => [s.group, s.title, s.columns]), [["a", "Card", [["card-1"], ["card-2"]]], ["a", "Old", [["old-1"], ["old-2"]]], ["b", "Card (b)", [["b-card-1"], ["b-card-2"]]]]);
  await ok(["set", "card-2", "--props", '{"n":1}', "-p", "every-part"]);
  components([["src/a/Card.tsx", "a", "Card"], ["src/b/Card.tsx", "b", "Card"], ["src/a/New.tsx", "a", "New"]]);
  const again = JSON.parse(await ok(["catalog", "src", "--variations", "2", "--json", "-p", "every-part"]));
  assert.deepEqual(again.changes, { added: ["new-1", "new-2"], removed: ["old-1", "old-2"], kept: ["card-2"] });
  assert.equal(again.skipped.length, 30);
  assert.deepEqual(canvas(repo, "every-part").frames["card-2"].component.props, { n: 1 });
  assert.match(await ok(["catalog", "src"]), /^Src \(src\)/);
});

test("a canvas of 3000 frames stays short to read and quick to write", async () => {
  writeFileSync(join(state, "components"), JSON.stringify(Array.from({ length: 300 }, (_, i) => [`src/g${i % 10}/Part${i}.tsx`, `g${i % 10}`, `Part${i}`])));
  assert.match(await ok(["catalog", "--variations", "10"]), /^All components \(all-components\): 3000 frames in 300 sections/);
  const text = await ok(["layout", "-p", "all-components"]);
  assert.match(text, /3000 frames in 300 sections/);
  assert.match(text, /\[g3\]\n  Part3  10\n/);
  assert.match(await ok(["layout", "--section", "Part3", "-p", "all-components"]), /part3-10  300 wide, dark, "look 9", src\/g3\/Part3.tsx#Part3 seed 9/);
  await ok(["add", "one-more", "-p", "all-components"]);
  assert.equal(placed(canvas(repo, "all-components")).length, 3001);
});

test("open tells the app which project", async () => {
  await ok(["open", "-p", "todo-sidebar"]);
  assert.match(readFileSync(join(state, "open"), "utf8"), /^todo-sidebar-[0-9a-f]{6}\n$/);
});

test("a project whose worktree is gone is forgotten", async () => {
  git("worktree", "remove", "--force", tree);
  const all = JSON.parse(await ok(["ls", "--json"]));
  assert.ok(all.length > 0 && all.every((p) => p.root === realpathSync(repo)));
});

test("a stranger on the port is named", async () => {
  stopServer();
  await sleep(200);
  const s = (await import("node:http")).createServer((_, res) => res.end("hello")).listen(Number(env.EASEL_PORT), "127.0.0.1");
  await new Promise((done) => s.once("listening", done));
  const r = await easel(["comments", "-p", "todo-sidebar"]);
  s.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /Something other than Easel/);
});
