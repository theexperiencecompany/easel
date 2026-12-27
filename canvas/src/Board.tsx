import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { CommentBox } from "./CommentBox.tsx";
import { Compare } from "./Compare.tsx";
import { FrameView } from "./FrameView.tsx";
import { Status } from "./Status.tsx";
import { type Agent, change, count, pick, pickOf, stageOf } from "./comments.ts";
import { isPlaying, playOrPause } from "./film.ts";
import type { Room } from "./native.ts";
import { type Camera, type Canvas, type Comment, drawable, inView, layout, nearestFirst } from "./layout.ts";
import { onDesignMessage } from "./messages.ts";
import { lookedAt, useNews } from "./news.ts";
import { agentation, agentationRoots, claim, claimAll, goTo, onScreen, scrolls, showFocus, showScene, tell } from "./surface.ts";

/** The design in use, and the one before it so going back is instant. The rest are pictures: they look the same and cost nothing. */
const KEEP_LIVE = 2;
const FOLDED = "easel-comments-hidden";
const WAKE_MS = 80;
/** A design nobody uses any more is a picture again after this. It takes a hundred megabytes. */
const LEFT_MS = 3 * 60_000;
/** Points on screen that a design needs for a spinner with words. */
const ROOMY = 170;

/** The designs that run, once this one does too. */
const withLive = (name: string) => (before: string[]) => (before[0] === name ? before : [name, ...before.filter((other) => other !== name)].filter((each, index) => index < KEEP_LIVE || isPlaying(each)));
const MOST_WANTED = 400;
/** Designs the compiler gets ready for at a time, and how long that holds: it goes to sleep a minute after it was last needed. */
const MOST_NEAR = 12;
const READY_MS = 45_000;
/** What this page draws for itself, over the canvas. */
const OWN = "[data-feedback-toolbar], agentation-toolbar";
/** With the app out of sight this long, nothing runs but what plays. */
const HIDDEN_MS = 60_000;
/** While pictures are taken the canvas changes many times a second. The app hears of it this often. */
const TELL_MS = 350;
/** The app hears this soon where the page wants the mouse. */
const CLAIM_MS = 8;
/** Above this a picture at the design's own size is not sharp any more. */
const SHARP_FROM = 1.25;

const BOX_GAP = 12;
const BOX_MARGIN = 16;

const ask = (project: string, frames: string[], sharp: boolean) => void fetch(`/api/projects/${project}/view`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames, sharp }) });

/**
 * One project's canvas. The app draws it and moves it: this page only says what is where.
 * It lies over the canvas, see-through, with the design in use and the comments on it.
 */
type Props = { canvas: Canvas; dataVersion: number; agent: Agent; thread: number | null; onThread(n: number | null): void; onRewrite(): void; note: string | null; onGo(comment: Comment): void };

