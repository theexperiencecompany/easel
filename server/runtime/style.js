/** Adds a stylesheet to the page, or replaces it when it was saved. */
export function style(file, css) {
  const known = [...document.querySelectorAll("style[data-file]")].find((element) => element.dataset.file === file);
  const element = known ?? document.createElement("style");
  element.dataset.file = file;
  element.textContent = css;
  if (!known) document.head.append(element);
  __EASEL__.accepted.add(new URL(import.meta.url).pathname.replace(/\/f\/.*$/, `/f${file}`));
}
