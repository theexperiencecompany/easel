# Easel: how the parts fit

Easel is a local Mac app where coding agents design with a codebase's real React components on an infinite canvas. A person only looks, tries the designs and comments. Agents only use the `easel` command and edit files.

| Part | Folder | Built with | Owns |
|---|---|---|---|
| Core | `core/` | Blood | Reading and writing projects, starting the server, HTTP calls |
| Command line | `cli/` | Blood | The `easel` command. The only writer of `canvas.json` |
| App | `app/` | Blood + one Objective-C file | Window, glass sidebar, tabs, home page, the web views, taking pictures |
| Server | `server/` | Node 24, TypeScript, Vite | Compiling designs, sample data, comments. The only writer of `comments.json` |
| Canvas | `canvas/` | React, Agentation | Pan, zoom, live frames and pictures, comments |

Blood is pinned to 0.0.24.

## Files

`<worktree>/.easel/<slug>/` holds one project. `.easel/` is added to the repo's `info/exclude`, never to `.gitignore`.

- `<frame>.tsx`: one design. Its default export is a React component taking no props. Imports work as in the app.
- `data.ts`: optional sample API data.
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

`api` is `"sample"` or a base URL. `height: null` fits the content. Frame names match `[a-z0-9][a-z0-9-]*`, and the file is `<name>.tsx`. Every frame is in exactly one column. There are no coordinates: sections stack down, columns run across, frames in a column stack down.

`~/.easel/` holds machine state:

- `home`: path of this repo, written by `install.sh`.
- `projects/<id>.json`: `{ "id", "root", "slug" }`. `id` is `<slug>-<first 6 hex of sha256(root)>`. A project whose `canvas.json` is gone is ignored and its file deleted.
- `shots/<id>/<frame>.png`: latest picture of a frame. `shots/<id>/cover.png`: 1280x800 picture of the canvas for the home page. Each PNG is at 2x and has three small versions beside it, `.l.jpg` at 1x, `.m.jpg` at 0.5x and `.s.jpg` at 0.125x, so a canvas with hundreds of frames stays light.
- `open`: the project id the app should show. Written by `easel open`, watched by the app.
- `server.log`.

## Server

`http://127.0.0.1:4777` (`EASEL_PORT` overrides). Started with `node <home>/server/src/main.ts`, detached, by whichever of the CLI or app needs it first.

| Call | Answer |
|---|---|
| `GET /api/health` | `{ "ok": true }` |
| `GET /api/projects/:id/comments` | `[Comment]`, all of them |
| `GET /api/projects/:id/wait` | Blocks up to 50 s. `200 [Comment]` that the person sent since the last call, `204` on timeout: call again. Comments sent while nobody was waiting are kept and answer the next call at once |
| `POST /api/projects/:id/comments/:n/done` `{ "note" }` | `200` |
| `POST /api/projects/:id/comments/:n/reply` `{ "text" }` | `200` |
| `POST /api/projects/:id/shot` `{ "frames": ["v1"] }` | Empty list means every frame. `[{ "frame", "path", "error": null or text, "notes": ["No sample data for GET /user/me"] }]`. `503` when no app is there to take pictures |

`Comment`: `{ "n": 3, "status": "open"|"done", "state": "draft"|"sent"|"taken"|"done", "frame": "v1"|null, "text", "element": "button \"Add\""|null, "component": "TodoSidebar > Button", "source": "apps/web/src/.../TodoSidebar.tsx:41"|null, "replies": [{ "from": "you"|"agent", "text" }] }`. `element` is null when the comment is on the whole design. `n` counts up from 1 in each project. Errors are `{ "error": "text" }` with a 4xx or 5xx status.

Pages: `/canvas/<id>` is what the person sees. `/render` is a hidden page that draws frames for pictures.

## Web page to app

Both pages call `window.webkit.messageHandlers.easel.postMessage(...)`:

- `{ "type": "snap", "job": "abc", "x": 0, "y": 0, "width": 480, "height": 720, "path": "/Users/me/.easel/shots/<id>/v1.png" }`: the app takes that part of the page as a PNG at 2x, writes it (only under `~/.easel/shots/`), then runs `window.easelSnapped("abc", null)` or `window.easelSnapped("abc", "what went wrong")`.
- `{ "type": "size", "width": 1440, "height": 900 }` from `/render`: resize the hidden web view, then run `window.easelSized()`.

The app runs `window.easelShow("<id>")` on `/canvas/...` to switch project without a page load.
