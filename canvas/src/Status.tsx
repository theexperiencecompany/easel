import { useEffect, useState } from "react";
import { type Agent, count, lineOf, STAGES, type Stage, stageOf } from "./comments.ts";
import { NOT_A_DESIGN } from "./CommentBox.tsx";
import type { Canvas, Comment } from "./layout.ts";

const many = (n: number) => `${n} comment${n === 1 ? "" : "s"}`;
const TITLES: Record<Stage, string> = { answered: "Your turn", working: "Being worked on", waiting: "Sent", done: "Done" };
const ORDER: Stage[] = ["answered", "waiting", "working", "done"];

/** What matters most right now, in one line. */
function headline(comments: Comment[], agent: Agent): { stage: Stage | null; text: string } | null {
  const answered = count(comments, "answered"), working = count(comments, "working"), waiting = count(comments, "waiting");
  if (answered > 0) return { stage: "answered", text: `${agent.name} answered ${many(answered)}` };
  if (waiting > 0 && !agent.isListening && !agent.isBusy) return { stage: "waiting", text: `${many(waiting)} sent, but no agent is listening` };
  if (working > 0) return { stage: "working", text: `${agent.name} is working on ${many(working)}${waiting > 0 ? `, ${waiting} more sent` : ""}` };
  if (waiting > 0) return { stage: "waiting", text: `Sending ${many(waiting)} to ${agent.name}` };
  if (agent.isListening) return { stage: null, text: `${agent.name} is listening` };
  return comments.length > 0 ? { stage: "done", text: `All ${many(comments.length)} done` } : null;
}

type Props = { canvas: Canvas; agent: Agent; note: string | null; onGo(comment: Comment): void };

/** At the top: whether an agent listens and what it does. Opens into every comment of the canvas. */
export function Status({ canvas, agent, note, onGo }: Props) {
  const [isOpen, setOpen] = useState(false);
  const { comments, frames } = canvas;
  const head = headline(comments, agent);
  useEffect(() => {
    if (!isOpen) return;
    const press = ({ key }: KeyboardEvent) => { if (key === "Escape") setOpen(false); };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, [isOpen]);

  if (!head && !note) return null;
  return (
    <div className="status" {...NOT_A_DESIGN}>
      <button type="button" data-claims className="head" aria-expanded={isOpen} onClick={() => setOpen(!isOpen && comments.length > 0)}>
        <i className={`dot ${note ? "" : head?.stage ?? "listening"}`} />
        <span role="status">{note ?? head?.text}</span>
        {comments.length > 0 && <b>{comments.length}</b>}
      </button>
      {isOpen && (
        <div className="all" data-claims>
          {ORDER.filter((stage) => STAGES.includes(stage) && count(comments, stage) > 0).map((stage) => (
            <section key={stage}>
              <h3>{TITLES[stage]} <b>{count(comments, stage)}</b></h3>
              {comments.filter((comment) => stageOf(comment) === stage).reverse().map((comment) => (
                <button type="button" key={comment.n} onClick={() => { onGo(comment); setOpen(false); }} disabled={!comment.frame || !(comment.frame in frames)}>
                  <i className={`dot ${stage}`} />
                  <span>
                    <span title={comment.text}>{comment.text}</span>
                    <small>{comment.frame ? (frames[comment.frame]?.label ?? comment.frame) : "Whole canvas"}</small>
                    {stage !== "waiting" && comment.replies.length > 0 && <small className="said" title={comment.replies.at(-1)?.text}>{lineOf(comment, agent)}</small>}
                  </span>
                </button>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
