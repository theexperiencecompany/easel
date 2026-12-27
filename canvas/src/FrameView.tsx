import { memo, useEffect, useRef, useState } from "react";
import type { Theme } from "./layout.ts";
import { onDesignMessage } from "./messages.ts";

type Props = {
  project: string; name: string; theme: Theme; x: number; y: number; width: number; height: number;
  hasPicture: boolean; dataVersion: number;
  /** It is made of something that was saved since. */
  isStale: boolean;
  /** There is room on the design for words. */
  roomy: boolean;
  /** The design was clicked. `typing` is false when the click went into one of its own fields. */
  onFocus(name: string, typing: boolean): void;
  /** Lets the canvas pan and zoom while the pointer is over a running design. */
  attach(frame: HTMLIFrameElement): () => void;
};

/** A running design. Its picture stays visible underneath until it has drawn itself. */
export const FrameView = memo(function FrameView({ project, name, theme, x, y, width, height, hasPicture, dataVersion, isStale, roomy, onFocus, attach }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [drawn, setDrawn] = useState(false);
  /** Until the canvas hears what happens inside, the pointer goes through to it. A page that still loads would swallow every pinch and scroll. */
  const [heard, setHeard] = useState(false);

  useEffect(() => onDesignMessage((message, source) => {
    // Over a picture the design waits until it has settled, so the swap cannot be seen. Without one, sooner is better.
    if (source === frame.current?.contentWindow && (message.type !== "size" || !hasPicture)) setDrawn(true);
  }), [hasPicture]);

  const release = useRef<(() => void) | undefined>(undefined);
  const onLoad = () => {
    release.current?.();
    const inside = frame.current?.contentWindow;
    if (!frame.current || !inside) return;
    const detach = attach(frame.current);
    const click = (event: MouseEvent) => setTimeout(() => {
      // Agentation stops a click it turns into a comment of its own.
      if (event.defaultPrevented && event.cancelBubble) return;
      // Also when the click opened something that then took the keyboard, such as a dialog.
      const usesKeys = [event.target as Element | null, inside.document.activeElement].some((element) => element?.closest?.("input, textarea, select, [contenteditable]"));
      onFocus(name, !usesKeys);
    });
    inside.addEventListener("click", click, true);
    setHeard(true);
    release.current = () => { detach(); inside.removeEventListener("click", click, true); };
  };

  // It does not follow a save by itself. Once the picture of what was saved is there, it starts over behind that.
  const wasStale = useRef(isStale);
  useEffect(() => {
    if (wasStale.current && !isStale) {
      setHeard(false);
      setDrawn(false);
      frame.current?.contentWindow?.location.reload();
    }
    wasStale.current = isStale;
  }, [isStale]);

  const loadedData = useRef(dataVersion);
  useEffect(() => {
    if (dataVersion !== loadedData.current) {
      setHeard(false);
      frame.current?.contentWindow?.location.reload();
    }
    loadedData.current = dataVersion;
  }, [dataVersion]);

  return (
    <>
      <iframe ref={frame} id={`frame-${name}`} title={name} src={`/frame/${project}/${name}?theme=${theme}&quick`} className={drawn ? `drawn ${theme}` : ""} style={{ left: x, top: y, width, height, pointerEvents: heard ? "auto" : "none" }} onLoad={onLoad} />
      {!drawn && <span className={roomy ? "loading words" : "loading"} role="status" aria-label="Getting ready to use" style={{ left: x + width / 2, top: y }}><i />{roomy && "Getting ready"}</span>}
    </>
  );
});
