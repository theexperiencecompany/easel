// Live editing inside a design. Loaded before React, which looks for the refresh hook when it starts.
import * as refresh from "react-refresh/runtime";

refresh.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;

const { accepted } = __EASEL__;
const address = (url) => url.replace(/\?t=\d+$/, "");

export const register = (file) => (type, id) => refresh.register(type, `${file} ${id}`);
export const signature = refresh.createSignatureFunctionForTransform;

/** Called by every component file once it has run. */
export function accept(url, exports) {
  accepted.add(address(url));
  // An export that is not a component keeps its old value in the files that already read it.
  queueMicrotask(() => {
    if (Object.values(exports).some((value) => value !== null && value !== undefined && !refresh.isLikelyComponentType(value))) accepted.delete(address(url));
  });
}

__EASEL__.update = async ({ type, urls }) => {
  // A design that failed has nothing to patch, and only starting again shows whether the save fixed it.
  if (type === "reload" || document.getElementById("easel-error")) return location.reload();
  const mine = urls.filter((url) => accepted.has(address(url)));
  if (mine.length === 0) return;
  try {
    await Promise.all(mine.map((url) => import(url)));
    refresh.performReactRefresh();
  } catch {
    __EASEL__.failed();
  }
};
