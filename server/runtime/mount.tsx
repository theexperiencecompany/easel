import { Component, type ComponentType, createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { PageKnowledge } from "../src/adapter.ts";
import { type Fields, makeProps } from "./props.ts";

declare global {
  var __EASEL__: {
    project: string; frame: string; api: string; publicFiles: string; still: boolean; quick: boolean;
    tell(message: Record<string, unknown>): void;
    show(text: string): void;
    crashed(error: Error): void;
    readable(error: Error): string;
    /** Resolves once nothing has changed for `quiet` ms, or after `patience`. While fonts, pictures or calls are on their way it waits up to `longest`. */
    rest(quiet: number, patience: number, longest: number, callsLongest?: number): Promise<string[]>;
    /** How high the design is now. */
    height?(): number;
    /** Rests, then says the design is ready. */
    settle(quiet: number): Promise<void>;
    /** In a gallery: starts loading what is drawn next. */
    preload?(urls: string[]): void;
    /** In a gallery: resolves once the code of these is there. False when the page has to start over to draw it. */
    load?(items: Item[]): Promise<boolean>;
    /** In a gallery: draws these components and resolves with the page's full height. */
    draw?(items: Item[]): Promise<number>;
    /** In a gallery: where each one is, once the page has that height. */
    pieces?(): Drawn;
  };
}

class Boundary extends Component<{ children: ReactNode; onError(error: Error): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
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
  const { place } = draw(createElement(Design), Providers, __EASEL__.crashed);
  __EASEL__.height = () => Math.ceil(place.getBoundingClientRect().height);
  new ResizeObserver(() => __EASEL__.tell({ type: "size", height: __EASEL__.height?.() })).observe(place);
  void __EASEL__.settle(__EASEL__.quick ? QUICK_QUIET_MS : DESIGN_QUIET_MS);
}

const DESIGN_QUIET_MS = 300;
/** Someone clicked and waits. */
const QUICK_QUIET_MS = 40;
const COMPONENT_QUIET_MS = 32;
/** Animations are already at their end in pictures. What still moves after this runs on a timer and never stops. */
const COMPONENT_PATIENCE_MS = 120;
const COMPONENT_LONGEST_MS = 600;
const COMPONENT_PADDING = 16;

/** One real component with its made-up props. */
export function component(source: Record<string, unknown>, { url, name, fields, seed, props }: Settings): ComponentType {
  const Component = source[name] as ComponentType<Record<string, unknown>>;
  const made = { ...makeProps(fields, seed), ...props };
  const file = url.split("?")[0] ?? "";
  const { parents = {} } = __EASEL__ as PageKnowledge;
  const Parent = Object.entries(parents).find(([end]) => file.endsWith(`/${end}`))?.[1];
  const part = <Component {...made} />;
  return () => <div style={{ padding: COMPONENT_PADDING }}>{Parent ? <Parent name={name}>{part}</Parent> : part}</div>;
}

type Settings = { url: string; name: string; fields: Fields; seed: number; props: Record<string, unknown> };
export type Item = Settings & { frame: string };
/** `redo` are frames that need the page to themselves: they draw over it, or fill it. */
export type Drawn = { pieces: { frame: string; y: number; height: number }[]; redo: string[]; failed: Record<string, string> };

/**
 * Draws many components in one page, for their pictures.
 * Starting a page for each, and waiting for each to come to rest, would take nearly all of the time.
 */
export function gallery(Providers: ComponentType<{ children: ReactNode }>) {
  let places: { frame: string; place: HTMLElement; root: Root; height: number }[] = [];
  let drawn: Drawn;
  const height = (place: HTMLElement) => Math.ceil(place.getBoundingClientRect().height);

  /** What was put on the page outside every component's own place: dialogs, menus, and what they darken the page with. */
  const outsiders = () => [...document.querySelectorAll<HTMLElement>("body > :not(script, style, link, template)")].filter((element) => !places.some(({ place }) => place === element) && element.childElementCount + element.offsetHeight > 0);
  /** A dialog covers its neighbours, so it leaves at once, and gets the page to itself later. */
  const setApart = (index: number) => {
    const [{ frame, place, root }] = places.splice(index, 1) as [(typeof places)[number]];
    root.unmount();
    place.remove();
    drawn.redo.push(frame);
  };

  const known = new Set<string>();
  __EASEL__.preload = (urls: string[]) => {
    const links = urls.filter((url) => !known.has(url)).map((href) => Object.assign(document.createElement("link"), { rel: "modulepreload", href }));
    for (const url of urls) known.add(url);
    document.head.append(...links);
  };

  // The packages can be built anew while a page is open. What it loads after that brings a second React, and nothing draws with two.
  const builds = new Set<string>();
  const note = (entries: PerformanceEntryList) => { for (const { name } of entries) { const build = name.match(/\/lib\/(\w+\/\w+)\//)?.[1]; if (build) builds.add(build); } };
  const loads = new PerformanceObserver((list) => note(list.getEntries()));
  loads.observe({ type: "resource", buffered: true });

  __EASEL__.load = async (items: Item[]) => {
    await Promise.allSettled(items.map(({ url }) => import(url)));
    note(loads.takeRecords());
    return builds.size <= 1;
  };

  __EASEL__.draw = async (items: Item[]) => {
    for (const { root, place } of places) { root.unmount(); place.remove(); }
    document.querySelectorAll("body > :not(script)").forEach((left) => left.remove());
    drawn = { pieces: [], redo: [], failed: {} };
    const alone = items.length === 1;
    const sources = await Promise.all(items.map(({ url }) => import(url).catch((error: Error) => error)));
    places = [];
    for (const [index, item] of items.entries()) {
      const source = sources[index];
      if (source instanceof Error) {
        const { error } = (await (await fetch(`/api/projects/${__EASEL__.project}/why/${item.frame}`)).json()) as { error: string | null };
        drawn.failed[item.frame] = error ?? source.message;
        continue;
      }
      const outside = document.body.childElementCount;
      const fail = (error: Error) => { drawn.failed[item.frame] = __EASEL__.readable(error); };
      let result: ReturnType<typeof draw> | undefined;
      flushSync(() => { result = draw(createElement(component(source, item)), Providers, fail); });
      if (!result) continue;
      // Keeps what is fixed or sticky inside its own component.
      if (!alone) result.place.style.contain = "layout";
      places.push({ frame: item.frame, ...result, height: 0 });
      if (!alone && document.body.childElementCount > outside + 1) setApart(places.length - 1);
    }
    const rest = () => __EASEL__.rest(COMPONENT_QUIET_MS, COMPONENT_PATIENCE_MS, COMPONENT_LONGEST_MS);
    await rest();
    if (!alone) {
      const late = outsiders();
      for (const left of late) {
        const owner = places.findIndex(({ place }) => place === ownerOf(left));
        if (owner >= 0) setApart(owner);
      }
      // What nobody owns could belong to any of them.
      if (outsiders().length > 0) drawn.redo = items.map(({ frame }) => frame);
      else if (late.length > 0) await rest();
    }
    for (const place of places) place.height = height(place.place);
    return Math.ceil(document.documentElement.scrollHeight);
  };

  // Called once the page is as tall as its content. What changed height with it was measuring the window.
  __EASEL__.pieces = () => {
    for (const { frame, place } of places) {
      if (drawn.redo.includes(frame) || drawn.failed[frame]) continue;
      const open = places.length === 1 ? shownBy(outsiders()) : null;
      if (open) {
        drawn.pieces.push({ frame, ...open });
        continue;
      }
      const { top } = place.getBoundingClientRect();
      const known = places.find((candidate) => candidate.frame === frame);
      if (places.length > 1 && known?.height !== height(place)) drawn.redo.push(frame);
      else drawn.pieces.push({ frame, y: Math.round(top), height: Math.max(1, height(place)) });
    }
    return drawn;
  };
  __EASEL__.tell({ type: "gallery" });
}

const OPEN = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=tooltip], [data-radix-popper-content-wrapper]";
const OPEN_MARGIN = 32;

/** The part of the page where a dialog or menu is, with a little around it. The whole page when it does not say what it is. */
function shownBy(outside: HTMLElement[]): { y: number; height: number } | null {
  const visible = (element: Element) => { const { width, height } = element.getBoundingClientRect(); return width > 1 && height > 1; };
  if (!outside.some((element) => [element, ...element.querySelectorAll("*")].some(visible))) return null;
  const rects = outside.flatMap((element) => [element, ...element.querySelectorAll(OPEN)].filter((each) => each.matches(OPEN) && visible(each))).map((element) => element.getBoundingClientRect());
  if (rects.length === 0) return { y: 0, height: innerHeight };
  const top = Math.max(0, Math.floor(Math.min(...rects.map((rect) => rect.top)) - OPEN_MARGIN));
  return { y: top, height: Math.min(innerHeight, Math.ceil(Math.max(...rects.map(({ bottom }) => bottom)) + OPEN_MARGIN)) - top };
}

/** The place of the component that put this on the page, by React's own notes on the element. */
function ownerOf(element: HTMLElement): Element | null {
  for (const each of [element, ...element.querySelectorAll("*")]) {
    const key = Object.keys(each).find((name) => name.startsWith("__reactFiber$"));
    if (!key) continue;
    type Fiber = { return: Fiber | null; stateNode: { containerInfo?: Element } | null };
    let fiber = (each as unknown as Record<string, Fiber>)[key];
    while (fiber?.return) fiber = fiber.return;
    return fiber?.stateNode?.containerInfo ?? null;
  }
  return null;
}

function draw(design: ReactNode, Providers: ComponentType<{ children: ReactNode }>, onError: (error: Error) => void) {
  const place = document.createElement("div");
  place.style.display = "flow-root";
  document.body.append(place);
  const root = createRoot(place, { onCaughtError: () => {} });
  root.render(<Boundary onError={onError}><Providers>{design}</Providers></Boundary>);
  return { root, place };
}
