import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { log } from "./log.ts";
import { startRenderer } from "./render.ts";
import "./style.css";

addEventListener("error", ({ error, message }) => log(error instanceof Error ? `${error.message}\n${error.stack}` : message));
addEventListener("unhandledrejection", ({ reason }) => log(reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason)));

const root = document.getElementById("root") as HTMLElement;
if (location.pathname === "/render") startRenderer(root);
else {
  const cover = location.search === "?cover";
  // Before anything reads its colours.
  if (cover) document.documentElement.dataset.cover = "";
  createRoot(root).render(<App cover={cover} />);
}
