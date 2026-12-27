import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { CommentBox } from "./CommentBox.tsx";
import { FrameView } from "./FrameView.tsx";
import { isPlaying, playOrPause } from "./film.ts";
import type { Room } from "./native.ts";
import { type Camera, type Canvas, drawable, inView, layout, nearestFirst } from "./layout.ts";
import { onDesignMessage } from "./messages.ts";
import { agentation, agentationRoots, claim, onScreen, scrolls, showScene, tell } from "./surface.ts";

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
/** With the app out of sight this long, nothing runs but what plays. */
const HIDDEN_MS = 60_000;
/** While pictures are taken the canvas changes many times a second. The app hears of it this often. */
const TELL_MS = 350;
/** Above this a picture at the design's own size is not sharp any more. */
const SHARP_FROM = 1.25;

const BOX_GAP = 12;
const BOX_MARGIN = 16;

const ask = (project: string, frames: string[], sharp: boolean) => void fetch(`/api/projects/${project}/view`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames, sharp }) });

/**
 * One project's canvas. The app draws it and moves it: this page only says what is where.
 * It lies over the canvas, see-through, with the design in use and the comments on it.
 */
export function Board({ canvas, dataVersion, onRewrite }: { canvas: Canvas; dataVersion: number; onRewrite(): void }) {
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const [live, setLive] = useState<string[]>([]);
  // Hidden or not, it stays that way, whatever is clicked next.
  const [isOpen, setOpen] = useState(() => localStorage.getItem(FOLDED) === null);
  const openBox = (is: boolean) => {
    if (is) localStorage.removeItem(FOLDED);
    else localStorage.setItem(FOLDED, "1");
    setOpen(is);
  };
  const [warm, setWarm] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [camera, setCamera] = useState<(Camera & { turn: number }) | null>(null);
  // New pictures bring real heights. They move everything after them, so they count once what is in view is complete.
  // Parts that only work inside another component drop out at the same moment.
  const [known, setKnown] = useState({ pictures: canvas.pictures, failed: canvas.failed });
  const { sections, frames, links, pictures, failed, missing, stale, round } = canvas;
  const placed = useMemo(() => layout({ sections: drawable(sections, frames, known.failed), frames, ...(links && { links }), pictures: known.pictures }, measured), [sections, frames, links, known, measured]);
  const box = useRef<HTMLFormElement>(null);
  const clicked = useRef<string | null>(null);

  // Tells the app what is on the canvas. At once when the person did something, else gathered.
  const told = useRef({ at: 0, focused: null as string | null, placed });
  useLayoutEffect(() => {
    const isUrgent = told.current.focused !== focused || told.current.placed !== placed;
    const timer = setTimeout(() => {
      told.current = { at: performance.now(), focused, placed };
      showScene(tell(canvas, placed, focused, true));
    }, isUrgent ? 0 : Math.max(0, TELL_MS - (performance.now() - told.current.at)));
    return () => clearTimeout(timer);
    // Not for all of `canvas`: it also changes with comments, which the app does not draw.
  }, [placed, focused, frames, pictures, failed, missing]);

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

  useEffect(() => {
    // What stands still in the window would go along with the canvas, so it hides until that has stopped.
    const moving = (is: boolean) => { for (const root of [document.documentElement, ...document.querySelectorAll("agentation-toolbar")]) root.toggleAttribute("data-moving", is); };
    window.easelLeaves = () => moving(true);
    // At once: the app takes away how it slid the page as soon as the page has painted, and until React is done that would be the old place.
    window.easelRested = (at) => { moving(false); flushSync(() => setCamera(at)); };
    window.easelPicked = (name) => {
      setFocused(name);
      if (!name || window.easelPicturesOnly) return;
      clicked.current = name;
      setLive(withLive(name));
    };
    // The pointer rests on it, so a click may come. Loading takes a second, and by then it is over.
    window.easelNear = (name) => { if (!window.easelPicturesOnly) setWarm(name); };
    window.easelModeChanged = () => {
      if (!window.easelPicturesOnly) return;
      setLive([]);
      setWarm(null);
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

  // A comment is on one element, and a picture has none. So while commenting, the design under the pointer runs.
  useEffect(() => {
    if (!camera) return;
    let timer: ReturnType<typeof setTimeout>;
    const over = ({ clientX, clientY }: PointerEvent) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!agentation().isOn) return;
        const x = (clientX - camera.x) / camera.zoom, y = (clientY - camera.y) / camera.zoom;
        for (const [name, rect] of placed.frames) if (x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height) return setLive(withLive(name));
      }, WAKE_MS);
    };
    document.addEventListener("pointermove", over, true);
    return () => { clearTimeout(timer); document.removeEventListener("pointermove", over, true); };
  }, [camera, placed]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const change = () => {
      clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => {
        setLive((before) => before.filter(isPlaying));
        setWarm(null);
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
  // A video has nothing to load before it plays.
  const loaded = warm && !running.includes(warm) && placed.frames.has(warm) && !frames[warm]?.media ? [...running, warm].toSorted() : running;
  // The comment box goes under its design, but never off the window. Then the app hears where this page wants the mouse.
  useLayoutEffect(() => {
    if (!camera) return;
    const put = () => {
      const rect = focused ? placed.frames.get(focused) : undefined;
      if (box.current && rect) {
        const at = onScreen(rect, camera);
        const { offsetWidth: width, offsetHeight: height } = box.current;
        const x = Math.min(Math.max(at.x + (at.width - width) / 2, BOX_MARGIN), innerWidth - width - BOX_MARGIN);
        const y = Math.min(Math.max(at.y + at.height + BOX_GAP, BOX_MARGIN), innerHeight - height - BOX_MARGIN);
        box.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        // Its design is out of sight, so it would belong to nothing one can see.
        box.current.style.visibility = at.x > innerWidth || at.y > innerHeight || at.x + at.width < 0 || at.y + at.height < 0 ? "hidden" : "";
      }
    };
    put();
    const report = () => {
      const { boxes, marks, isOn } = agentation();
      const own = box.current?.style.visibility === "hidden" ? undefined : box.current?.getBoundingClientRect();
      claim(running.flatMap((name) => placed.frames.get(name) ?? []), [...boxes, ...(own ? [own] : [])], isOn, running.length > 0 || own !== undefined || marks || isOn);
    };
    report();
    // Agentation moves its markers when the page scrolls, and to it this is a scroll.
    document.dispatchEvent(new Event("scroll"));
    let soon: ReturnType<typeof setTimeout>;
    const later = () => { clearTimeout(soon); soon = setTimeout(report, 60); };
    const changes = new MutationObserver(later);
    for (const root of [document.body, ...agentationRoots()]) changes.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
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
    setFocused(name);
    if (typing) box.current?.querySelector<HTMLTextAreaElement>(".new textarea")?.focus({ preventScroll: true });
  }, []);

  if (placed.frames.size === 0) return <p className="empty">Nothing here yet. Designs appear as the agent adds them.</p>;
  return (
    <>
      <div className="world" style={camera ? { transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`, "--zoom": camera.zoom } as CSSProperties : { display: "none" }}>
        {/* In name order, because moving an iframe in the page reloads it. */}
        {loaded.map((name) => {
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
              waits={!running.includes(name)}
              roomy={rect.width * (camera?.zoom ?? 1) > ROOMY}
              onFocus={focusOn}
              attach={attach}
            />
          );
        })}
      </div>
      {/* The app watches this one move, which it does in the very frame the page shows itself in the new place. */}
      <i className="turn" style={{ transform: `translateX(${camera?.turn ?? 0}px)` }} />
      {focused && placed.frames.has(focused) && <CommentBox key={focused} project={canvas.id} frame={focused} label={frames[focused]?.label ?? focused} comments={canvas.comments} box={box} isOpen={isOpen} onOpen={openBox} onRewrite={onRewrite} onClose={() => setFocused(null)} />}
    </>
  );
}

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
