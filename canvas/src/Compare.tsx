import { useEffect, useRef, useState } from "react";
import type { Canvas, Placed } from "./layout.ts";

type Props = {
  canvas: Canvas; frames: Placed["frames"]; pair: [string, string];
  isPicked(name: string): boolean; onPick(name: string): void; onClose(): void;
};

const GAP = 24;
/** Room for the line around a design. */
const EDGE = 1;

/** Two designs beside each other, over the whole canvas: both in use, at the same size, and scrolled together. */
export function Compare({ canvas, frames, pair, isPicked, onPick, onClose }: Props) {
  const sides = useRef<(HTMLDivElement | null)[]>([null, null]);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const [one] = sides.current;
    if (!one) return;
    const measure = new ResizeObserver(() => setRoom(one.clientWidth - EDGE * 2));
    measure.observe(one);
    return () => measure.disconnect();
  }, []);
  useEffect(() => {
    const press = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, [onClose]);

  const sizes = pair.map((name) => frames.get(name) ?? { width: 480, height: 320 });
  // The same for both, or one would look better for being bigger.
  const scale = Math.min(1, room / Math.max(...sizes.map(({ width }) => width)));
  const scrolled = (from: number) => {
    const here = sides.current[from], there = sides.current[1 - from];
    if (here && there && Math.abs(here.scrollTop - there.scrollTop) > 1) there.scrollTop = here.scrollTop;
  };

  return (
    <div className="compare" role="dialog" aria-label={`Comparing ${pair.join(" and ")}`} data-claims data-feedback-toolbar="" style={{ gap: GAP }}>
      {pair.map((name, side) => {
        const { width, height } = sizes[side] ?? { width: 480, height: 320 };
        const label = canvas.frames[name]?.label ?? name;
        return (
          <section key={name}>
            <header>
              <h2 title={label}>{label}</h2>
              <button type="button" className={isPicked(name) ? "picked" : ""} aria-pressed={isPicked(name)} onClick={() => onPick(name)}>{isPicked(name) ? "Picked" : "Pick this one"}</button>
              {side === 1 && <button type="button" onClick={onClose} title="Back to the canvas (Esc)">Done</button>}
            </header>
            <div className="side" ref={(element) => { sides.current[side] = element; }} onScroll={() => scrolled(side)}>
              <div style={{ width: width * scale, height: height * scale }}>
                <iframe
                  title={label}
                  src={`/frame/${canvas.id}/${name}?theme=${canvas.frames[name]?.theme ?? "dark"}&quick`}
                  style={{ width, height, transform: `scale(${scale})` }}
                  onLoad={({ currentTarget }) => currentTarget.contentWindow?.addEventListener("keydown", ({ key }) => { if (key === "Escape") onClose(); })}
                />
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
