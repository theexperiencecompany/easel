import { memo, useEffect, useRef, useState } from "react";
import type { Theme } from "./layout.ts";
import { onDesignMessage } from "./messages.ts";

type Props = {
  project: string; name: string; theme: Theme; x: number; y: number; width: number; height: number;
  hasPicture: boolean; dataVersion: number;
  onFocus(name: string): void;
  /** Lets the canvas pan and zoom while the pointer is over a running design. */
  attach(frame: HTMLIFrameElement): () => void;
};

/** A running design. Its picture stays visible underneath until it has drawn itself. */
export const FrameView = memo(function FrameView({ project, name, theme, x, y, width, height, hasPicture, dataVersion, onFocus, attach }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [drawn, setDrawn] = useState(false);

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
    const focus = () => onFocus(name);
    inside.addEventListener("pointerdown", focus, true);
    release.current = () => { detach(); inside.removeEventListener("pointerdown", focus, true); };
  };

  const loadedData = useRef(dataVersion);
  useEffect(() => {
    if (dataVersion !== loadedData.current) frame.current?.contentWindow?.location.reload();
    loadedData.current = dataVersion;
  }, [dataVersion]);

  return (
    <iframe ref={frame} id={`frame-${name}`} title={name} src={`/frame/${project}/${name}?theme=${theme}`} className={drawn ? `drawn ${theme}` : ""} style={{ left: x, top: y, width, height }} onLoad={onLoad} />
  );
});
