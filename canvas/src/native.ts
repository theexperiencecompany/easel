type Message =
  | { type: "snap"; job: string; x: number; y: number; width: number; height: number; path: string }
  | { type: "size"; width: number; height: number };

declare global {
  interface Window {
    webkit?: { messageHandlers: { easel?: { postMessage(message: Message): void } } };
    easelShow?: (id: string) => void;
    easelGo?: (section: string) => void;
    easelSnapped?: (job: string, error: string | null) => void;
    easelSized?: () => void;
  }
}

function send(message: Message) {
  const app = window.webkit?.messageHandlers.easel;
  if (!app) throw new Error("Pictures need the Easel app. This page is open in a browser");
  app.postMessage(message);
}

/** Resizes the hidden web view and waits until it is that size. */
export function resizeView(width: number, height: number): Promise<void> {
  return new Promise((resolve) => {
    window.easelSized = resolve;
    send({ type: "size", width, height });
  });
}

/** Saves the top left `width` by `height` of the page as a PNG at `path`. */
export function snap(job: string, width: number, height: number, path: string): Promise<string | null> {
  return new Promise((resolve) => {
    window.easelSnapped = (finished, error) => { if (finished === job) resolve(error); };
    send({ type: "snap", job, x: 0, y: 0, width, height, path });
  });
}
