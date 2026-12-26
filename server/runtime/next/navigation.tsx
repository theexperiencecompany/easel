import { useMemo, useSyncExternalStore } from "react";

// A design has no real address. This keeps a pretend one, so tabs and links that read it still work.
let address = new URL("http://design.local/");
const listeners = new Set<() => void>();

export function navigate(url: string) {
  address = new URL(url, address);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const useAddress = () => useSyncExternalStore(subscribe, () => address, () => address);

const router = {
  push: navigate, replace: navigate, prefetch: () => {}, refresh: () => {}, back: () => navigate("/"), forward: () => {},
  bfcacheId: "easel",
};

export const useRouter = () => router;
export const usePathname = () => useAddress().pathname;
export const useParams = () => ({});
export const useSelectedLayoutSegment = () => usePathname().split("/")[1] || null;
export const useSelectedLayoutSegments = () => usePathname().split("/").filter(Boolean);
export const useServerInsertedHTML = () => {};
export function useSearchParams() {
  const { search } = useAddress();
  return useMemo(() => new URLSearchParams(search), [search]);
}

export const RedirectType = { push: "push", replace: "replace" } as const;
export function redirect(url: string): never {
  throw new Error(`The design called redirect("${url}")`);
}
export const permanentRedirect = redirect;
export function notFound(): never {
  throw new Error("The design called notFound()");
}
export const unstable_rethrow = () => {};
