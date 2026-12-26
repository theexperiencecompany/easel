import type { Annotation } from "agentation";

/** Where a commented element comes from: its components, and the compiled place that drew it. The server finds the source line. */
export type Origin = { component: string | null; compiled: { url: string; line: number; column: number } | null };

type Fiber = { return: Fiber | null; _debugOwner?: Fiber | null; _debugStack?: Error | null; type: unknown };

const FRAME = /(https?:\/\/[^\s)]+?):(\d+):(\d+)\)?$/;
const OWNERS_SHOWN = 4;

export function findOrigin(annotation: Annotation): Origin {
  const element = commentedElement(annotation);
  const key = element && Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  if (!key) return { component: null, compiled: null };

  const names: string[] = [];
  let compiled: Origin["compiled"] = null;
  // React records who drew each element and where. Library elements are skipped until the app's own code appears.
  for (let fiber: Fiber | null | undefined = (element as unknown as Record<string, Fiber>)[key]; fiber; fiber = fiber._debugOwner) {
    const place = appPlace(fiber._debugStack?.stack);
    const name = componentName(fiber.type);
    if (!compiled && place) {
      compiled = place;
      if (name) names.push(name);
    } else if (compiled && name && place) names.push(name);
    if (names.length === OWNERS_SHOWN) break;
  }
  return { component: names.reverse().join(" > ") || null, compiled };
}

function commentedElement({ frame }: Annotation): Element | null {
  const entry = frame?.path[0];
  const page = entry?.id ? (document.getElementById(entry.id) as HTMLIFrameElement | null)?.contentWindow : null;
  if (!frame || !page) return null;
  const { scrollX, scrollY } = frame.fixed ? { scrollX: 0, scrollY: 0 } : page;
  return page.document.elementFromPoint(frame.x - scrollX, frame.y - scrollY);
}

function appPlace(stack: string | undefined): Origin["compiled"] {
  for (const line of stack?.split("\n") ?? []) {
    const [, url, row, column] = line.trim().match(FRAME) ?? [];
    if (url && !/\/w\/\w+\/lib\/|\/node_modules\/|\/server\/(runtime|adapters)\//.test(url)) return { url, line: Number(row), column: Number(column) };
  }
  return null;
}

function componentName(type: unknown): string | null {
  if (typeof type === "function") return (type as { displayName?: string }).displayName ?? type.name ?? null;
  if (typeof type !== "object" || type === null) return null;
  const { displayName, render, type: inner } = type as { displayName?: string; render?: unknown; type?: unknown };
  return displayName ?? componentName(render ?? inner);
}
