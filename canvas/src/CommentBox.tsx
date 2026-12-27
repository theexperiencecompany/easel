import { type FormEvent, type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Agent, change, lineOf, UNKNOWN, pick, pickOf, say, sendHeld, stageOf } from "./comments.ts";
import { playOrPause } from "./film.ts";
import type { Comment } from "./layout.ts";

/** While the person points at elements with Agentation, a click in here is still a click in here. */
export const NOT_A_DESIGN = { "data-feedback-toolbar": "" };

type Props = {
  project: string; frame: string; label: string; comments: Comment[]; agent: Agent; box: RefObject<HTMLFormElement | null>;
  isOpen: boolean; onOpen(isOpen: boolean): void; onClose(): void;
  /** The comment that is open, which the next words are an answer to. */
  thread: number | null; onThread(n: number | null): void;
  /** A comment on one element has new words, or is gone. */
  onRewrite(): void;
  /** Whether there are others beside it that it can be chosen over. */
  hasOthers: boolean;
  /** Comments go out as they are written. */
  auto: boolean;
  /** How many the person holds back, on the whole canvas. */
  held: number;
  onCompare(): void;
};

/** What was typed and not sent. It is still there when the person comes back to it. */
const unsent = new Map<string, string>();

/** Under the design that was clicked: what was said about it, and one field, for a new comment or an answer. */
export function CommentBox({ project, frame, label, comments, agent, box, isOpen, onOpen, onClose, thread, onThread, onRewrite, hasOthers, onCompare, auto, held }: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const own = comments.filter((comment) => comment.frame === frame);
  const open = own.find(({ n }) => n === thread) ?? null;
  const key = `${project}/${open ? open.n : frame}`;
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [showsDone, setShowsDone] = useState(false);
  const text = unsent.get(key) ?? "";
  const done = own.filter((comment) => stageOf(comment) === "done" && comment !== open);
  const shown = showsDone ? own : own.filter((comment) => !done.includes(comment));

  useEffect(() => {
    if (!isOpen || !field.current) return;
    field.current.focus({ preventScroll: true });
    // What is half typed goes on where it ended.
    field.current.setSelectionRange(field.current.value.length, field.current.value.length);
  }, [isOpen, thread]);
  // The newest is in sight, or all of the open thread, or as much of it from its top as there is room for.
  useLayoutEffect(() => {
    const all = list.current, one = all?.querySelector<HTMLElement>("li.open, li.edit");
    if (!all) return;
    if (!one) return all.scrollTo({ top: all.scrollHeight });
    const top = one.offsetTop - all.offsetTop;
    all.scrollTop = Math.min(Math.max(all.scrollTop, top + one.offsetHeight - all.clientHeight), top);
  }, [shown.length, isOpen, thread, editing, open?.replies.length]);

  const type = (next: string) => {
    if (next) unsent.set(key, next);
    else unsent.delete(key);
    redraw((n) => n + 1);
  };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!text.trim()) return false;
    const isSent = open ? await change(project, open.n, "answer", text) : await say(project, frame, text);
    setFailed(!isSent);
    if (isSent) type("");
    return isSent;
  };
  const sendAll = async () => {
    if (text.trim() && !(await send())) return;
    setFailed(!(await sendHeld(project)));
  };
  const press = (event: KeyboardEvent) => {
    // Enter that picks a word in Japanese or Chinese input is not a send.
    if (event.key === "Enter" && event.metaKey) void sendAll();
    else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) void send();
    else if (event.key === "Escape") { if (open) onThread(null); else onClose(); }
    // The field has the keys after a click, and a video is played with the space bar.
    else if (event.key === " " && !text && playOrPause(frame)) {}
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const alter = async ({ n, element }: Comment, what: "edit" | "remove", words?: string) => {
    const isKept = await change(project, n, what, words);
    setFailed(!isKept);
    if (isKept && element !== null) onRewrite();
    return isKept;
  };
  // What is still in the field goes along.
  const goes = held + (text.trim() ? 1 : 0);
  const picked = pickOf(own, frame);
  const choose = async () => setFailed(!(await (picked ? change(project, picked.n, "remove") : pick(project, frame))));
  const stopEditing = () => {
    setEditing(null);
    field.current?.focus({ preventScroll: true });
  };

  if (!isOpen) {
    return (
      <form ref={box} className="comment folded" {...NOT_A_DESIGN} onSubmit={(event) => event.preventDefault()}>
        <button type="button" onClick={() => onOpen(true)} aria-label={`Comment on ${label}`} title={`Comment on ${label}`}>
          <Icon path="M3 4.2C3 3.5 3.5 3 4.2 3h7.6c.7 0 1.2.5 1.2 1.2v5.1c0 .7-.5 1.2-1.2 1.2H7.6L4.9 13v-2.5h-.7C3.5 10.5 3 10 3 9.3z" />
          {own.length > done.length && <span>{own.length - done.length}</span>}
        </button>
      </form>
    );
  }
  const hint = open ? `Answer ${stageOf(open) === "done" ? "and open it again" : agent.name}` : `Comment on ${label}`;
  return (
    <form ref={box} className="comment" {...NOT_A_DESIGN} onSubmit={(event) => void send(event)}>
      {done.length > 0 && <button type="button" className="old" onClick={() => setShowsDone(!showsDone)}>{showsDone ? "Hide" : "Show"} {done.length} done</button>}
      {shown.length > 0 && (
        <ul ref={list}>
          {shown.map((comment) => {
            const { n, text: said, replies } = comment;
            const stage = stageOf(comment), line = lineOf(comment, agent);
            if (editing === n) return <Edit key={n} said={said} onSave={(words) => alter(comment, "edit", words)} onEnd={stopEditing} />;
            return (
              <li key={n} className={comment === open ? "open" : ""}>
                <button type="button" className="row" onClick={() => onThread(comment === open ? null : n)} aria-expanded={comment === open}>
                  <i className={`dot ${stage}`} />
                  <span>
                    <span title={said}>{comment.pick ? "Picked" : said}</span>
                    {comment !== open && <small className={stage} title={line}>{line}</small>}
                  </span>
                </button>
                {comment === open && (
                  <div className="thread">
                    {replies.map((reply, index) => <p key={index} className={reply.from}><b>{reply.from === "you" ? "You" : agent.name}</b> {reply.text}</p>)}
                    {(stage === "draft" || stage === "waiting" || stage === "working" || (stage === "done" && replies.length === 0)) && <small className={stage}>{line}</small>}
                    <div>
                      {stage === "draft" && <button type="button" className="send" onClick={() => void sendHeld(project, n).then((is) => setFailed(!is))}>Send this one</button>}
                      {!comment.pick && <button type="button" onClick={() => setEditing(n)}>Edit</button>}
                      <button type="button" onClick={() => { onThread(null); void alter(comment, "remove"); }}>Delete</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="new">
        <button type="button" className="fold" onClick={() => (open ? onThread(null) : onOpen(false))} aria-label={open ? "Back to a new comment" : "Hide comments"} title={open ? "Back to a new comment (Esc)" : "Hide comments"}><Icon path={open ? "M9.5 4l-4 4 4 4" : "M4 6.5l4 4 4-4"} /></button>
        <textarea ref={field} rows={1} value={text} placeholder={hint} aria-label={hint} onChange={(event) => type(event.target.value)} onKeyDown={press} />
        {!open && !text && hasOthers && (
          <>
            <button type="button" onClick={onCompare} aria-label="Compare with another design" title="Compare with another design"><Icon path="M2.5 3.5h4.2v9H2.5zM9.3 3.5h4.2v9H9.3z" /></button>
            <button type="button" className={picked ? "picked" : ""} aria-pressed={picked !== undefined} onClick={() => void choose()} aria-label={picked ? "Picked. Take it back" : "Pick this one"} title={picked ? "Picked. Click to take it back" : `Pick this one. ${agent.name} goes on with it`}><Icon path="M3.2 8.6l3.1 3.1 6.5-7" /></button>
          </>
        )}
        {auto
          ? <button type="submit" disabled={!text.trim()} aria-label={`Send to ${agent.name}`} title={`Send to ${agent.name} (Return)`}><Icon path="M8 13V3.5M3.8 7.4 8 3.2l4.2 4.2" /></button>
          : <button type="submit" className="add" disabled={!text.trim()} aria-label="Add the comment" title="Add it, and send it later (Return)"><Icon path="M8 3.2v9.6M3.2 8h9.6" /></button>}
      </div>
      {held > 0 && (
        <button type="button" className="held" onClick={() => void sendAll()} title="Send everything that waits (Command Return)">
          <span>Send {goes === 1 ? "1 comment" : `${goes} comments`} to {agent.name === UNKNOWN ? "the agent" : agent.name}</span><kbd>⌘ Return</kbd>
        </button>
      )}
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
