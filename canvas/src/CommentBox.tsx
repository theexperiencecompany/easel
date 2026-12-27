import { type FormEvent, type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { playOrPause } from "./film.ts";
import type { Comment } from "./layout.ts";

const STATE = { draft: "Not sent yet", sent: "Waiting for an agent", taken: "The agent has it", done: "Done" } as const;

/** While the person points at elements with Agentation, a click in here is still a click in here. */
const NOT_A_DESIGN = { "data-feedback-toolbar": "" };

type Props = {
  project: string; frame: string; label: string; comments: Comment[]; box: RefObject<HTMLFormElement | null>;
  isOpen: boolean; onOpen(isOpen: boolean): void; onClose(): void;
  /** A comment on one element has new words, or is gone. */
  onRewrite(): void;
};

/** What was typed under a design and not sent. It is still there when the person comes back to it. */
const unsent = new Map<string, string>();

const post = (path: string, body: object) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(({ ok }) => ok, () => false);

/** Under the design that was clicked: what was said about it, and a field that sends straight to the agent. */
export function CommentBox({ project, frame, label, comments, box, isOpen, onOpen, onClose, onRewrite }: Props) {
  const key = `${project}/${frame}`;
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [text, setText] = useState(unsent.get(key) ?? "");
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const own = comments.filter((comment) => comment.frame === frame);

  useEffect(() => { if (isOpen) field.current?.focus({ preventScroll: true }); }, [isOpen]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [own.length, isOpen]);

  const type = (next: string) => {
    setText(next);
    if (next) unsent.set(key, next);
    else unsent.delete(key);
  };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!text.trim()) return;
    const isSent = await post(`/api/projects/${project}/say`, { frame, text });
    setFailed(!isSent);
    if (isSent) type("");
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
  /** True when the server has it. */
  const change = async ({ n, element }: Comment, what: "edit" | "remove", words?: string) => {
    const isKept = await post(`/api/projects/${project}/comments/${n}/${what}`, words === undefined ? {} : { text: words });
    setFailed(!isKept);
    if (isKept && element !== null) onRewrite();
    return isKept;
  };
  const stopEditing = () => {
    setEditing(null);
    field.current?.focus({ preventScroll: true });
  };

  if (!isOpen) {
    return (
      <form ref={box} className="comment folded" {...NOT_A_DESIGN} onSubmit={(event) => event.preventDefault()}>
        <button type="button" onClick={() => onOpen(true)} aria-label={`Comment on ${label}`} title={`Comment on ${label}`}>
          <Icon path="M3 4.2C3 3.5 3.5 3 4.2 3h7.6c.7 0 1.2.5 1.2 1.2v5.1c0 .7-.5 1.2-1.2 1.2H7.6L4.9 13v-2.5h-.7C3.5 10.5 3 10 3 9.3z" />
          {own.length > 0 && <span>{own.length}</span>}
        </button>
      </form>
    );
  }
  return (
    <form ref={box} className="comment" {...NOT_A_DESIGN} onSubmit={send}>
      {own.length > 0 && (
        <ul ref={list}>
          {own.map((comment) => {
            const { n, text: said, state, replies, changed } = comment;
            const answer = changed ? undefined : replies.at(-1)?.text;
            const status = answer ?? (changed && state === "sent" ? "Changed, waiting for an agent" : STATE[state]);
            return editing === n ? (
              <Edit key={n} said={said} onSave={(words) => change(comment, "edit", words)} onEnd={stopEditing} />
            ) : (
              <li key={n}>
                <div>
                  <p title={said}>{said}</p>
                  <small className={state} title={status}>{status}</small>
                </div>
                <button type="button" onClick={() => setEditing(n)} aria-label={`Edit: ${said}`} title={state === "done" ? "Edit, and send it to the agent again" : "Edit"}><Icon path="M10.9 3.3l1.8 1.8-7 7-2.4.6.6-2.4z" /></button>
                <button type="button" onClick={() => void change(comment, "remove")} aria-label={`Delete: ${said}`} title="Delete"><Icon path="M3.5 4.7h9M6.3 4.7V3.3h3.4v1.4M4.7 4.7l.6 8h5.4l.6-8" /></button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="new">
        <button type="button" className="fold" onClick={() => onOpen(false)} aria-label="Hide comments" title="Hide comments"><Icon path="M4 6.5l4 4 4-4" /></button>
        <textarea ref={field} rows={1} value={text} placeholder={`Comment on ${label}`} aria-label={`Comment on ${label}`} onChange={(event) => type(event.target.value)} onKeyDown={press} />
        <button type="submit" disabled={!text.trim()} aria-label="Send to the agent" title="Send to the agent (Return)"><Icon path="M8 13V3.5M3.8 7.4 8 3.2l4.2 4.2" /></button>
      </div>
      {failed && <small className="failed" role="alert">Not saved. Easel's server did not answer, try again</small>}
    </form>
  );
}

/** One comment while its words are changed. */
function Edit({ said, onSave, onEnd }: { said: string; onSave(text: string): Promise<boolean>; onEnd(): void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(said);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.setSelectionRange(said.length, said.length);
  }, [said]);
  const save = async () => {
    const words = text.trim();
    if (!words || words === said || (await onSave(words))) onEnd();
  };
  const press = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) void save();
    else if (event.key === "Escape") onEnd();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <li className="edit">
      <textarea ref={field} rows={1} value={text} aria-label="Change the comment" onChange={(event) => setText(event.target.value)} onKeyDown={press} />
      <button type="button" onClick={onEnd}>Cancel</button>
      <button type="button" className="save" disabled={!text.trim()} onClick={() => void save()}>Save</button>
    </li>
  );
}

function Icon({ path }: { path: string }) {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
