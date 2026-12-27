import { useEffect, useState } from "react";
import { type Agent, count, lineOf, sendHeld, setAuto, STAGES, type Stage, stageOf } from "./comments.ts";
import { NOT_A_DESIGN } from "./CommentBox.tsx";
import type { Canvas, Comment } from "./layout.ts";

const many = (n: number) => `${n} comment${n === 1 ? "" : "s"}`;
const TITLES: Record<Stage, string> = { draft: "Not sent yet", answered: "Your turn", working: "Being worked on", waiting: "Sent", done: "Done" };
const ORDER: Stage[] = ["draft", "answered", "waiting", "working", "done"];

/** What matters most right now, in one line. */
function headline(comments: Comment[], agent: Agent): { stage: Stage | null; text: string } | null {
  const answered = count(comments, "answered"), working = count(comments, "working"), waiting = count(comments, "waiting");
  if (answered > 0) return { stage: "answered", text: `${agent.name} answered ${many(answered)}` };
  if (waiting > 0 && !agent.isListening && !agent.isBusy) return { stage: "waiting", text: `${many(waiting)} sent, but no agent is listening` };
  if (working > 0) return { stage: "working", text: `${agent.name} is working on ${many(working)}${waiting > 0 ? `, ${waiting} more sent` : ""}` };
  if (waiting > 0) return { stage: "waiting", text: `Sending ${many(waiting)} to ${agent.name}` };
  if (agent.isListening) return { stage: null, text: `${agent.name} is listening` };
  const done = count(comments, "done");
  return done > 0 ? { stage: "done", text: `All ${many(done)} done` } : null;
}

type Props = { canvas: Canvas; agent: Agent; note: string | null; onGo(comment: Comment): void; /** Designs that changed since they were looked at. */ news: string[]; onNext(): void; onSeen(): void };

/** At the top: whether an agent listens and what it does. Opens into every comment of the canvas. */
export function Status({ canvas, agent, note, onGo, news, onNext, onSeen }: Props) {
  const [isOpen, setOpen] = useState(false);
  const { comments, frames } = canvas;
  const head = headline(comments, agent), held = count(comments, "draft");
  useEffect(() => {
    if (!isOpen) return;
    const press = ({ key }: KeyboardEvent) => { if (key === "Escape") setOpen(false); };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, [isOpen]);

  if (!head && !note && news.length === 0 && held === 0) return null;
  return (
    <div className="status" {...NOT_A_DESIGN}>
      <div className="row">
      {(head || note) && <button type="button" data-claims className="head" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <i className={`dot ${note ? "" : head?.stage ?? "listening"}`} />
        <span role="status">{note ?? head?.text}</span>
        {comments.length > held && <b>{comments.length - held}</b>}
      </button>}
      {held > 0 && (
        <span className="held" data-claims>
          <button type="button" onClick={() => setOpen(!isOpen)} aria-expanded={isOpen} title="See them"><i className="dot draft" />{many(held)} not sent</button>
          <button type="button" className="send" onClick={() => void sendHeld(canvas.id)} title="Send everything that waits">Send</button>
        </span>
      )}
      {news.length > 0 && (
        <span className="news" data-claims>
          <button type="button" onClick={onNext} title="Go to the next one that changed"><i className="dot listening" />{news.length} changed</button>
          <button type="button" className="seen" onClick={onSeen} aria-label="I have seen them all" title="I have seen them all"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>
        </span>
      )}
      </div>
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
          <label className="auto">
            <span>Send comments right away<small>{canvas.auto ? `${agent.name} gets each one as you write it` : "They wait here until you press Send"}</small></span>
            <input type="checkbox" role="switch" checked={canvas.auto} onChange={({ target }) => void setAuto(canvas.id, target.checked)} />
          </label>
        </div>
      )}
    </div>
  );
}
