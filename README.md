<img src="docs/icon.png" width="112" alt="">

# Easel

A canvas on your Mac where coding agents design with your app's real components. You look, try and comment. They fix.

![A sign-in flow on the canvas: real screens of an app, joined by arrows that say what leads where](docs/flow.webp)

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

- **Runs the real thing.** Your components, styles, fonts and icons, compiled from your working tree. Rest the pointer on a design and it is live: type, click, scroll.
- **Takes comments two ways.** A field under every design, and [Agentation](https://github.com/benjitaylor/agentation) for pointing at one element. Both reach the agent at once.
- **Draws flows.** `easel flow "Sign in" login home` lays screens out with arrows. Agents say what goes after what, never a coordinate.
- **Shows everything you have.** `easel catalog src` puts every component on one canvas, each in several variations with made-up props that fit its types.
- **Plays videos and shows images.** `easel add --media ~/clips/*.mp4`.
- **Reads private services safely.** Designs can read an API of yours through `easel source`. The key stays in the macOS Keychain. No page, file or agent sees it, and it can only read.
- **Makes up the data.** API calls are answered from your OpenAPI file, or by what you write down, or by a server you run.

![Every component of an app on one canvas](docs/everything.webp)

![One of them up close: a button in its variants, sizes and with a long text](docs/variations.webp)

## How fast

Measured on a MacBook Pro (M5 Pro, 24 GB) at 120 Hz, in the real app, with every component of a large app on the canvas: 3,317 pictures at once.

| | |
|---|---|
| Making one picture of the canvas while it moves, even while thousands of pictures load | 0.2 to 2.1 ms, and at most 2.9 ms on the graphics chip |
| The app, idle | 0% of a processor |
| Every component compiled and pictured from nothing | 3,362 of 3,372 variations in under 5 minutes |
| 41 full screens pictured | 10 to 18 s |
| The app with all of it open, without its web pages | about 290 to 340 MB |
| The server, idle | 6 MB |

The app, the server and the command are written in [Blood](https://github.com/anomalyco/blood). The app draws the canvas itself, with Metal, on a thread of its own: pictures lie on shared sheets on the graphics chip, and a frame only says where each goes. One see-through web page lies over it for whatever needs the web, which is the design in use and the comments. Nothing runs until you click it, and with View > Pictures Only nothing does at all.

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
