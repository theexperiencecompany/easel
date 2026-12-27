import type { Comment } from "./layout.ts";

/** Where a comment is. The app draws a dot in the same order of colours on each design. */
export const STAGES = ["waiting", "working", "answered", "draft", "done"] as const;
export type Stage = (typeof STAGES)[number];

/** `answered` is one the agent said something about without closing it: the person's turn. */
export function stageOf({ state, replies }: Comment): Stage {
  if (state === "done") return "done";
  if (state === "draft") return "draft";
  if (state === "sent") return "waiting";
  return replies.at(-1)?.from === "agent" ? "answered" : "working";
}

/** What an agent is called that did not say its name. */
export const UNKNOWN = "The agent";
export type Agent = { name: string; isListening: boolean; isBusy: boolean };

/** One line that says where a comment is, or what was said last. */
export function lineOf(comment: Comment, agent: Agent): string {
  const last = comment.replies.at(-1)?.text;
  switch (stageOf(comment)) {
    case "draft": return comment.replies.at(-1)?.from === "you" ? "Your answer is not sent yet" : comment.changed ? "Your change is not sent yet" : "Not sent yet";
    case "done": return last ? `Done: ${last}` : "Done";
    case "answered": return `${agent.name}: ${last}`;
    case "working": return `${agent.name} is working on it`;
    case "waiting": return agent.isListening ? `Going to ${agent.name}` : agent.isBusy ? `Sent. ${agent.name} gets it after what it does now` : "Sent. No agent is listening yet";
  }
}

export const count = (comments: Comment[], stage: Stage) => comments.filter((comment) => stageOf(comment) === stage).length;

/** The stage that needs attention most, of a design's comments, as its place in STAGES. Null when all are done. */
export function markOf(comments: Comment[]): number | null {
  for (const stage of ["answered", "draft", "waiting", "working"] as const) if (count(comments, stage) > 0) return STAGES.indexOf(stage);
  return null;
}

const post = (path: string, body: object) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(({ ok }) => ok, () => false);
/** These are true when the server has it. */
export const say = (project: string, frame: string, text: string) => post(`/api/projects/${project}/say`, { frame, text });
/** Sends what was held back: these comments, or all of them. */
export const sendHeld = (project: string, ...only: number[]) => post(`/api/projects/${project}/send`, { only });
export const setAuto = (project: string, on: boolean) => post(`/api/projects/${project}/auto`, { on });
/** Says that this design is the one, instead of the others in its section. */
export const pick = (project: string, frame: string) => post(`/api/projects/${project}/say`, { frame, pick: true });
export const pickOf = (comments: Comment[], frame: string) => comments.find((comment) => comment.pick && comment.frame === frame);
export const change = (project: string, n: number, what: "edit" | "answer" | "remove", text?: string) => post(`/api/projects/${project}/comments/${n}/${what}`, text === undefined ? {} : { text });
