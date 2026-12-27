import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { log } from "./log.ts";
import { isInApp } from "./native.ts";
import { startRenderer } from "./render.ts";
import "./style.css";

addEventListener("error", ({ error, message }) => log(error instanceof Error ? `${error.message}\n${error.stack}` : message));
addEventListener("unhandledrejection", ({ reason }) => log(reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason)));

const root = document.getElementById("root") as HTMLElement;
if (location.pathname === "/render") startRenderer(root);
else if (isInApp()) createRoot(root).render(<App />);
else root.innerHTML = '<p class="empty">The Easel app draws this canvas. Open it there with: easel open</p>';
