/** What a design's page tells the page around it. Sent by server/runtime/boot.js. */
export type DesignMessage = { easel: true; frame: string } & ({ type: "size"; height: number } | { type: "ready"; /** Calls that had still not come when it stopped waiting. */ late?: string[] } | { type: "gallery" } | { type: "error"; text: string });

export function onDesignMessage(listener: (message: DesignMessage, source: MessageEventSource | null) => void): () => void {
  const handle = (event: MessageEvent) => {
    if (event.origin === location.origin && (event.data as DesignMessage | null)?.easel) listener(event.data as DesignMessage, event.source);
  };
  addEventListener("message", handle);
  return () => removeEventListener("message", handle);
}
