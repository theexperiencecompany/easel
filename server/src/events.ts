import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { type WebSocket, WebSocketServer } from "ws";

type Listener = { send(data: unknown, event: string): void };

/**
 * Tells listening pages what changed, by topic.
 * Easel's own pages listen over a WebSocket: a browser allows six plain connections to one server, and event streams would hold them.
 */
export class Hub {
  readonly #topics = new Map<string, Set<Listener>>();
  readonly #sockets = new WebSocketServer({ noServer: true });

  /** `onOpen` runs for each page that connects to `/events/<topic>` and returns what to do when it leaves. */
  attach(http: Server, onOpen: (topic: string) => () => void) {
    http.on("upgrade", (req, socket, head) => {
      const topic = req.url?.match(/^\/events\/([a-z0-9-]+)$/)?.[1];
      if (!topic) return;
      if (!isOwnPage(req)) return socket.destroy();
      this.#sockets.handleUpgrade(req, socket, head, (page: WebSocket) => {
        const leave = this.#listen(topic, { send: (data) => page.send(JSON.stringify(data)) });
        const onLeave = onOpen(topic);
        page.on("close", () => { leave(); onLeave(); });
      });
    });
  }

  /** A server-sent event stream, the form Agentation understands. */
  stream(req: IncomingMessage, res: ServerResponse, topic: string) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(": open\n\n");
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    const leave = this.#listen(topic, { send: (data, event) => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) });
    req.on("close", () => { clearInterval(ping); leave(); });
  }

  send(topic: string, data: unknown, event = "message") {
    for (const listener of this.#topics.get(topic) ?? []) listener.send(data, event);
  }

  has(topic: string): boolean {
    return this.#topics.has(topic);
  }

  get idle(): boolean {
    return this.#topics.size === 0;
  }

  #listen(topic: string, listener: Listener): () => void {
    const listeners = this.#topics.get(topic) ?? new Set();
    this.#topics.set(topic, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#topics.delete(topic);
    };
  }
}

const LOCAL = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

/** Other sites can reach a server on this Mac too, so only requests from Easel's own pages and commands count. */
export function isOwnPage({ headers }: IncomingMessage): boolean {
  return LOCAL.test(headers.host ?? "") && (!headers.origin || LOCAL.test(headers.origin.replace(/^http:\/\//, "")));
}
