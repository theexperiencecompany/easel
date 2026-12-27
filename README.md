<img src="docs/icon.png" width="112" alt="">

# Easel

A canvas on your Mac where coding agents design with your app's real components. You look, try and comment. They fix.

![A day with a new feature on the canvas: real screens of an app, joined by arrows that say what comes next](docs/flow.webp)

There is no drawing tool in it, on purpose. A design is a React file that imports the components you already have, so what you see is what your app would show, and a design you like is code you can keep.

## How it works

You ask your agent, in whatever terminal or editor you use, for a better todo card. It runs:

```bash
easel new "Todo card"
easel add a b c
```

and writes each version as a normal component:

```tsx
import { TodoCard } from "@/features/todo/TodoCard";

export default function A() {
  return <TodoCard title="Pay rent" priority="high" />;
}
```

They appear side by side. You click one and type "less padding". The agent, which was waiting on `easel wait`, gets your words with the design they are about, changes the file, and the canvas follows as it saves. Say which one you want, and it moves the code into your app.

Designs live in `.easel/`, which git ignores.

## What it does

- **Runs the real thing.** Your components, styles, fonts and icons, compiled from your working tree. Click a design and it is live: type, click, scroll.
- **Takes comments two ways.** A field under every design, and [Agentation](https://github.com/benjitaylor/agentation) for pointing at one element. They wait until you press Send, or go out as you write them if you switch that on. Change one it already had, or was done with, and it comes back to the agent.
- **Shows what changed.** A green dot on every design an agent touched since you last looked, and a button that takes you from one to the next.
- **Helps you choose.** Put two designs beside each other, both running, at the same size. Pick one, and the agent goes on with it.
- **Finds anything.** Command K searches every project, section and design.
- **Draws flows.** `easel flow "Sign in" login home` lays screens out with arrows. Agents say what goes after what, never a coordinate.
- **Shows everything you have.** `easel catalog src` puts every component on one canvas, each in several variations with made-up props that fit its types.
- **Plays videos and shows images.** `easel add --media ~/clips/*.mp4`.
- **Reads private services safely.** Designs can read an API of yours through `easel source`. The key stays in the macOS Keychain. No page, file or agent sees it, and it can only read.
- **Makes up the data.** API calls are answered from your OpenAPI file, or by what you write down, or by a server you run.

The whole feature, zoomed out. An agent laid out every screen and state of it:

![About a hundred screens of one feature: a day from morning to evening, then every question in every state](docs/day.webp)

Every component of the app, 3,366 variations on one canvas:

![Every component of an app on one canvas](docs/everything.webp)

![One of them up close: a button in its variants, sizes and with a long text](docs/variations.webp)

## How light it is

Every component of a large app on one canvas, 3,366 pictures at once, on a MacBook Pro (M5 Pro, 24 GB):

| Memory | |
|---|---|
| Everything together: the app, its web pages and the graphics chip | about 400 MB |
| of that, the app itself | 258 MB |
| of that, all 3,366 pictures | 56 MB |
| The same pictures in full, as sharp as a Retina display shows them | 9.6 GB |
| Highest while zooming hard, with more pictures being taken | 770 MB |
| With designs of a big app in use | 500 to 600 MB at rest. More while many are opened one after another, until you pause |
| The server, idle | 6 MB |

| Speed | |
|---|---|
| Making one frame while the canvas moves | 0.2 to 2 ms as a rule, of the 8.3 ms a 120 Hz display gives |
| Drawing it on the graphics chip | 1 to 6 ms |
| Processor, idle | under 1% |
| Every component compiled and pictured from nothing | 3,362 of 3,372 variations in under 5 minutes |
| 41 full screens pictured | 10 to 18 s |

Where that comes from:

- **A design is a picture until you click it.** Two run at most, besides one that plays a video. It opens in a few files that were built before, so a click takes about a fifth of a second. With View > Pictures Only none does.
- **Small pictures share a few big ones.** The app keeps every design at an eighth of its size, packed by height onto three sheets. Sharper ones are read from disk for what is on screen, and go when it is not.
- **The app draws the canvas itself**, with Metal, on a thread of its own. A frame only says where each picture goes.
- **One web page for everything that needs the web.** It lies over the canvas, see-through, with the design in use and the comments.
- **No Electron.** The app, the server and the command are written in [Blood](https://github.com/anomalyco/blood), with a little Objective-C.

## Install

You need macOS 26, Node 24 and Blood.

```bash
git clone https://github.com/theexperiencecompany/easel
cd easel && ./install.sh
```

That puts Easel in your Applications and the `easel` command on your path. It also gives your agents a skill, so saying "use Easel" is enough. Without skills, tell them to run `easel guide` inside your codebase. That is all they need to know.

## Your codebase

Easel learns about an app from one small folder in [`server/adapters/`](server/adapters): where its styles are, its import aliases, and the providers around it. The only one so far is for [GAIA](https://github.com/theexperiencecompany/gaia), the app Easel was made for. Yours needs React and Tailwind 4, and an adapter of about 80 lines.

It is an early tool made for our own work. It relies on private parts of WebKit, so a macOS update can break it.

## Under the hood

[CONTRACT.md](CONTRACT.md) describes the files, the server and what the parts say to each other.

| | |
|---|---|
| `app/` | The Mac app: window, tabs, sidebars, picture taking |
| `serve/` | The server |
| `cli/`, `core/` | The `easel` command, and what it shares with the server |
| `server/` | The compiler for designs, and the adapters |
| `canvas/` | The canvas |

MIT. Agentation is a dependency with [its own licence](https://github.com/benjitaylor/agentation/blob/main/LICENSE), which does not allow building a competing product.
