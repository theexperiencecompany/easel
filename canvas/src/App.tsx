import { Agentation, type Annotation } from "agentation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Board } from "./Board.tsx";
import { FrameMeter } from "./FrameMeter.tsx";
import { findOrigin } from "./origin.ts";
import { useProject } from "./useProject.ts";

const NOTE_MS = 6000;
const idInAddress = () => location.pathname.split("/")[2] ?? "";

/** What the person sees for one project. `cover` draws a still overview for the home page. */
export function App({ cover }: { cover: boolean }) {
  const [id, setId] = useState(idInAddress);
  const { canvas, problem, dataVersion, note, setNote } = useProject(id, !cover);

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

  const endpoint = useMemo(() => `${location.origin}/agentation/${id}`, [id]);

  if (problem) return <p className="empty">{problem}</p>;
  if (!canvas || canvas.id !== id) return null;
  return (
    <>
      <Board key={id} canvas={canvas} cover={cover} dataVersion={dataVersion} />
      {!cover && (
        <>
          <Agentation key={id} endpoint={endpoint} onAnnotationAdd={added} onSubmit={send} copyToClipboard={false} />
          <FrameMeter />
          <div className="status" role="status">
            {note ? <span key={note.key}>{note.text}</span> : waiting && <span>Agent is waiting for your comments</span>}
          </div>
        </>
      )}
    </>
  );
}
