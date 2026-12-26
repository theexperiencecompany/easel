import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommentBox } from "./CommentBox.tsx";
import { FrameView } from "./FrameView.tsx";
import { type Camera, type Canvas, chooseLive, fit, inView, layout } from "./layout.ts";
import { onDesignMessage } from "./messages.ts";
import { frameAt, missingNote, onScreen, Painter, type Scene } from "./painter.ts";
import { useCamera } from "./useCamera.ts";

const COVER_PADDING = 48;
/** A few designs keep running after they stop being near, so going back and forth does not restart them. */
const KEEP_LIVE = 3;
/** With the app out of sight this long, nothing runs. */
const HIDDEN_MS = 60_000;

const BOX_GAP = 12;
const BOX_MARGIN = 16;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((name, index) => name === b[index]);

/** One project's canvas: a painted surface with the few running designs laid over it. */
export function Board({ canvas, cover, dataVersion }: { canvas: Canvas; cover: boolean; dataVersion: number }) {
  const view = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const painter = useRef<Painter | null>(null);
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const [live, setLive] = useState<string[]>([]);
  const [focused, setFocused] = useState<string | null>(null);
  const placed = useMemo(() => layout(canvas, measured), [canvas, measured]);
  const scene = useRef<Scene>({ canvas, placed, focused, labels: !cover });
  scene.current = { canvas, placed, focused, labels: !cover };

  const viewSize = () => ({ width: view.current?.clientWidth ?? 0, height: view.current?.clientHeight ?? 0 });
  const asked = useRef(false);
  const box = useRef<HTMLFormElement>(null);
  const paint = useCallback((camera: Camera) => {
    painter.current?.draw(scene.current, camera);
    const rect = scene.current.focused && scene.current.placed.frames.get(scene.current.focused);
    if (!box.current || !rect) return;
    // Under the design, but never off the window.
    const at = onScreen(rect, camera);
    const { width, height } = viewSize();
    const x = Math.min(Math.max(at.x + (at.width - box.current.offsetWidth) / 2, BOX_MARGIN), width - box.current.offsetWidth - BOX_MARGIN);
    const y = Math.min(Math.max(at.y + at.height + BOX_GAP, BOX_MARGIN), height - box.current.offsetHeight - BOX_MARGIN);
    box.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, []);
  const focusOn = useCallback((name: string, typing: boolean) => {
    setFocused(name);
    if (typing) box.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, []);

  const settle = useCallback((camera: Camera) => {
    painter.current?.dropWaiting();
    paint(camera);
    if (cover) return;
    const visible = inView(scene.current.placed.frames, camera, viewSize());
    const old = new Set(scene.current.canvas.stale);
    const wanted = visible.filter((name) => old.has(name));
    // Pictures are only taken of what someone is looking at, however many designs there are.
    if (wanted.length > 0 || asked.current) void fetch(`/api/projects/${scene.current.canvas.id}/view`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames: wanted }) });
    asked.current = wanted.length > 0;
    const near = chooseLive(visible, camera);
    setLive((before) => {
      const next = [...near, ...before.filter((name) => !near.includes(name))].filter((name) => scene.current.placed.frames.has(name)).slice(0, KEEP_LIVE);
      return same(before, next) ? before : next;
    });
  }, [cover, paint]);

  const { camera, attachFrame, show } = useCamera({
    view, world, saveAs: cover ? null : canvas.id, focused,
    onMove: paint, onSettle: settle, onUnfocus: () => setFocused(null),
    onPick: (x, y) => setFocused(frameAt(scene.current.placed, camera.current, x, y)),
    sees: (camera) => inView(scene.current.placed.frames, camera, viewSize()).length > 0,
    bounds: () => scene.current.placed.bounds, frameRect: (name) => scene.current.placed.frames.get(name),
  });

  useLayoutEffect(() => {
    if (!surface.current) return;
    let queued = 0;
    const repaint = () => { queued ||= requestAnimationFrame(() => { queued = 0; paint(camera.current); announceCover(); }); };
    const announceCover = () => {
      if (cover && !painter.current?.busy) parent.postMessage({ easel: true, frame: "cover", type: "ready" }, location.origin);
    };
    const made = new Painter(surface.current, repaint);
    painter.current = made;
    if (cover) camera.current = fit(scene.current.placed.bounds, viewSize(), COVER_PADDING);
    repaint();
    return () => {
      cancelAnimationFrame(queued);
      made.close();
      painter.current = null;
    };
  }, [cover, paint, camera]);

  useLayoutEffect(() => paint(camera.current), [placed, focused, canvas.comments, paint, camera]);
  useEffect(() => {
    if (cover) return;
    window.easelGo = (title) => {
      const box = scene.current.placed.boxes.find((candidate) => candidate.title === title);
      if (box) show(box);
    };
  }, [cover, show]);

  // Frames move when one is added or grows, so what is near can change without the camera moving.
  useEffect(() => { if (!cover) settle(camera.current); }, [placed, canvas.stale.length > 0, settle, camera, cover]);

  useEffect(() => onDesignMessage((message) => {
    if (message.type === "size") setMeasured((before) => (before[message.frame] === message.height ? before : { ...before, [message.frame]: message.height }));
  }), []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const change = () => {
      clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => setLive([]), HIDDEN_MS);
      else settle(camera.current);
    };
    document.addEventListener("visibilitychange", change);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", change); };
  }, [settle, camera]);

  // A picture comes alive when the pointer reaches it, so it is running by the time it is clicked.
  const hover = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const name = frameAt(placed, camera.current, clientX, clientY);
    if (name) setLive((before) => (before.includes(name) ? before : [name, ...before].slice(0, KEEP_LIVE)));
    if (view.current) view.current.style.cursor = name ? "pointer" : "";
    const note = name && missingNote(canvas.missing[name]);
    if (view.current) view.current.title = name ? [canvas.frames[name]?.component?.file.concat(` (${name})`) ?? name, canvas.frames[name]?.label, note].filter(Boolean).join("\n") : "";
  };

  if (placed.frames.size === 0) return <p className="empty">Nothing here yet. Designs appear as the agent adds them.</p>;
  return (
    <div ref={view} className="view" onPointerMove={hover}>
      <canvas ref={surface} />
      <div ref={world} className="world">
        {/* In name order, because moving an iframe in the page reloads it. */}
        {live.toSorted().map((name) => {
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
      {focused && !cover && <CommentBox key={focused} project={canvas.id} frame={focused} label={canvas.frames[focused]?.label ?? focused} comments={canvas.comments} box={box} onClose={() => setFocused(null)} />}
    </div>
  );
}
