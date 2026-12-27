import type { Camera } from "./layout.ts";
import type { Told } from "./surface.ts";

/** How far something can still scroll: up, left, down and right. */
export type Room = [number, number, number, number];
export type Piece = { y: number; height: number; path: string };
type Message =
  | { type: "snaps"; job: string; width: number; height: number; pieces: Piece[]; png: boolean }
  | { type: "cover"; job: string; width: number; height: number; path: string; scene: Told; camera: Camera }
  | { type: "size"; width: number; height: number; scale: 1 | 2 }
  | { type: "restart" }
  | ({ type: "scene" } & Told)
  | { type: "claim"; designs: number[][]; boxes: number[][]; all: boolean; slides: boolean; /** What two fingers do is for the page as well. */ keeps: boolean }
  | { type: "go"; name: string }
  | { type: "focus"; name: string | null }
  | { type: "scrolls"; room: Room };

declare global {
  interface Window {
    webkit?: { messageHandlers: { easel?: { postMessage(message: Message): void } } };
    easelShow?: (id: string) => void;
    /** The canvas came to rest here. */
    easelRested?: (camera: Camera & { turn: number }) => void;
    /** A design was clicked, or the canvas beside them. */
    /** The canvas begins to move, and takes the page along. */
    easelLeaves?: () => void;
    /** Returns whether what is typed next is for this page. */
    easelPicked?: (name: string | null) => boolean;
    /** Designs stay pictures, whatever is clicked. */
    easelPicturesOnly?: boolean;
    easelModeChanged?: () => void;
    easelSnapped?: (job: string, error: string | null, megabytes: number) => void;
    easelSized?: () => void;
  }
}

export const isInApp = () => window.webkit?.messageHandlers.easel !== undefined;

export function send(message: Message) {
  const app = window.webkit?.messageHandlers.easel;
  if (!app) throw new Error("This page needs the Easel app. It is open in a browser");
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

/** Has the app draw a whole canvas and save that. */
export const drawCover = (job: string, width: number, height: number, path: string, scene: Told, camera: Camera) => answered(job, { type: "cover", job, width, height, path, scene, camera });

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
