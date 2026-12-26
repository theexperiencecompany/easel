export type Face = { url: string; weight?: string; style?: string };

let count = 0;

/** Registers a font the way next/font does and returns its class names. */
export function registerFont(name: string, faces: Face[], options: { variable?: string; fallback?: string[]; weight?: string; style?: string }) {
  const id = `easel-font-${count++}`;
  const family = [`"${name}"`, ...(options.fallback ?? [])].join(", ");
  const css = faces.map(({ url, weight = options.weight, style = options.style }) =>
    `@font-face{font-family:"${name}";src:url("${url}");font-display:block;${weight ? `font-weight:${weight};` : ""}${style ? `font-style:${style};` : ""}}`);
  css.push(`.${id}{font-family:${family}}`);
  if (options.variable) css.push(`.${id}-variable{${options.variable}:${family}}`);
  document.head.append(Object.assign(document.createElement("style"), { textContent: css.join("\n") }));
  return { className: id, variable: `${id}-variable`, style: { fontFamily: family } };
}
