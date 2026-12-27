import { Agentation, type Annotation } from "agentation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Board } from "./Board.tsx";
import { type Agent, count } from "./comments.ts";
import type { Comment } from "./layout.ts";
import { findOrigin } from "./origin.ts";
import { Status } from "./Status.tsx";
import { agentation, agentationRoots, goTo } from "./surface.ts";
import { useProject } from "./useProject.ts";

const NOTE_MS = 6000;
const idInAddress = () => location.pathname.split("/")[2] ?? "";

/** What lies over one project's canvas. */
export function App() {
  const [id, setId] = useState(idInAddress);
  // Counts how often the app asked for a project. It forgot what this page told it each time, also when it is the same project again.
  const [shows, setShows] = useState(0);
  const { canvas, problem, dataVersion, note, setNote } = useProject(id);

  useEffect(() => {
    window.easelShow = (next) => {
      history.replaceState(null, "", `/canvas/${next}`);
      setId(next);
      setShows((n) => n + 1);
    };
  }, []);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note, setNote]);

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

  const [thread, setThread] = useState<number | null>(null);
  const go = ({ n, frame }: Comment) => {
    if (!frame) return;
    window.easelPicked?.(frame);
    setThread(n);
    goTo(frame);
  };

  if (problem) return <p className="empty">{problem}</p>;
  if (!canvas || canvas.id !== id) return null;
  const { waiting: isListening, comments } = canvas;
  const agent: Agent = { name: canvas.agent || "The agent", isListening, isBusy: count(comments, "working") > 0 };
  return (
    <>
      <Board key={`${id}/${shows}`} canvas={canvas} dataVersion={dataVersion} agent={agent} thread={thread} onThread={setThread} onRewrite={rewrite} />
      {/* It reads its comments once, so it starts over when one was changed outside it. */}
      <Agentation key={`${id}/${rewrites}`} endpoint={endpoint} onAnnotationAdd={added} copyToClipboard={false} />
      <Status canvas={canvas} agent={agent} note={note?.text ?? null} onGo={go} />
    </>
  );
}
