import { Component, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

declare global {
  var __EASEL__: {
    project: string; frame: string; api: string;
    tell(message: Record<string, unknown>): void;
    show(text: string): void;
    crashed(error: Error): void;
    settle(): Promise<void>;
  };
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    __EASEL__.crashed(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Draws a design and tells the canvas its height, so a frame can fit its content. */
export function mount(Design: ComponentType, Providers: ComponentType<{ children: ReactNode }>) {
  if (typeof Design !== "function" && typeof Design !== "object") {
    __EASEL__.show(`${__EASEL__.frame}.tsx has no default export. Add: export default function Design() { ... }`);
    return;
  }
  const root = document.getElementById("easel-root") as HTMLElement;
  root.style.display = "flow-root";
  new ResizeObserver(() => __EASEL__.tell({ type: "size", height: Math.ceil(root.getBoundingClientRect().height) })).observe(root);
  createRoot(root).render(
    <Boundary>
      <Providers>
        <Design />
      </Providers>
    </Boundary>,
  );
  void __EASEL__.settle();
}

// A page that already failed cannot be patched in place, so any saved change reloads it.
if (import.meta.hot) import.meta.hot.on("vite:beforeUpdate", () => { if (document.getElementById("easel-error")) location.reload(); });
