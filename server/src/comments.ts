import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Annotation } from "agentation";
import { type Project, UserError } from "./projects.ts";

export type Reply = { from: "you" | "agent"; text: string };
export type Comment = {
  n: number; status: "open" | "done"; frame: string | null; text: string; element: string;
  component: string | null; source: string | null; replies: Reply[];
};
type Origin = { component: string | null; source: string | null };
type Entry = Origin & { n: number; status: "open" | "done"; replies: Reply[]; annotation: Annotation };
type Saved = { next: number; session: string; sent: boolean; entries: Entry[] };

/** One project's comments. Agentation draws and edits them; agents read them and mark them done. */
export class Comments {
  readonly #file: string;
  readonly #saved: Saved;
  readonly #waiting = new Set<() => void>();
  /** Origins that arrived before their comment: the page sends both at once. */
  readonly #origins = new Map<string, Origin>();

  constructor(project: Project) {
    this.#file = path.join(project.dir, "comments.json");
    this.#saved = existsSync(this.#file)
      ? (JSON.parse(readFileSync(this.#file, "utf8")) as Saved)
      : { next: 1, session: randomUUID(), sent: false, entries: [] };
  }

  get session(): string {
    return this.#saved.session;
  }

  /** Agentation drops a comment from the canvas once it is resolved, so it only gets the open ones. */
  get annotations(): Annotation[] {
    return this.#saved.entries.filter(({ status }) => status === "open").map(({ annotation }) => annotation);
  }

  list(): Comment[] {
    return this.#saved.entries.map(({ n, status, component, source, replies, annotation }) => ({
      n, status, component, source, replies, frame: frameOf(annotation), text: annotation.comment, element: annotation.element,
    }));
  }

  put(annotation: Annotation): Annotation {
    const existing = this.#saved.entries.find((entry) => entry.annotation.id === annotation.id);
    const saved = { ...annotation, sessionId: this.session, status: "pending" as const };
    if (existing) existing.annotation = saved;
    else {
      const origin = this.#origins.get(annotation.id) ?? { component: null, source: null };
      this.#origins.delete(annotation.id);
      this.#saved.entries.push({ n: this.#saved.next++, status: "open", ...origin, replies: [], annotation: saved });
    }
    this.#save();
    return saved;
  }

  setOrigin(id: string, origin: Origin) {
    const entry = this.#saved.entries.find(({ annotation }) => annotation.id === id);
    if (!entry) return void this.#origins.set(id, origin);
    Object.assign(entry, origin);
    this.#save();
  }

  edit(id: string, change: Partial<Annotation>): Annotation {
    const entry = this.#saved.entries.find(({ annotation }) => annotation.id === id);
    if (!entry) throw new UserError(404, `No comment ${id}`);
    Object.assign(entry.annotation, change, { id });
    this.#save();
    return entry.annotation;
  }

  remove(id: string) {
    this.#saved.entries = this.#saved.entries.filter(({ annotation }) => annotation.id !== id);
    this.#save();
  }

  done(n: number, note?: string): Annotation {
    const entry = this.#find(n);
    entry.status = "done";
    if (note) entry.replies.push({ from: "agent", text: note });
    this.#save();
    return { ...entry.annotation, status: "resolved", resolvedBy: "agent" };
  }

  reply(n: number, text: string): Annotation {
    const entry = this.#find(n);
    entry.replies.push({ from: "agent", text });
    this.#save();
    return entry.annotation;
  }

  /** The person pressed Send. Kept until an agent has taken it. */
  send() {
    this.#saved.sent = true;
    this.#save();
    for (const wake of this.#waiting) wake();
  }

  get waiting(): boolean {
    return this.#waiting.size > 0;
  }

  /** The open comments once they are sent, or null after `timeout`. One agent takes each Send. */
  async wait(timeout: number, signal: AbortSignal): Promise<Comment[] | null> {
    if (!this.#saved.sent) {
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
    if (!this.#saved.sent || signal.aborted) return null;
    this.#saved.sent = false;
    this.#save();
    return this.list().filter(({ status }) => status === "open");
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
  }
}

/** The design a comment is on, from the address of the frame it was placed in. */
function frameOf(annotation: Annotation): string | null {
  const url = annotation.frame?.path[0]?.url;
  return url ? (new URL(url).pathname.match(/^\/frame\/[^/]+\/([^/]+)$/)?.[1] ?? null) : null;
}
