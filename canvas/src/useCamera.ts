import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Rhythm, Steady } from "./steady.ts";
import { type Camera, fit, type Rect, zoomAt } from "./layout.ts";

const SETTLE_MS = 120;
const PADDING = 80;
/** A press that moves less than this is a click. */
const CLICK_SLOP = 4;
const WHEEL_ZOOM = 0.01;
const KEY_ZOOM = 1.25;
/** A pinch zooms this much more than the fingers spread. From everything to one design is a long way for a hand. */
const PINCH = 1.5;
/** After a pinch the zoom runs on and slows down, with this time to fall to a third. */
const GLIDE_MS = 70;
/** Slower than this, in doublings a millisecond, it stands still. */
const GLIDE_LEAST = 0.00015;
/** The fingers have to be this fresh from moving, or they had stopped before they let go. */
const GLIDE_FRESH_MS = 50;

type Options = {
  view: RefObject<HTMLDivElement | null>; world: RefObject<HTMLDivElement | null>;
  /** Remembers the camera under this name. null means the camera is not used. */
  saveAs: string | null;
  focused: string | null;
  onMove(camera: Camera): void; onSettle(camera: Camera): void; /** The canvas itself was clicked, not dragged. */
  onPick(x: number, y: number): void; onUnfocus(): void; /** Whether Agentation has comments on the canvas that must follow it. */
  hasMarkers(): boolean;
  /** Whether anything is on screen with this camera. */
  sees(camera: Camera): boolean; bounds(): Rect; frameRect(name: string): Rect | undefined;
};
/** WebKit's trackpad pinch. Not in TypeScript's DOM types. */
type Gesture = UIEvent & { scale: number; clientX: number; clientY: number };
type Place = (x: number, y: number) => { x: number; y: number };

