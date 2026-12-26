import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Annotation } from "agentation";
import { type Project, UserError } from "./projects.ts";

export type Reply = { from: "you" | "agent"; text: string };
/** `draft` is not sent yet, `sent` waits for an agent, `taken` is with one. */
export type State = "draft" | "sent" | "taken" | "done";
type Origin = { component: string | null; source: string | null };
export type Comment = Origin & {
  n: number; status: "open" | "done"; state: State; frame: string | null; text: string; element: string | null; replies: Reply[];
};
/** A comment on one element carries Agentation's annotation. One on a whole design has none. */
type Entry = Origin & { n: number; state: State; frame: string | null; text: string; replies: Reply[]; annotation: Annotation | null };
type Saved = { next: number; session: string; entries: Entry[] };

/** One project's comments. The person writes them, agents take them and mark them done. */
export class Comments {
  readonly #file: string;
  readonly #saved: Saved;
  readonly #onChange: () => void;
  readonly #waiting = new Set<() => void>();
  /** Origins that arrived before their comment: the page sends both at once. */
  readonly #origins = new Map<string, Origin>();

  constructor(project: Project, onChange: () => void = () => {}) {
    this.#onChange = onChange;
    this.#file = path.join(project.dir, "comments.json");
    this.#saved = existsSync(this.#file)
      ? (JSON.parse(readFileSync(this.#file, "utf8")) as Saved)
      : { next: 1, session: randomUUID(), entries: [] };
  }

  get session(): string {
    return this.#saved.session;
  }

  /** What Agentation draws. It drops a comment from the canvas once it is resolved, so it only gets the open ones. */
  get annotations(): Annotation[] {
    return this.#saved.entries.flatMap(({ state, annotation }) => (annotation && state !== "done" ? [annotation] : []));
  }

  list(): Comment[] {
    return this.#saved.entries.map(({ annotation, ...entry }) => ({
      ...entry, status: entry.state === "done" ? "done" : "open", element: annotation?.element ?? null,
    }));
  }

  /** A comment on a whole design. It goes to the agent at once. */
  say(frame: string, text: string) {
    this.#add({ frame, text, component: null, source: null, annotation: null, state: "sent" });
    this.#save();
    this.#wake();
  }

  put(annotation: Annotation): Annotation {
    const saved = { ...annotation, sessionId: this.session, status: "pending" as const };
    const existing = this.#saved.entries.find((entry) => entry.annotation?.id === annotation.id);
    if (existing) Object.assign(existing, { annotation: saved, text: annotation.comment });
    else {
      const origin = this.#origins.get(annotation.id) ?? { component: null, source: null };
      this.#origins.delete(annotation.id);
      this.#add({ frame: frameOf(annotation), text: annotation.comment, ...origin, annotation: saved, state: "draft" });
    }
    this.#save();
    return saved;
  }

  setOrigin(id: string, origin: Origin) {
    const entry = this.#saved.entries.find(({ annotation }) => annotation?.id === id);
    if (!entry) return void this.#origins.set(id, origin);
    Object.assign(entry, origin);
    this.#save();
  }

  edit(id: string, change: Partial<Annotation>): Annotation {
    const entry = this.#saved.entries.find(({ annotation }) => annotation?.id === id);
    if (!entry?.annotation) throw new UserError(404, `No comment ${id}`);
    Object.assign(entry.annotation, change, { id });
    entry.text = entry.annotation.comment;
    this.#save();
    return entry.annotation;
  }

  remove(id: string) {
    this.#saved.entries = this.#saved.entries.filter(({ annotation }) => annotation?.id !== id);
    this.#save();
  }

  done(n: number, note?: string): Entry {
    const entry = this.#find(n);
    entry.state = "done";
    if (note) entry.replies.push({ from: "agent", text: note });
    this.#save();
    return entry;
  }

  reply(n: number, text: string): Entry {
    const entry = this.#find(n);
    entry.replies.push({ from: "agent", text });
    this.#save();
    return entry;
  }

  /** The person pressed Send: every open comment goes to the agent, those it already had included. */
  send() {
    for (const entry of this.#saved.entries) if (entry.state !== "done") entry.state = "sent";
    this.#save();
    this.#wake();
  }

  get waiting(): boolean {
    return this.#waiting.size > 0;
  }

  /** The comments sent since an agent last asked, or null after `timeout`. Each goes to one agent. */
  async wait(timeout: number, signal: AbortSignal): Promise<Comment[] | null> {
    if (!this.#hasSent) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(finish, timeout);
        const waiting = this.#waiting;
        function finish() {
          clearTimeout(timer);
          waiting.delete(finish);
          resolve();
        }
        waiting.add(finish);
        signal.addEventListener("abort", finish);
      });
    }
    if (!this.#hasSent || signal.aborted) return null;
    const taken = new Set<number>();
    for (const entry of this.#saved.entries) {
      if (entry.state !== "sent") continue;
      entry.state = "taken";
      taken.add(entry.n);
    }
    this.#save();
    return this.list().filter(({ n }) => taken.has(n));
  }

  get #hasSent(): boolean {
    return this.#saved.entries.some(({ state }) => state === "sent");
  }

  #wake() {
    for (const wake of this.#waiting) wake();
  }

  #add(entry: Omit<Entry, "n" | "replies">) {
    this.#saved.entries.push({ n: this.#saved.next++, replies: [], ...entry });
  }

  #find(n: number): Entry {
    const entry = this.#saved.entries.find((candidate) => candidate.n === n);
    if (!entry) throw new UserError(404, `No comment ${n}. Run: easel comments`);
    return entry;
  }

  #save() {
    const draft = `${this.#file}.tmp`;
    writeFileSync(draft, JSON.stringify(this.#saved, null, 2));
    renameSync(draft, this.#file);
    this.#onChange();
  }
}

/** The design a comment is on, from the address of the frame it was placed in. */
function frameOf(annotation: Annotation): string | null {
  const url = annotation.frame?.path[0]?.url;
  return url ? (new URL(url).pathname.match(/^\/frame\/[^/]+\/([^/]+)$/)?.[1] ?? null) : null;
}
