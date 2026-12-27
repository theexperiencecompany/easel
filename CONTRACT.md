# Easel: how the parts fit

Easel is a local Mac app where coding agents design with a codebase's real React components on an infinite canvas. A person only looks, tries the designs and comments. Agents only use the `easel` command and edit files.

| Part | Folder | Built with | Owns |
|---|---|---|---|
| Core | `core/` | Blood | Reading and writing projects, starting the server, HTTP calls |
| Command line | `cli/` | Blood | The `easel` command. The only writer of `canvas.json` |
| App | `app/` | Blood + one Objective-C file | Window, glass sidebar, tabs, home page, the web views, taking pictures |
| Server | `serve/` | Blood | Pages, comments, pictures, what changed. The only writer of `comments.json`. Part of the `easel` command |
| Compiler | `server/` | Node 24, TypeScript | Compiling designs, sample data, catalogs. Runs only while it is needed |
| Canvas | `canvas/` | React, Agentation | Pan, zoom, live frames and pictures, comments |

Blood is pinned to 0.0.24.

## Files

`<worktree>/.easel/<slug>/` holds one project. `.easel/` is added to the repo's `info/exclude`, never to `.gitignore`.

- `<frame>.tsx`: one design. Its default export is a React component taking no props. Imports work as in the app.
- `parts/`: code that several designs share. No frame can have its name.
- `data.ts`: sample API data for all designs of the project, written with commented examples by `easel new`. Its default export maps `"GET /todos/:id"`, without the API's prefix, to an answer or to a function `({ params, query, body, frame, never, fail }) => answer`. `frame` is the design that asks. `never()` keeps the call waiting, `fail(500)` makes it fail.
- `media/`: clones of the images and videos that frames show. Removing the last frame of one deletes it.
- `comments.json`: comments, written by the server.
- `canvas.json`: the layout. Written to a temp file then renamed, under a lock, because several agents may add frames at once.

```json
{
  "title": "Todo sidebar",
  "api": "sample",
  "sections": [
    { "title": "Versions", "columns": [["v1"], ["v2", "v2-phone"]] }
  ],
  "frames": {
    "v1": { "width": 480, "height": null, "theme": "dark" }
  }
}
```

`api` is `"sample"` or a base URL. `height: null` fits the content. Frame names match `[a-z0-9][a-z0-9-]*`, and the file is `<name>.tsx`. Every frame is in exactly one column. There are no coordinates: sections stack down, columns run across and wrap, frames in a column stack down. Each section is drawn as an outlined box with its title, so the variations of one thing always read as one thing.

Optional fields:

- `links`: `[{ "from": "login", "to": "signup", "label": "No account" }]`, arrows between frames. A section whose frames are linked is laid out as a flow: left to right by who leads to whom, branches stacked, ways back routed underneath. Its columns are ignored.
- `sections[].group`: a heading above several sections, such as a feature. Sections of one group are packed together. Keep a group's sections next to each other in the list.
- `sections[].note`: one quiet line beside the title.
- `frames[].label`: shown in place of the name, such as `completed, long title`.
- `frames[].component`: `{ "file": "apps/web/src/features/todo/components/TodoItem.tsx", "export": "TodoItem", "seed": 3, "props": {} }`. This frame has no `.tsx` file. The server draws the component with props made up from its TypeScript types. The same seed always gives the same props, and `props` overrides any of them.
- `frames[].media`: `media/clip.mp4`, a file in the project's folder, or an address on this server such as `/source/library/clips/12`. The frame shows that image or video. It has no `.tsx` file, and its size is the file's own shape, 480 wide unless chosen.

`~/.easel/` holds machine state (`EASEL_DIR` overrides it everywhere):

- `node`: path of the Node to run, written by `install.sh`, because an app opened from Finder has no `PATH`.
- `home`: path of this repo, written by `install.sh`.
- `projects/<id>.json`: `{ "id", "root", "slug" }`. `id` is `<slug>-<first 6 hex of sha256(root)>`. A project whose `canvas.json` is gone is ignored and its file deleted.
- `shots/<id>/<frame>.png`: latest picture of a frame. `shots/<id>/cover.png`: 1280x800 picture of the canvas for the home page. Each PNG is at 2x and has three small versions beside it, `.l.jpg` at 1x, `.m.jpg` at 0.5x and `.s.rgba` at 0.125x, so a canvas with thousands of frames stays light. The last is plain pixels: width and height as 32 bit numbers, then four bytes for each. It loads without being unpacked.
- `sources.json`: `{ "library": { "url": "https://api.example.com/v1" } }`, private services that designs may read. Their secrets are never here: they are in the macOS Keychain, service `easel`, account the source's name. `EASEL_KEYCHAIN` is the path of another keychain, for tests.
- `open`: the project id the app should show. Written by `easel open`, watched by the app.
- `server.log`.

## Server

`http://127.0.0.1:4777` (`EASEL_PORT` overrides). Started with `<home>/build/easel serve`, detached, by whichever of the CLI or app needs it first. It ends after ten minutes without a page or a request.