/** Pan and zoom. Moves the DOM directly: React does not run while the camera moves. */
export function useCamera(options: Options) {
  const camera = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const latest = useRef(options);
  latest.current = options;
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  const drawing = useRef(0);
  /** The zoom that runs on after a pinch. */
  const gliding = useRef(0);

  const draw = useCallback(() => {
    cancelAnimationFrame(drawing.current);
    drawing.current = 0;
    const { world } = latest.current;
    if (!world.current) return;
    const { x, y, zoom } = camera.current;
    world.current.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    latest.current.onMove(camera.current);
    // Agentation moves its markers when the page scrolls, and to it this is a scroll. It is slow, so only when there are any.
    if (latest.current.hasMarkers()) document.dispatchEvent(new Event("scroll"));
  }, []);

  /** `isFrame` when the browser is making a frame right now. Then it goes into that one, and not a frame later. */
  const move = useCallback((next: Camera, isFrame = false) => {
    camera.current = next;
    if (isFrame) draw();
    else drawing.current ||= requestAnimationFrame(draw);
    clearTimeout(settling.current);
    settling.current = setTimeout(() => {
      const { saveAs, onSettle } = latest.current;
      if (saveAs) localStorage.setItem(`camera/${saveAs}`, JSON.stringify(camera.current));
      onSettle(camera.current);
      document.dispatchEvent(new Event("scroll"));
    }, SETTLE_MS);
  }, [draw]);

  /** What two fingers do: across, down, and doublings of the zoom. */
  const hand = useRef({ steady: new Steady(3), rhythm: new Rhythm(), done: [0, 0, 0], where: { x: 0, y: 0 }, frame: 0 });
  const follow = useCallback((at: number, by: [number, number, number]) => {
    const { current: now } = hand;
    now.steady.add(at, by);
    const step = (time: number) => {
      const { values, isOver } = now.steady.read(now.rhythm.tick(time, window.easelHertz));
      const [x, y, zoom] = values.map((value, index) => value - (now.done[index] ?? 0)) as [number, number, number];
      now.done = values;
      now.frame = isOver ? 0 : requestAnimationFrame(step);
      if (x === 0 && y === 0 && zoom === 0) return;
      const { current } = camera;
      move(zoomAt({ ...current, x: current.x - x, y: current.y - y }, now.where, 2 ** zoom), true);
    };
    now.frame ||= requestAnimationFrame(step);
  }, [move]);

  const show = useCallback((rect: Rect) => {
    const view = latest.current.view.current;
    if (view) move(fit(rect, { width: view.clientWidth, height: view.clientHeight }, PADDING, covered()));
  }, [move]);

  /** Listens on the canvas and inside every running design. `place` turns that window's points into canvas ones. */
  const listen = useCallback((target: Window, place: Place, insideFrame: string | null) => {
    const stop = new AbortController();
    const options = { signal: stop.signal, passive: false, capture: true };
    let scale = 1;
    let speed = 0;
    let pinchedAt = 0;
    const glide = (before: number) => {
      gliding.current = requestAnimationFrame((now) => {
        const passed = Math.min(32, Math.max(0, now - before));
        move(zoomAt(camera.current, hand.current.where, 2 ** (speed * passed)), true);
        speed *= Math.exp(-passed / GLIDE_MS);
        if (Math.abs(speed) > GLIDE_LEAST) glide(now);
      });
    };
    const hold = () => cancelAnimationFrame(gliding.current);

    target.addEventListener("wheel", (event) => {
      hold();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        hand.current.where = place(event.clientX, event.clientY);
        return follow(event.timeStamp, [0, 0, -event.deltaY * WHEEL_ZOOM * Math.LOG2E]);
      }
      if ((event.target as Element | null)?.closest?.(".comment")) return;
      // A design scrolls itself only after it was clicked, so passing over one never traps the canvas.
      if (insideFrame && latest.current.focused === insideFrame && canScroll(event)) return;
      event.preventDefault();
      follow(event.timeStamp, [event.deltaX, event.deltaY, 0]);
    }, options);

    target.addEventListener("gesturestart", (event) => { event.preventDefault(); hold(); scale = 1; speed = 0; pinchedAt = performance.now(); }, options);
    target.addEventListener("gesturechange", (event) => {
      event.preventDefault();
      const gesture = event as Gesture;
      const factor = (gesture.scale / scale) ** PINCH;
      hand.current.where = place(gesture.clientX, gesture.clientY);
      follow(event.timeStamp, [0, 0, Math.log2(factor)]);
      scale = gesture.scale;
      const now = performance.now();
      // Smoothed, because the steps of a trackpad are uneven.
      if (now > pinchedAt) speed = speed * 0.6 + (Math.log2(factor) / (now - pinchedAt)) * 0.4;
      pinchedAt = now;
    }, options);
    target.addEventListener("gestureend", (event) => {
      event.preventDefault();
      if (performance.now() - pinchedAt < GLIDE_FRESH_MS) glide(performance.now());
    }, options);
    target.addEventListener("pointerdown", hold, options);

    target.addEventListener("keydown", (event) => {
      const { view, focused, onUnfocus, bounds, frameRect } = latest.current;
      const typing = (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
      const middle = { x: (view.current?.clientWidth ?? 0) / 2, y: (view.current?.clientHeight ?? 0) / 2 };
      const focusedRect = focused ? frameRect(focused) : undefined;
      if (event.metaKey && (event.key === "=" || event.key === "+")) move(zoomAt(camera.current, middle, KEY_ZOOM));
      else if (event.metaKey && event.key === "-") move(zoomAt(camera.current, middle, 1 / KEY_ZOOM));
      else if (event.metaKey && event.key === "0") move(zoomAt(camera.current, middle, 1 / camera.current.zoom));
      else if (!typing && event.shiftKey && event.code === "Digit1") show(bounds());
      else if (!typing && event.shiftKey && event.code === "Digit2" && focusedRect) show(focusedRect);
      else {
        if (event.key === "Escape" && focused) onUnfocus();
        return;
      }
      event.preventDefault();
    }, options);
    return () => stop.abort();
  }, [move, show, follow]);

  useLayoutEffect(() => {
    const { saveAs, bounds } = latest.current;
    if (!saveAs) return;
    const saved = localStorage.getItem(`camera/${saveAs}`);
    const camera = saved ? (JSON.parse(saved) as Camera) : null;
    // The canvas or the window may have changed since, and a camera on nothing looks like an empty project.
    if (camera && latest.current.sees(camera)) move(camera);
    else show(bounds());
  }, [move, show]);

  useEffect(() => {
    const view = latest.current.view.current;
    if (!latest.current.saveAs || !view) return;
    const stop = listen(window, (x, y) => ({ x, y }), null);

    // Running designs take their own clicks, so a press that lands here is on the canvas: drag to pan.
    const press = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      if ((event.target as Element).closest(".comment")) return;
      let travelled = 0;
      view.setPointerCapture(event.pointerId);
      const drag = (moved: PointerEvent) => {
        travelled += Math.abs(moved.movementX) + Math.abs(moved.movementY);
        if (travelled > CLICK_SLOP) move({ ...camera.current, x: camera.current.x + moved.movementX, y: camera.current.y + moved.movementY });
      };
      view.addEventListener("pointermove", drag);
      view.addEventListener("lostpointercapture", () => {
        view.removeEventListener("pointermove", drag);
        if (event.button === 0 && travelled <= CLICK_SLOP) latest.current.onPick(event.clientX, event.clientY);
      }, { once: true });
    };
    view.addEventListener("pointerdown", press);
    const resized = new ResizeObserver(() => latest.current.onSettle(camera.current));
    resized.observe(view);
    return () => {
      stop();
      view.removeEventListener("pointerdown", press);
      resized.disconnect();
      clearTimeout(settling.current);
    };
  }, [listen, move]);

  const attachFrame = useCallback((frame: HTMLIFrameElement) => {
    const inside = frame.contentWindow;
    if (!inside) return () => {};
    return listen(inside, (x, y) => {
      const { left, top } = frame.getBoundingClientRect();
      return { x: left + x * camera.current.zoom, y: top + y * camera.current.zoom };
    }, frame.id.replace(/^frame-/, ""));
  }, [listen]);

  return { camera, attachFrame, show, move };
}

function covered() {
  const style = getComputedStyle(document.documentElement);
  return { left: Number.parseFloat(style.getPropertyValue("--covered-left")) || 0, top: Number.parseFloat(style.getPropertyValue("--covered-top")) || 0 };
}

function canScroll(event: WheelEvent): boolean {
  const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
  for (let element = event.target as Element | null; element; element = element.parentElement) {
    const room = vertical ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth;
    if (room <= 1) continue;
    const page = element === element.ownerDocument.scrollingElement;
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (page || /auto|scroll/.test((vertical ? style?.overflowY : style?.overflowX) ?? "")) return true;
  }
  return false;
}
