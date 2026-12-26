import { type FormEvent, type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { playOrPause } from "./film.ts";
import type { Comment } from "./layout.ts";

const SHOWN = 3;
const STATE = { draft: "Not sent yet", sent: "Waiting for an agent", taken: "The agent has it", done: "Done" } as const;

type Props = { project: string; frame: string; label: string; comments: Comment[]; box: RefObject<HTMLFormElement | null>; onClose(): void };

/** Under the design that was clicked: what was said about it, and a field that sends straight to the agent. */
export function CommentBox({ project, frame, label, comments, box, onClose }: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => { field.current?.focus({ preventScroll: true }); }, []);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!text.trim()) return;
    const response = await fetch(`/api/projects/${project}/say`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frame, text }) }).catch(() => null);
    setFailed(!response?.ok);
    if (response?.ok) setText("");
  };
  const press = (event: KeyboardEvent) => {
    // Enter that picks a word in Japanese or Chinese input is not a send.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) void send();
    else if (event.key === "Escape") onClose();
    // The field has the keys after a click, and a video is played with the space bar.
    else if (event.key === " " && !text && playOrPause(frame)) {}
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const recent = comments.filter((comment) => comment.frame === frame).slice(-SHOWN);
  return (
    <form ref={box} className="comment" onSubmit={send}>
      {recent.length > 0 && (
        <ul>
          {recent.map(({ n, text: said, state, replies }) => {
            const answer = replies.at(-1)?.text;
            return (
              <li key={n}>
                <p title={said}>{said}</p>
                <small className={state} title={answer}>{answer ?? STATE[state]}</small>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <textarea ref={field} rows={1} value={text} placeholder={`Comment on ${label}`} aria-label={`Comment on ${label}`} onChange={(event) => setText(event.target.value)} onKeyDown={press} />
        <button type="submit" disabled={!text.trim()} aria-label="Send to the agent" title="Send to the agent (Return)">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 13V3.5M3.8 7.4 8 3.2l4.2 4.2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
      {failed && <small className="failed" role="alert">Not sent. Easel's server did not answer, press Return to try again</small>}
    </form>
  );
}