It listens on 127.0.0.1 only, and refuses with `403` every request, page or WebSocket whose `Host` is not `127.0.0.1` or `localhost` with the server's own port, whose `Origin` is anything but one of those two, or whose `Sec-Fetch-Site` is not `same-origin` or `none`. Without that any website the person visits could read their sources through it.

It has two halves. `serve/` is always on and does everything that is not compiling, in a few MB. The compiler (`server/src/compile-service.ts`, Node) is started on a unix socket in `$TMPDIR` when a page needs code, a catalog or a picture of a component, and ended after 60 s without a request (`EASEL_REST_MS`). `/w`, `/frame`, `/data`, `why` and `catalog` are passed on to it as they are. While it rests `serve/` hears of saves itself, names the old pictures, and wakes it only when an open page may show the saved code. It keeps what it knew in `~/.easel/cache/<key>/memory.json` and takes in what was saved meanwhile, so a page made before the rest is patched in place and what the person clicked stays. Only when that file is gone, or the packages were built anew, does the page start again.

| Call | Answer |
|---|---|
| `GET /api/health` | `{ "ok": true }` |
| `GET /api/projects/:id/comments` | `[Comment]`, all that were sent. `?all` has those the person holds back as well, for the canvas |
| `GET /api/projects/:id/wait` | Blocks up to 50 s. `200 [Comment]` that the person sent since the last call, `204` on timeout: call again. Comments sent while nobody was waiting are kept and answer the next call at once. `?by=Claude` says who waits, and the canvas shows that name |
| `POST /api/projects/:id/comments/:n/done` `{ "note" }` | `200` |
| `POST /api/projects/:id/comments/:n/reply` `{ "text" }` | `200` |
| `POST /api/projects/:id/catalog` `{ "folder": "apps/web/src/features/todo", "variations": 4 }` | `{ "components": [{ "group": "todo", "name": "TodoItem", "file", "export", "width": 480, "height": null, "variations": [{ "seed": 0, "label": "completed" }] }], "skipped": [{ "file", "reason" }] }`. Reads types, writes nothing. Can take a minute the first time |
| `POST /api/projects/:id/shot` `{ "frames": ["v1"] }` | Empty list means every frame. `[{ "frame", "path", "error": null or text, "notes": ["No sample data for GET /user/me"] }]`. Notes also name the calls that were answered with made-up data, and those that had not come after ten seconds. `503` when no app is there to take pictures. While the picture page starts anew it waits up to 8 s for that |

`Comment`: `{ "n": 3, "status": "open"|"done", "state": "draft"|"sent"|"taken"|"done", "frame": "v1"|null, "text", "element": "button \"Add\""|null, "component": "TodoSidebar > Button", "source": "apps/web/src/.../TodoSidebar.tsx:41"|null, "replies": [{ "from": "you"|"agent", "text" }] }`. `element` is null when the comment is on the whole design. `n` counts up from 1 in each project. Errors are `{ "error": "text" }` with a 4xx or 5xx status.

`/data/<id>/@<frame>/...` is the app's API for one design. The frame is in the address because a browser gives one answer to all who ask for the same address at once.

A picture waits until the page was still for 300 ms and every call, image and video has come: up to ten seconds, also for the rest of an answer whose head came first, and for 2.5 s after a failure, since apps try again. The frame is measured right before the picture.

`/frame/...&still`, the page for pictures, does not load a design module by module. The compiler bundles all designs of the project into a few files under `~/.easel/cache/stills/<id>/` with the text it would give the live page (`server/src/bundles.ts`), served forever at `/w/<key>-still/still/<id>/<file>`. They are built anew when something they are made of was saved. A design that does not load, or fails while it draws, is loaded once more module by module (`&alone`), so its error is the live page's.

`GET /media/<id>/<file>` streams a file of the project's `media/` with its content type, and answers `Range` with `206`. A file is never held in memory as a whole.

`/frame/<id>/<frame>` of a media frame is `server/runtime/media.html`, filled in by `serve/` without the compiler. It says `ready`, `size` and `error` like the page of a design. A video has controls and never starts by itself; when still it shows its first picture that is not black, and when live that same picture until it plays.

`GET /source/<name>/<path>` is passed on to the source with `Authorization: Bearer <secret>`, and streams back as it comes:

- `GET` and `HEAD` only, anything else is `405`. A source is https, or http on this Mac.
- Of the page's headers only `accept`, `accept-language`, `last-event-id`, `range` and the `if-` ones go along. Of the answer's only those about its content, and `x-` ones, come back: no cookies.
- A redirect is followed within the same origin only. To another one it is a `502`, since the secret is not for there.
- `/usr/bin/curl` makes the connection, in a thread for each request, and gets the secret on its input. The secret is in no argument, file, log, page or error.
- The source's own errors are passed on. Without an answer it is `502 { "error": "Source \"library\": Could not resolve host" }`. The page of a design covers the frame with that text when a `/source/` call fails, and takes it away once the same address answers. An image or video that is only missing (`404`) does not do that.

Pages: `/canvas/<id>` is the see-through page over the canvas, which the app draws. In a browser it only says so. `/render` is a hidden page that draws frames for pictures.

