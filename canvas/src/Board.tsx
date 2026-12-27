import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommentBox } from "./CommentBox.tsx";
import { cameraMoved } from "./FrameMeter.tsx";
import { isPlaying } from "./film.ts";
import { FrameView } from "./FrameView.tsx";
import { type Camera, type Canvas, type Placed, type Section, type View, fit, inView, layout, nearestFirst } from "./layout.ts";
import { onDesignMessage } from "./messages.ts";
import { frameAt, onScreen, Painter, type Scene } from "./painter.ts";
import { stress } from "./stress.ts";
import { needsSharp } from "./pictures.ts";
import { useCamera } from "./useCamera.ts";

const COVER_PADDING = 48;
/** On the home page a design takes at least this share of the width. When all of them would be smaller, only the first ones are shown, this wide. */
const COVER_LEAST = 0.1;
const COVER_SHARE = 0.24;
/** The design in use, and the one before it so going back is instant. The rest are pictures: they look the same and cost nothing. */
const KEEP_LIVE = 2;
/** A design starts once the pointer has rested on it. Starting takes a moment, and must never happen while the canvas moves. */
const REST_MS = 160;
/** Nor right after: whoever just zoomed will likely zoom on. */
const AFTER_MOVE_MS = 450;
/** Small designs are looked at, not used. */
const LIVE_ZOOM = 0.35;
const MOST_WANTED = 400;
/** With the app out of sight this long, nothing runs but what plays. */
const HIDDEN_MS = 60_000;

const BOX_GAP = 12;
const BOX_MARGIN = 16;

const ask = (project: string, frames: string[], sharp: boolean) => void fetch(`/api/projects/${project}/view`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames, sharp }) });

/** Leaves out components that were put on the canvas by the catalogue and cannot be drawn on their own. Designs always stay: their error is news. */
function drawable(sections: Section[], frames: Canvas["frames"], failed: Canvas["failed"]): Section[] {
  return sections.flatMap((section) => {
    const columns = section.columns.map((column) => column.filter((name) => !(failed[name] && frames[name]?.made))).filter((column) => column.length > 0);
    return columns.length > 0 ? [{ ...section, columns }] : [];
  });
}

/** All of it while its designs can be told apart, else the first of them, at a size where they can. */
function coverCamera({ bounds, frames }: Placed, view: View): Camera {
  const whole = fit(bounds, view, COVER_PADDING);
  const widths = [...frames.values()].map(({ width }) => width).sort((a, b) => a - b);
  const usual = widths[widths.length >> 1] ?? view.width;
  if ((usual * whole.zoom) / view.width > COVER_LEAST) return whole;
  const zoom = Math.min(1, (view.width * COVER_SHARE) / usual);
  return { zoom, x: COVER_PADDING - bounds.x * zoom, y: COVER_PADDING - bounds.y * zoom };
}

