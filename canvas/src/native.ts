export type Piece = { y: number; height: number; path: string };
type Message =
  | { type: "snaps"; job: string; width: number; height: number; pieces: Piece[]; png: boolean }
  | { type: "size"; width: number; height: number; scale: 1 | 2 }
  | { type: "restart" };

declare global {
  interface Window {
    webkit?: { messageHandlers: { easel?: { postMessage(message: Message): void } } };
    easelShow?: (id: string) => void;
    easelGo?: (section: string) => void;
    /** How many frames a second the display shows. Set by the app. */
    easelHertz?: number;
    easelStress?: (only?: string) => void;
    easelSnapped?: (job: string, error: string | null, megabytes: number) => void;
    easelSized?: () => void;
  }
}

function send(message: Message) {
  const app = window.webkit?.messageHandlers.easel;
  if (!app) throw new Error("Pictures need the Easel app. This page is open in a browser");
  app.postMessage(message);
}

/** Resizes the hidden web view, painting `scale` pixels for each of the page's own, and waits until it is that size. */
export function resizeView(width: number, height: number, scale: 1 | 2): Promise<void> {
  return new Promise((resolve) => {
    window.easelSized = resolve;
    send({ type: "size", width, height, scale });
  });
}

/** Asks for a new process for this page. WebKit gives back what drawing used only when the old one ends. */
export const restartPage = () => send({ type: "restart" });

/** Saves many pictures out of one look at the page. The PNG is at 2x and takes most of the time, so it is optional. */
export const snapPieces = (job: string, width: number, height: number, pieces: Piece[], png: boolean) => answered(job, { type: "snaps", job, width, height, pieces, png });

/** What this page's process held after the last picture, in megabytes. */
export let heldMemory = 0;

function answered(job: string, message: Message): Promise<string | null> {
  return new Promise((resolve) => {
    window.easelSnapped = (finished, error, megabytes) => {
      if (finished !== job) return;
      heldMemory = megabytes;
      resolve(error);
    };
    send(message);
  });
}
