import { existsSync } from "node:fs";
import path from "node:path";
import { changedAt, UserError } from "./projects.ts";

/** The call never gets an answer. */
export class Never {}
/** The call fails. */
export class Fails {
  readonly status: number;
  constructor(status: number) {
    this.status = status;
  }
}

/** What an answer that is a function gets. `frame` is the design that calls, since designs share one data.ts. */
export type SampleRequest = { params: Record<string, string>; query: Record<string, string>; body: unknown; frame: string; never(): Never; fail(status?: number): Fails };
type Samples = Record<string, unknown>;
export type Match = { answer: unknown; params: Record<string, string> };

/** Finds the entry for a call. Keys look like "GET /todos/:id"; an exact path beats one with parameters. */
export function matchSample(samples: Samples, method: string, pathname: string): Match | null {
  const wanted = split(pathname);
  let best: Match | null = null;
  for (const [key, answer] of Object.entries(samples)) {
    const [keyMethod, keyPath = ""] = key.trim().split(/\s+/);
    const parts = split(keyPath);
    if (keyMethod?.toUpperCase() !== method || parts.length !== wanted.length) continue;
    const params: Record<string, string> = {};
    const fits = parts.every((part, index) => {
      const value = wanted[index] as string;
      if (!part.startsWith(":")) return part === value;
      params[part.slice(1)] = value;
      return true;
    });
    if (fits && (!best || Object.keys(params).length < Object.keys(best.params).length)) best = { answer, params };
  }
  return best;
}

const split = (pathname: string) => pathname.split("/").filter(Boolean).map(decodeURIComponent);

/** The answer from the project's data.ts, or undefined when it has none for this call. */
export async function sampleAnswer(dir: string, method: string, url: URL, body: unknown, frame: string): Promise<unknown> {
  const file = path.join(dir, "data.ts");
  if (!existsSync(file)) return undefined;
  // Node runs TypeScript itself. The time in the address makes it read the file again after a save.
  const module = (await import(`${file}?${changedAt(file)}`)) as { default?: Samples };
  if (!module.default) throw new UserError(500, "data.ts has no default export");
  const match = matchSample(module.default, method, url.pathname);
  if (!match) return undefined;
  const { answer, params } = match;
  return typeof answer === "function" ? (await answer({ params, query: Object.fromEntries(url.searchParams), body, frame, never: () => new Never(), fail: (status = 500) => new Fails(status) } satisfies SampleRequest)) ?? null : answer;
}