/** One project's canvas: a painted surface with the few running designs laid over it. */
export function Board({ canvas, cover, dataVersion }: { canvas: Canvas; cover: boolean; dataVersion: number }) {
  const view = useRef<HTMLDivElement>(null);
  const layers = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const painter = useRef<Painter | null>(null);
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const [live, setLive] = useState<string[]>([]);
  const [focused, setFocused] = useState<string | null>(null);
  // New pictures bring real heights. They move everything after them, so they count once what is in view is complete.
  // Parts that only work inside another component drop out at the same moment.
  const [known, setKnown] = useState({ pictures: canvas.pictures, failed: canvas.failed });
  const { sections, frames, links } = canvas;
  const placed = useMemo(() => layout({ sections: drawable(sections, frames, known.failed), frames, ...(links && { links }), pictures: known.pictures }, measured), [sections, frames, links, known, measured]);
  const scene = useRef<Scene>({ canvas, placed, focused, labels: !cover });
  scene.current = { canvas, placed, focused, labels: !cover };

  const viewSize = () => ({ width: view.current?.clientWidth ?? 0, height: view.current?.clientHeight ?? 0 });
  const asked = useRef(false);
  const box = useRef<HTMLFormElement>(null);
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const follow = useCallback((camera: Camera) => {
    const rect = scene.current.focused && scene.current.placed.frames.get(scene.current.focused);
    if (!box.current || !rect) return;
    // Under the design, but never off the window.
    const at = onScreen(rect, camera);
    const { width, height } = viewSize();
    const x = Math.min(Math.max(at.x + (at.width - box.current.offsetWidth) / 2, BOX_MARGIN), width - box.current.offsetWidth - BOX_MARGIN);
    const y = Math.min(Math.max(at.y + at.height + BOX_GAP, BOX_MARGIN), height - box.current.offsetHeight - BOX_MARGIN);
    box.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, []);
  const movedAt = useRef(0);
  const pointer = useRef({ x: -1, y: -1 });
  const move = useCallback((camera: Camera) => {
    clearTimeout(resting.current);
    movedAt.current = performance.now();
    // Pictures wait while the canvas moves: the whole machine is there for that.
    if (asked.current) ask(scene.current.canvas.id, [], false);
    asked.current = false;
    cameraMoved();
    painter.current?.move();
    follow(camera);
  }, [follow]);
  const wake = useCallback((name: string) => setLive((before) => (before[0] === name ? before : [name, ...before.filter((other) => other !== name)].filter((each, index) => index < KEEP_LIVE || isPlaying(each)))), []);
  const focusOn = useCallback((name: string, typing: boolean) => {
    setFocused(name);
    if (typing) box.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, []);

  const settle = useCallback((camera: Camera) => {
    if (cover) return;
    const { canvas: current, placed: at } = scene.current;
    const { pictures, failed } = current;
    const visible = inView(at.frames, camera, viewSize());
    const sharp = needsSharp(camera.zoom * devicePixelRatio);
    const blurred = sharp ? visible.filter((name) => pictures[name]?.sharp === false && !current.stale.includes(name)) : [];
    // What is on screen first, then everything else, nearest first, so it is there before anyone scrolls to it.
    const wanted = nearestFirst(current.stale, at.frames, camera, viewSize()).slice(0, MOST_WANTED);
    if (blurred.length > 0) ask(current.id, blurred, true);
    else if (wanted.length > 0 || asked.current) ask(current.id, wanted, false);
    asked.current = blurred.length > 0 || wanted.length > 0;
    const seen = new Set(visible);
    if (!wanted.some((name) => seen.has(name))) setKnown((before) => (before.pictures === pictures && before.failed === failed ? before : { pictures, failed }));
  }, [cover]);

  const { camera, attachFrame, show, move: moveCamera } = useCamera({
    view, world, saveAs: cover ? null : canvas.id, focused,
    onMove: move, onSettle: settle, onUnfocus: () => setFocused(null),
    onPick: (x, y) => {
      const name = frameAt(scene.current.placed, camera.current, x, y);
      setFocused(name);
      if (name) wake(name);
    },
    hasMarkers: () => scene.current.canvas.comments.some(({ element, state }) => element !== null && state !== "done"),
    sees: (camera) => inView(scene.current.placed.frames, camera, viewSize()).length > 0,
    bounds: () => scene.current.placed.bounds, frameRect: (name) => scene.current.placed.frames.get(name),
  });

  useLayoutEffect(() => {
    if (!layers.current) return;
    const announceCover = () => {
      if (cover && painter.current?.busy) return void setTimeout(announceCover, 30);
      if (cover) parent.postMessage({ easel: true, frame: "cover", type: "ready" }, location.origin);
    };
    const made = new Painter(layers.current, { scene: () => scene.current, camera: () => camera.current, view: viewSize });
    painter.current = made;
    if (cover) camera.current = coverCamera(scene.current.placed, viewSize());
    made.move();
    announceCover();
    return () => {
      made.close();
      painter.current = null;
    };
  }, [cover, camera]);

  // When the layout changes, what the person is looking at stays where it is.
  const before = useRef(placed);
  useLayoutEffect(() => {
    const [middle] = inView(before.current.frames, camera.current, viewSize());
    const from = middle && before.current.frames.get(middle);
    const to = middle && placed.frames.get(middle);
    before.current = placed;
    if (!from || !to || cover || (from.x === to.x && from.y === to.y)) return;
    const { x, y, zoom } = camera.current;
    camera.current = { zoom, x: x + (from.x - to.x) * zoom, y: y + (from.y - to.y) * zoom };
    if (world.current) world.current.style.transform = `translate(${camera.current.x}px, ${camera.current.y}px) scale(${zoom})`;
  }, [placed, camera, cover]);
  useLayoutEffect(() => {
    painter.current?.refresh();
    follow(camera.current);
  }, [canvas, placed, focused, follow, camera]);
  useEffect(() => {
    if (cover) return;
    window.easelGo = (title) => {
      const box = scene.current.placed.boxes.find((candidate) => candidate.title === title);
      if (box) show(box);
    };
    window.easelStress = (only?: string) => void stress({ bounds: scene.current.placed.bounds, view: viewSize(), move: moveCamera, forget: () => painter.current?.forget(), isBusy: () => painter.current?.busy === true, takeLongest: () => painter.current?.takeLongest() ?? 0 }, only);
  }, [cover, show, moveCamera]);

  // Frames move when one is added or grows, so what is near can change without the camera moving.
  useEffect(() => { if (!cover) settle(camera.current); }, [placed, settle, camera, cover]);
  // The server is through with what was asked for, or a save made pictures old.
  useEffect(() => { if (!cover) settle(camera.current); }, [canvas.round, settle, camera, cover]);

  useEffect(() => onDesignMessage((message) => {
    if (message.type === "size") setMeasured((before) => (before[message.frame] === message.height ? before : { ...before, [message.frame]: message.height }));
  }), []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const change = () => {
      clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => setLive((before) => before.filter(isPlaying)), HIDDEN_MS);
      else settle(camera.current);
    };
    document.addEventListener("visibilitychange", change);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", change); };
  }, [settle, camera]);

  // A picture comes alive when the pointer rests on it, so it is running by the time it is used.
  const hover = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const name = frameAt(placed, camera.current, clientX, clientY);
    if (view.current) view.current.style.cursor = name ? "pointer" : "";
    // The browser also says so when the canvas moved under a pointer that did not.
    if (pointer.current.x === clientX && pointer.current.y === clientY) return;
    pointer.current = { x: clientX, y: clientY };
    clearTimeout(resting.current);
    if (name && camera.current.zoom >= LIVE_ZOOM && performance.now() - movedAt.current > AFTER_MOVE_MS) resting.current = setTimeout(() => wake(name), REST_MS);
  };

  if (placed.frames.size === 0) return <p className="empty">Nothing here yet. Designs appear as the agent adds them.</p>;
  return (
    <div ref={view} className="view" onPointerMove={hover}>
      <div ref={layers} className="layers" />
      <div ref={world} className="world">
        {/* In name order, because moving an iframe in the page reloads it. */}
        {live.filter((name) => placed.frames.has(name)).toSorted().map((name) => {
          const rect = placed.frames.get(name);
          return rect && (
            <FrameView
              key={name}
              project={canvas.id}
              name={name}
              theme={canvas.frames[name]?.theme ?? "dark"}
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              hasPicture={canvas.pictures[name] !== undefined}
              dataVersion={dataVersion}
              onFocus={focusOn}
              attach={attachFrame}
            />
          );
        })}
      </div>
      {focused && placed.frames.has(focused) && !cover && <CommentBox key={focused} project={canvas.id} frame={focused} label={canvas.frames[focused]?.label ?? focused} comments={canvas.comments} box={box} onClose={() => setFocused(null)} />}
    </div>
  );
}
