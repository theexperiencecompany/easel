import { useEffect, useState } from "react";
import { listen } from "./listen.ts";
import type { Canvas, Picture } from "./layout.ts";

type Event =
  | { type: "canvas"; canvas: Canvas }
  | { type: "taken"; pictures: Record<string, Picture>; failed: Record<string, string> }
  | { type: "through"; stale: string[] }
  | { type: "stale"; frames: string[] }
  | { type: "missing"; missing: Canvas["missing"] }
  | { type: "waiting"; waiting: boolean }
  | { type: "comments"; comments: Canvas["comments"] }
  | { type: "stress" }
  | { type: "data" }
  | { type: "note"; about: string; text: string };

export type Note = { key: number; text: string };

/** One project's canvas, kept current while agents change it. `dataVersion` moves when its sample data does. */
export function useProject(id: string, follow: boolean) {
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    let current = true;
    setCanvas(null);
    setProblem(null);
    const load = async () => {
      const response = await fetch(`/api/projects/${id}/canvas`);
      const answer = await response.json();
      if (!current) return;
      if (response.ok) setCanvas(answer);
      else setProblem(answer.error);
    };
    const change = (part: Partial<Canvas>) => setCanvas((canvas) => canvas && { ...canvas, ...part });
    const hear = (message: unknown) => {
      const event = message as Event;
      switch (event.type) {
        case "canvas": return setCanvas(event.canvas);
        case "taken": return setCanvas((canvas) => {
          if (!canvas) return canvas;
          const { pictures, failed } = event;
          const others = Object.entries(canvas.failed).filter(([name]) => !(name in pictures));
          return { ...canvas, pictures: { ...canvas.pictures, ...pictures }, failed: { ...Object.fromEntries(others), ...failed }, stale: canvas.stale.filter((name) => !(name in pictures) && !(name in failed)) };
        });
        case "through": return setCanvas((canvas) => canvas && { ...canvas, stale: event.stale, round: (canvas.round ?? 0) + 1 });
        case "stale": return setCanvas((canvas) => canvas && { ...canvas, stale: [...new Set([...canvas.stale, ...event.frames])], round: (canvas.round ?? 0) + 1 });
        case "missing": return change({ missing: event.missing });
        case "waiting": return change({ waiting: event.waiting });
        case "comments": return change({ comments: event.comments });
        case "stress": return window.easelStress?.();
        case "data": return setDataVersion((version) => version + 1);
        case "note": return setNote({ key: Date.now(), text: `“${event.about}”: ${event.text}` });
      }
    };
    void load();
    if (!follow) return () => { current = false; };
    // Loads again on every connection, so nothing sent before it is missed.
    const stop = listen(id, hear, () => void load());
    return () => { current = false; stop(); };
  }, [id, follow]);

  return { canvas, problem, dataVersion, note, setNote };
}
