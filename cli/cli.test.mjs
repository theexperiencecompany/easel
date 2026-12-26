// Runs the built `easel` command as an agent would, in a throwaway repository with a worktree.
// The server and the app are small stand-ins, so this proves the command's side of CONTRACT.md only.
// blood build easel.cli.main -o build/easel && node --test cli/cli.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
const dir = process.env.EASEL_DIR;
writeFileSync(dir + "/server.pid", String(process.pid));
appendFileSync(dir + "/starts", "x");
const comments = [
  { n: 1, status: "open", state: "sent", frame: "v1", text: "Bigger\\nplease", element: 'button "Add"', component: "Sidebar > Button", source: "src/Sidebar.tsx:41", replies: [{ from: "agent", text: "How big?" }] },
  { n: 2, status: "done", state: "done", frame: "v1", text: "Old", element: null, component: null, source: null, replies: [] },
  { n: 3, status: "open", state: "sent", frame: null, text: "Nice", element: null, component: null, source: null, replies: [] },
  { n: 4, status: "open", state: "draft", frame: "v1", text: "Half a thought", element: "h1", component: null, source: null, replies: [] },
];
createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const answer = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(status === 204 ? undefined : JSON.stringify(value)); };
  if (req.url === "/api/health") return answer(200, { ok: true });
  appendFileSync(dir + "/asks", req.method + " " + req.url.replace(/.*projects\\//, "") + " " + body + "\\n");
  if (req.url.endsWith("/comments")) return answer(200, comments);
  if (req.url.endsWith("/wait")) {
    for (let i = 0; i < 10; i++) {
      if (existsSync(dir + "/send")) { rmSync(dir + "/send"); return answer(200, comments.filter((c) => c.state === "sent")); }
      await new Promise((r) => setTimeout(r, 100));
    }
    return answer(204);
  }
  if (req.url.endsWith("/comments/99/done")) return answer(404, { error: "There is no comment 99." });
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
  for (const d of [state, repo, join(home, "server/src"), join(home, "build/Easel.app"), join(tmp, "bin")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, "server/src/main.ts"), SERVER);
  writeFileSync(join(home, "package.json"), '{"type":"module"}');
  writeFileSync(join(state, "home"), `${home}\n`);
  writeFileSync(join(tmp, "bin/open"), `#!/bin/sh\necho "$@" >> "${state}/opens"\ntouch "${state}/app"\n`, { mode: 0o755 });
  const port = await new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); });
  });
  env = { ...process.env, EASEL_DIR: state, EASEL_PORT: String(port), EASEL_PROJECT: "", PATH: `${join(tmp, "bin")}:${process.env.PATH}` };
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first");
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
  await ok(["rename-section", "Designs", "Versions"]);
  const c = canvas(repo, "todo-sidebar");
  assert.deepEqual(c.sections, [{ title: "Versions", columns: [["v2", "v2-phone"], ["v1"]] }, { title: "States", columns: [["empty"]] }]);
  assert.deepEqual(c.frames.v2, { width: 600, height: null, theme: "light" });
  assert.deepEqual(c.frames["v2-phone"], { width: 390, height: 844, theme: "dark" });
  assert.match(await ok(["layout"]), /Versions\n  column 1\n    v2  600 wide, light\n    v2-phone  390x844, dark/);
  // A file that is there already is never replaced.
  writeFileSync(join(repo, ".easel/todo-sidebar/kept.tsx"), "KEPT");
  assert.equal((await easel(["add", "kept", "--copy", "v1"])).code, 2);
  await ok(["add", "kept"]);
  assert.equal(readFileSync(join(repo, ".easel/todo-sidebar/kept.tsx"), "utf8"), "KEPT");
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
    [["set", "v1"], /--size or --theme/],
    [["layout", "-p", "todo-sidebr"], /Did you mean "todo-sidebar"/],
    [["rename-section", "Version", "X"], /Did you mean "Versions"/],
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

test("never guesses between projects", async () => {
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
  #4 (not sent yet) Half a thought
     on h1
Whole canvas
  #3 Nice
`);
  assert.match(await ok(["comments", "--all", "-p", "todo-sidebar"]), /#2 \(done\) Old/);
  assert.equal(JSON.parse(await ok(["comments", "--all", "--json", "-p", "todo-sidebar"])).length, 4);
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
  const r = await easel(["comments", "-p", "todo-sidebar"]);
  s.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /Something other than Easel/);
});
