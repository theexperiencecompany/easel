import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { startRenderer } from "./render.ts";
import "./style.css";

const root = document.getElementById("root") as HTMLElement;
if (location.pathname === "/render") startRenderer(root);
else createRoot(root).render(<App cover={location.search === "?cover"} />);
