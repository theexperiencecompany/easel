import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { startRenderer } from "./render.ts";
import "./style.css";

// The app has no console, so what goes wrong here is written to the server's log.
const report = (text: string) => void fetch("/api/log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `${location.pathname}: ${text}` }) }).catch(() => {});
addEventListener("error", ({ error, message }) => report(error instanceof Error ? `${error.message}\n${error.stack}` : message));
addEventListener("unhandledrejection", ({ reason }) => report(reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason)));

const root = document.getElementById("root") as HTMLElement;
if (location.pathname === "/render") startRenderer(root);
else createRoot(root).render(<App cover={location.search === "?cover"} />);