## Web page to app

Both pages call `window.webkit.messageHandlers.easel.postMessage(...)`:

- `{ "type": "snaps", "job": "abc", "width": 480, "height": 5200, "png": false, "pieces": [{ "y": 0, "height": 310, "path": "/Users/me/.easel/shots/<id>/v1.png" }] }`: the app takes one look at the top left of the page and cuts the pieces from it, each as wide as the page. It writes each piece as a PNG at 2x with its three small versions (only under `~/.easel/shots/`), or without the PNG when `png` is `false`, which is twice as fast. Then it runs `window.easelSnapped("abc", null, 212)`, or `window.easelSnapped("abc", "what went wrong", 212)`, once for all; the number is how many megabytes the page's process holds. Up to 8000 high.
- `{ "type": "restart" }` from `/render`: it has drawn enough and has no work left. End its web content process and load `/render` again in a new one. WebKit gives the memory back only that way.
- `{ "type": "size", "width": 1440, "height": 900, "scale": 1 }` from `/render`: resize the hidden web view and paint at that scale (1 when only JPEGs are wanted: a quarter of the memory), then run `window.easelSized()`.

From `/canvas/...`, since the app draws the canvas and this page only lies over it (`canvas/src/surface.ts`):

- `{ "type": "scene", "project": "<id>", ... }`: what is where, as compact lists. The page lays everything out, the app draws it.
- `{ "type": "claim", "designs": [[x, y, w, h]], "boxes": [[x, y, w, h]], "all": false, "slides": true, "keeps": false }`: where the page wants the mouse. Designs are in canvas points, boxes in window points, and `all` is for commenting. Everywhere else the canvas has it. `slides` says that something on the page belongs to a place on the canvas. Then the app moves the page along, in the same transaction as the canvas, or the two would come apart by two frames. `window.easelLeaves()` says that this begins, and the page hides what stands still in the window. `keeps` is for something that covers the canvas, such as two designs compared: what two fingers do is for the page as well.
- `{ "type": "focus", "name": "v1" }`, or `null`: the chosen design.
- `{ "type": "scrolls", "room": [up, left, down, right] }`: how far what lies under the pointer in a design can still scroll. Two fingers that start in such a direction scroll the design, all else moves the canvas, and it holds until they are lifted.

The app answers with `window.easelRested({ x, y, zoom, turn })` when the canvas has come to rest, and once to a page that is new. macOS calls nobody to draw while the window is covered or the screen is locked; the page hears it all the same. Until the page has followed, a click on a design in use goes to the canvas. The page draws itself for that place, and moves its `.turn` layer to `turn` in the same frame: the app watches that layer and stops sliding the page in that moment. Then there are `window.easelPicked("<frame>")` or `(null)` for a click, and `window.easelModeChanged()` after setting `window.easelPicturesOnly`. While the canvas moves the page does nothing.

On `/canvas/...` the app runs `window.easelShow("<id>")` to switch project without a page load. The page lies under the app's glass: `--covered-left` and `--covered-top` on the root element say how many points of it are covered, before the page's own code runs and whenever that changes.

The app keeps its open tabs, the pinned projects and when each project was last looked at in `~/.easel/app.json`, and removes `~/.easel/open` once it has read it. To see the window, write the path of a PNG to `~/.easel/look`: the app writes a picture of its window there and then removes `look`. It needs no permission and works while other windows cover it. What goes wrong is in `~/.easel/app.log`.

A change to how the canvas moves has to pass `app/tests/hand.sh`: random gestures with the pointer on a design in use, every frame looked at.

A change to locks or to what the two threads do to layers has to pass `app/tests/freeze.sh`, which makes the moment they meet longer.

A change to clicks, comments or what the page tells the app has to pass `app/tests/monkey.sh`: a person who does random things beside an agent that saves, answers, adds and removes all the time. It checks every act: the outline, a design that runs, the keyboard, what the server got, and that neither app nor page is ever stuck.

The person picks one design of a section over the others with `POST /api/projects/:id/say` `{ "frame": "v2", "pick": true }`. It is a comment with `"pick": true`, and the pick of another design in that section goes away. Deleting it takes it back.

The canvas has `saved`: when each design's own files were last saved, in milliseconds. The page keeps in its `localStorage` when the person last looked at each, and what was saved since is marked. `POST /api/projects/:id/near` `{ "frames": [...] }` says what lies before the person, so that the compiler is up and has read it when they click.

What the person says is a `draft` until `POST /api/projects/:id/send` `{ "only": [3] }`, or `{}` for all of it. That goes for new words, answers and picks too. No agent sees a draft. `POST /api/projects/:id/auto` `{ "on": true }` sends everything as it is written, on every canvas; it is kept in `~/.easel/settings.json` and off at first.

The person changes and deletes comments with `POST /api/projects/:id/comments/:n/edit` `{ "text": "…" }` and `…/remove`. One that an agent had already, or closed, goes to it again with `"changed": true`.

`drive.sh` runs a test copy as `EaselTest`, with its own data (`~/.easel-test`), port (4877) and name, beside the Easel the person uses. Never close or update theirs for a test.
