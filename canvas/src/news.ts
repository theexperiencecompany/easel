import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Camera, Canvas, Placed } from "./layout.ts";

/** A design that is smaller than this on screen was not really looked at, */
const LOOKED_AT = 150;
/** nor one that was there for less than this. */
const LOOK_MS = 1000;

type Seen = Record<string, number>;
const place = (project: string) => `easel-seen/${project}`;

function read(project: string): Seen | null {
  const text = localStorage.getItem(place(project));
  return text === null ? null : (JSON.parse(text) as Seen);
}

/** The designs that were saved, or added, since the person last looked at them. `seen` keeps when each was saved the last time that they did. */
export const newsOf = (saved: Seen, seen: Seen | null): string[] => (seen === null ? [] : Object.keys(saved).filter((name) => (saved[name] ?? 0) > (seen[name] ?? -1)));

/** Which of these a person can make out, with the canvas like this. */
export function lookedAt(names: string[], frames: Placed["frames"], camera: Camera, view: { width: number; height: number }): string[] {
  return names.filter((name) => {
    const rect = frames.get(name);
    if (!rect) return false;
    const at = { x: rect.x * camera.zoom + camera.x, y: rect.y * camera.zoom + camera.y, width: rect.width * camera.zoom, height: rect.height * camera.zoom };
    const right = Math.min(at.x + at.width, view.width), left = Math.max(at.x, 0), low = Math.min(at.y + at.height, view.height), top = Math.max(at.y, 0);
    return at.width >= LOOKED_AT && right - left > at.width / 2 && low - top > Math.min(at.height, view.height) / 2;
  });
}

/**
 * What changed on a canvas since the person looked. A design stays news for as long as they have it before them, and is
 * seen once they move on, or click it. So the mark is there when they look for it, and gone when they come back.
 */
export function useNews(canvas: Canvas, frames: Placed["frames"], camera: Camera | null) {
  const { id, saved } = canvas;
  const [seen, setSeen] = useState<Seen | null>(() => read(id));
  const see = useCallback((names: string[]) => setSeen((before) => {
    const known = before ?? {};
    const changed = names.filter((name) => saved[name] !== undefined && known[name] !== saved[name]);
    if (before !== null && changed.length === 0) return before;
    const next = { ...known, ...Object.fromEntries(changed.map((name) => [name, saved[name] ?? 0])) };
    localStorage.setItem(place(id), JSON.stringify(next));
    return next;
  }), [id, saved]);
  // The first time everything would be news.
  useEffect(() => { if (seen === null) see(Object.keys(saved)); }, [seen, saved, see]);
  const news = useMemo(() => newsOf(saved, seen), [saved, seen]);

  // Leaving a place says what was looked at there, as it was by then.
  const latest = useRef({ saved, frames, see });
  latest.current = { saved, frames, see };
  useEffect(() => {
    if (!camera) return;
    const since = performance.now();
    return () => {
      const { saved, frames, see } = latest.current;
      const now = newsOf(saved, read(id));
      if (now.length > 0 && performance.now() - since > LOOK_MS) see(lookedAt(now, frames, camera, { width: innerWidth, height: innerHeight }));
    };
  }, [camera]);
  return { news, see };
}
