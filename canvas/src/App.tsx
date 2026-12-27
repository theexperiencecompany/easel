import { Agentation, type Annotation } from "agentation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Board } from "./Board.tsx";
import { findOrigin } from "./origin.ts";
import { agentation, agentationRoots } from "./surface.ts";
import { useProject } from "./useProject.ts";

const NOTE_MS = 6000;
const idInAddress = () => location.pathname.split("/")[2] ?? "";

/** What lies over one project's canvas. */
export function App() {
  const [id, setId] = useState(idInAddress);
  const { canvas, problem, dataVersion, note, setNote } = useProject(id);

  useEffect(() => {
    window.easelShow = (next) => {
      history.replaceState(null, "", `/canvas/${next}`);
      setId(next);
    };
  }, []);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note, setNote]);

  const waiting = canvas?.waiting ?? false;
  const send = useCallback(async () => {
    const response = await fetch(`/api/projects/${id}/send`, { method: "POST" });
    const text = !response.ok ? "Could not send. Is Easel's server running?" : waiting ? "Sent to the agent" : "Saved. No agent is waiting yet, so the next one to run easel wait gets them";
    setNote({ key: Date.now(), text });
  }, [id, waiting, setNote]);

  const added = useCallback((annotation: Annotation) => {
    void fetch(`/api/projects/${id}/origin/${annotation.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(findOrigin(annotation)) });
  }, [id]);

  const [rewrites, setRewrites] = useState(0);
  const wasOn = useRef(false);
  const rewrite = useCallback(() => {
    wasOn.current = agentation().isOn;
    setRewrites((n) => n + 1);
  }, []);
  // The new one starts switched off.
  useEffect(() => {
    if (!wasOn.current) return;
    wasOn.current = false;
    const timer = setTimeout(() => agentationRoots()[0]?.querySelector<HTMLElement>('[class*="toolbarContainer"]')?.click(), 100);
    return () => clearTimeout(timer);
  }, [rewrites]);
  const endpoint = useMemo(() => `${location.origin}/agentation/${id}`, [id]);

  if (problem) return <p className="empty">{problem}</p>;
  if (!canvas || canvas.id !== id) return null;
  return (
    <>
      <Board key={id} canvas={canvas} dataVersion={dataVersion} onRewrite={rewrite} />
      {/* It reads its comments once, so it starts over when one was changed outside it. */}
      <Agentation key={`${id}/${rewrites}`} endpoint={endpoint} onAnnotationAdd={added} onSubmit={send} copyToClipboard={false} />
      <div className="status" role="status">
        {note ? <span key={note.key}>{note.text}</span> : waiting && <span>Agent is waiting for your comments</span>}
      </div>
    </>
  );
}