export function Board({ canvas, dataVersion, agent, thread, onThread, onRewrite, note, onGo }: Props) {
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const [live, setLive] = useState<string[]>([]);
  // Hidden or not, it stays that way, whatever is clicked next.
  const [isOpen, setOpen] = useState(() => localStorage.getItem(FOLDED) === null);
  const openBox = (is: boolean) => {
    if (is) localStorage.removeItem(FOLDED);
    else localStorage.setItem(FOLDED, "1");
    setOpen(is);
  };
  const [focused, setFocused] = useState<string | null>(null);
  const [camera, setCamera] = useState<(Camera & { turn: number }) | null>(null);
  // New pictures bring real heights. They move everything after them, so they count once what is in view is complete.
  // Parts that only work inside another component drop out at the same moment.
  const [known, setKnown] = useState({ pictures: canvas.pictures, failed: canvas.failed });
  const { sections, frames, links, pictures, failed, missing, stale, round } = canvas;
  const placed = useMemo(() => layout({ sections: drawable(sections, frames, known.failed), frames, ...(links && { links }), pictures: known.pictures }, measured), [sections, frames, links, known, measured]);
  const box = useRef<HTMLFormElement>(null);
  const clicked = useRef<string | null>(null);

  const { news, see } = useNews(canvas, placed.frames, camera);
  useEffect(() => { if (focused) see([focused]); }, [focused]);
  const last = useRef("");
  const goToNews = () => {
    const names = [...placed.frames.keys()].filter((name) => news.includes(name));
    const next = names.find((name) => [...placed.frames.keys()].indexOf(name) > [...placed.frames.keys()].indexOf(last.current)) ?? names[0];
    if (next === undefined) return;
    last.current = next;
    goTo(next);
  };

  /** One that waits for the other to be clicked, and then both. */
  const [first, setFirst] = useState<string | null>(null);
  const [pair, setPair] = useState<[string, string] | null>(null);
  const waits = useRef(first);
  waits.current = first;
  /** Whether a click was meant for the comparison. */
  const compares = useRef((name: string | null) => {
    const one = waits.current;
    if (one === null) return false;
    setFirst(null);
    if (name === null || name === one) return false;
    setLive([]);
    setPair([one, name]);
    return true;
  });
  useEffect(() => {
    if (first === null) return;
    const press = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setFirst(null);
    };
    addEventListener("keydown", press, true);
    return () => removeEventListener("keydown", press, true);
  }, [first]);
  const closePair = useCallback(() => setPair(null), []);

  // Tells the app what is on the canvas. At once when the person did something, else gathered.
  const marks = `${canvas.comments.map((comment) => `${comment.frame} ${stageOf(comment)} ${comment.pick}`).join()} ${news.join()}`;
  const told = useRef({ at: 0, placed, marks });
  const chosen = useRef(focused);
  useLayoutEffect(() => {
    chosen.current = focused;
    showFocus(focused);
  }, [focused]);
  useLayoutEffect(() => {
    const isUrgent = told.current.placed !== placed || told.current.marks !== marks;
    const timer = setTimeout(() => {
      told.current = { at: performance.now(), placed, marks };
      showScene(tell(canvas, placed, chosen.current, true, news));
    }, isUrgent ? 0 : Math.max(0, TELL_MS - (performance.now() - told.current.at)));
    return () => clearTimeout(timer);
    // Not for all of `canvas`: of the comments the app only draws where they are.
  }, [placed, frames, pictures, failed, missing, marks]);

  // What is on screen first, then everything else, nearest first, so it is there before anyone scrolls to it.
  const asked = useRef(false);
  useEffect(() => {
    if (!camera) return;
    const view = { width: innerWidth, height: innerHeight };
    const visible = inView(placed.frames, camera, view);
    const blurred = camera.zoom * devicePixelRatio > SHARP_FROM ? visible.filter((name) => pictures[name]?.sharp === false && !stale.includes(name)) : [];
    const wanted = nearestFirst(stale, placed.frames, camera, view).slice(0, MOST_WANTED);
    if (blurred.length > 0) ask(canvas.id, blurred, true);
    else if (wanted.length > 0 || asked.current) ask(canvas.id, wanted, false);
    asked.current = blurred.length > 0 || wanted.length > 0;
    const seen = new Set(visible);
    if (!wanted.some((name) => seen.has(name))) setKnown((before) => (before.pictures === pictures && before.failed === failed ? before : { pictures, failed }));
    // Not for each picture that comes: `round` says when it is time to ask again.
  }, [camera, placed, round, canvas.id]);

  // Whatever lies before them may be clicked next, so the compiler gets ready for it.
  const readied = useRef({ names: "", at: -Infinity });
  useEffect(() => {
    if (!camera) return;
    const near = lookedAt(inView(placed.frames, camera, { width: innerWidth, height: innerHeight }), placed.frames, camera, { width: innerWidth, height: innerHeight }).slice(0, MOST_NEAR);
    const names = near.join();
    if (near.length === 0 || (names === readied.current.names && performance.now() - readied.current.at < READY_MS)) return;
    readied.current = { names, at: performance.now() };
    void fetch(`/api/projects/${canvas.id}/near`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames: near }) });
    // Only when the canvas came to rest.
  }, [camera]);

  useEffect(() => {
    // What stands still in the window would go along with the canvas, so it hides until that has stopped.
    const moving = (is: boolean) => { for (const root of [document.documentElement, ...document.querySelectorAll("agentation-toolbar")]) root.toggleAttribute("data-moving", is); };
    window.easelLeaves = () => moving(true);
    // At once: the app takes away how it slid the page as soon as the page has painted, and until React is done that would be the old place.
    window.easelRested = (at) => { moving(false); flushSync(() => setCamera(at)); };
    window.easelPicked = (name) => {
      if (compares.current(name)) return true;
      setFocused(name);
      if (name && !window.easelPicturesOnly) {
        clicked.current = name;
        setLive(withLive(name));
      }
      // For a design that was chosen already nothing changes, so its field is not focused by itself.
      box.current?.querySelector<HTMLTextAreaElement>(".new textarea")?.focus({ preventScroll: true });
      return name !== null && localStorage.getItem(FOLDED) === null;
    };
    window.easelModeChanged = () => {
      if (window.easelPicturesOnly) setLive([]);
    };
  }, []);

  useEffect(() => onDesignMessage((message) => {
    if (message.type === "size") setMeasured((before) => (before[message.frame] === message.height ? before : { ...before, [message.frame]: message.height }));
    // The click that started a video was meant to play it.
    if (message.type === "ready" && clicked.current === message.frame) {
      clicked.current = null;
      if (canvas.frames[message.frame]?.media) playOrPause(message.frame);
    }
  }), [canvas]);

  useEffect(() => {
    if (!camera) return;
    const designAt = ({ clientX, clientY }: MouseEvent) => {
      const x = (clientX - camera.x) / camera.zoom, y = (clientY - camera.y) / camera.zoom;
      for (const [name, rect] of placed.frames) if (x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height) return name;
    };
    // A comment is on one element, and a picture has none. So while commenting, the design under the pointer runs.
    let timer: ReturnType<typeof setTimeout>;
    const over = (event: PointerEvent) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const name = agentation().isOn && designAt(event);
        if (name) setLive(withLive(name));
      }, WAKE_MS);
    };
    // A design that is loading, also anew, lets a click through to this page. It is meant for that design all the same.
    const through = (event: MouseEvent) => {
      const isOurs = event.composedPath().some((each) => each instanceof Element && each.matches(OWN));
      const name = isOurs || agentation().isOn ? undefined : designAt(event);
      if (name) window.easelPicked?.(name);
    };
    document.addEventListener("pointermove", over, true);
    document.addEventListener("click", through);
    return () => { clearTimeout(timer); document.removeEventListener("pointermove", over, true); document.removeEventListener("click", through); };
  }, [camera, placed]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const change = () => {
      clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => {
        setLive((before) => before.filter(isPlaying));
      }, HIDDEN_MS);
    };
    document.addEventListener("visibilitychange", change);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", change); };
  }, []);

  const usedAt = useRef(0);
  useEffect(() => {
    if (focused || live.length === 0) return;
    usedAt.current = Date.now();
    const timer = setInterval(() => { if (Date.now() - usedAt.current > LEFT_MS) setLive((before) => (before.every(isPlaying) ? before : before.filter(isPlaying))); }, LEFT_MS / 12);
    return () => clearInterval(timer);
  }, [focused, live]);

  const running = live.filter((name) => placed.frames.has(name)).toSorted();
  // The comment box goes under its design, but never off the window. Then the app hears where this page wants the mouse.
  useLayoutEffect(() => {
    if (!camera) return;
    const put = () => {
      const rect = focused ? placed.frames.get(focused) : undefined;
      if (box.current && rect) {
        const at = onScreen(rect, camera);
        const { offsetWidth: width, offsetHeight: height } = box.current;
        const x = Math.min(Math.max(at.x + (at.width - width) / 2, covered("left") + BOX_MARGIN), innerWidth - width - BOX_MARGIN);
        const y = Math.min(Math.max(at.y + at.height + BOX_GAP, covered("top") + BOX_MARGIN), innerHeight - height - BOX_MARGIN);
        box.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        // Its design is out of sight, so it would belong to nothing one can see.
        box.current.style.visibility = at.x > innerWidth || at.y > innerHeight || at.x + at.width < 0 || at.y + at.height < 0 ? "hidden" : "";
      }
    };
    put();
    const report = () => {
      if (pair) return claimAll();
      const { boxes, marks, isOn } = agentation();
      const own = box.current?.style.visibility === "hidden" ? undefined : box.current?.getBoundingClientRect();
      claim(running.flatMap((name) => placed.frames.get(name) ?? []), [...boxes, ...(own ? [own] : [])], isOn, running.length > 0 || own !== undefined || marks || isOn);
    };
    report();
    // Agentation moves its markers when the page scrolls, and to it this is a scroll.
    document.dispatchEvent(new Event("scroll"));
    // Within a frame, also while things keep changing: what opened can be clicked at once.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const later = () => { soon ??= setTimeout(() => { soon = undefined; report(); }, CLAIM_MS); };
    const changes = new MutationObserver(later);
    for (const root of [document.body, ...agentationRoots()]) changes.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style"] });
    addEventListener("resize", later);
    // It grows with what is typed and said, and must not grow out of the window.
    const grows = new ResizeObserver(() => { put(); report(); });
    if (box.current) grows.observe(box.current);
    return () => { clearTimeout(soon); changes.disconnect(); grows.disconnect(); removeEventListener("resize", later); };
  });

  // Inside a design in use, the app wants to know when it is something that scrolls.
  const attach = useCallback((frame: HTMLIFrameElement) => {
    const inside = frame.contentWindow;
    if (!inside) return () => {};
    let was = "0,0,0,0", under: Element | null = null;
    const say = (room: Room) => { if (String(room) !== was) { was = String(room); scrolls(room); } };
    const look = ({ target }: Event) => {
      usedAt.current = Date.now();
      say(roomOf((under = target as Element | null)));
    };
    // What is left of the way changes as it scrolls, without the pointer moving.
    const scrolled = () => say(roomOf(under));
    const leave = () => { under = null; say(NO_ROOM); };
    const press = ({ key }: KeyboardEvent) => { if (key === "Escape") setFocused(null); };
    inside.addEventListener("pointermove", look, { passive: true });
    inside.document.documentElement.addEventListener("pointerleave", leave);
    inside.addEventListener("scroll", scrolled, { passive: true, capture: true });
    inside.addEventListener("keydown", press);
    return () => { leave(); inside.removeEventListener("pointermove", look); inside.removeEventListener("scroll", scrolled, true); inside.removeEventListener("keydown", press); };
  }, []);
  const focusOn = useCallback((name: string, typing: boolean) => {
    if (compares.current(name)) return;
    setFocused(name);
    if (typing) box.current?.querySelector<HTMLTextAreaElement>(".new textarea")?.focus({ preventScroll: true });
  }, []);

  const beside = focused ? canvas.sections.find(({ columns }) => columns.some((column) => column.includes(focused)))?.columns.flat() ?? [] : [];
  const status = <Status canvas={canvas} agent={agent} note={first ? "Click the design to compare it with, or press Esc" : note} onGo={onGo} news={news} onNext={goToNews} onSeen={() => see(news)} />;
  if (placed.frames.size === 0) return <>{status}<p className="empty">Nothing here yet. Designs appear as the agent adds them.</p></>;
  if (pair) {
    const pickIn = (name: string) => {
      const picked = pickOf(canvas.comments, name);
      void (picked ? change(canvas.id, picked.n, "remove") : pick(canvas.id, name));
    };
    return <Compare canvas={canvas} frames={placed.frames} pair={pair} isPicked={(name) => pickOf(canvas.comments, name) !== undefined} onPick={pickIn} onClose={closePair} />;
  }
  return (
    <>
      {status}
      <div className="world" style={camera ? { transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`, "--zoom": camera.zoom } as CSSProperties : { display: "none" }}>
        {/* In name order, because moving an iframe in the page reloads it. */}
        {running.map((name) => {
          const rect = placed.frames.get(name);
          return rect && (
            <FrameView
              key={name}
              project={canvas.id}
              name={name}
              theme={frames[name]?.theme ?? "dark"}
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              hasPicture={pictures[name] !== undefined}
              dataVersion={dataVersion}
              isStale={stale.includes(name)}
              roomy={rect.width * (camera?.zoom ?? 1) > ROOMY}
              onFocus={focusOn}
              attach={attach}
            />
          );
        })}
      </div>
      {/* The app watches this one move, which it does in the very frame the page shows itself in the new place. */}
      <i className="turn" style={{ transform: `translateX(${camera?.turn ?? 0}px)` }} />
      {focused && placed.frames.has(focused) && <CommentBox key={focused} project={canvas.id} frame={focused} label={frames[focused]?.label ?? focused} comments={canvas.comments} agent={agent} thread={thread} onThread={onThread} box={box} isOpen={isOpen} onOpen={openBox} onRewrite={onRewrite} onClose={() => setFocused(null)} hasOthers={beside.length > 1} auto={canvas.auto} held={count(canvas.comments, "draft")} onCompare={() => setFirst(first === null ? focused : null)} />}
    </>
  );
}

/** How much of the page lies under the app's sidebar or toolbar. */
const covered = (side: "left" | "top") => Number.parseFloat(document.documentElement.style.getPropertyValue(`--covered-${side}`)) || 0;

const NO_ROOM: Room = [0, 0, 0, 0];

/** How far this and what it lies in can still scroll: up, left, down and right. */
function roomOf(from: Element | null): Room {
  const room: Room = [0, 0, 0, 0];
  for (let element = from; element; element = element.parentElement) {
    const down = element.scrollHeight - element.clientHeight, right = element.scrollWidth - element.clientWidth;
    if (down <= 1 && right <= 1) continue;
    const isPage = element === element.ownerDocument.scrollingElement, style = element.ownerDocument.defaultView?.getComputedStyle(element);
    const moves = (overflow: string | undefined) => /auto|scroll/.test(overflow ?? "") || (isPage && overflow !== "hidden");
    if (down > 1 && moves(style?.overflowY)) { room[0] = Math.max(room[0], element.scrollTop); room[2] = Math.max(room[2], down - element.scrollTop); }
    if (right > 1 && moves(style?.overflowX)) { room[1] = Math.max(room[1], element.scrollLeft); room[3] = Math.max(room[3], right - element.scrollLeft); }
  }
  return room.map(Math.floor) as Room;
}
