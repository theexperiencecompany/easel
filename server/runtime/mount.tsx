import { Component, type ComponentType, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { type Fields, makeProps } from "./props.ts";

declare global {
  var __EASEL__: {
    project: string; frame: string; api: string; publicFiles: string;
    tell(message: Record<string, unknown>): void;
    show(text: string): void;
    crashed(error: Error): void;
    /** Waits until nothing has changed for `quiet` ms, then says the design is ready, with whatever `more` adds. */
    settle(quiet: number, more?: () => Record<string, unknown>): Promise<void>;
    /** In a gallery: draws the next component. */
    next?(component: { frame: string; url: string; width: number; name: string; fields: Fields; seed: number; props: Record<string, unknown> }): Promise<void>;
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
  const { place } = draw(createElement(Design), Providers);
  new ResizeObserver(() => __EASEL__.tell({ type: "size", height: Math.ceil(place.getBoundingClientRect().height) })).observe(place);
  void __EASEL__.settle(DESIGN_QUIET_MS);
}

const DESIGN_QUIET_MS = 300;
const COMPONENT_QUIET_MS = 50;
const COMPONENT_PADDING = 16;

/** One real component with its made-up props. */
export function component(source: Record<string, unknown>, { name, fields, seed, props }: { name: string; fields: Fields; seed: number; props: Record<string, unknown> }): ComponentType {
  const Component = source[name] as ComponentType<Record<string, unknown>>;
  const made = { ...makeProps(fields, seed), ...props };
  return () => <div style={{ padding: COMPONENT_PADDING }}><Component {...made} /></div>;
}

/** Draws many components one after another in one page, for their pictures. Starting a page for each would take most of the time. */
export function gallery(Providers: ComponentType<{ children: ReactNode }>) {
  let clear = () => {};
  __EASEL__.next = async ({ frame, url, width, ...settings }) => {
    clear();
    __EASEL__.frame = frame;
    const { root, place } = draw(createElement(component(await import(url), settings)), Providers);
    place.style.width = `${width}px`;
    clear = () => { root.unmount(); place.remove(); document.querySelectorAll("body > :not(script)").forEach((left) => left.remove()); };
    await __EASEL__.settle(COMPONENT_QUIET_MS, () => ({ height: Math.ceil(place.getBoundingClientRect().height) }));
  };
  __EASEL__.tell({ type: "gallery" });
}

function draw(design: ReactNode, Providers: ComponentType<{ children: ReactNode }>) {
  const place = document.createElement("div");
  place.id = "easel-root";
  place.style.display = "flow-root";
  document.getElementById("easel-root")?.remove();
  document.body.append(place);
  const root = createRoot(place);
  root.render(<Boundary><Providers>{design}</Providers></Boundary>);
  return { root, place };
}
