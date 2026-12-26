import { type Face, registerFont } from "./font";

type Options = { src: string | (Omit<Face, "url"> & { path: string })[]; variable?: string; fallback?: string[]; weight?: string; style?: string };

/** next/font/local. Paths are made absolute at compile time by the easel plugin. */
export default function localFont({ src, ...options }: Options) {
  const files = typeof src === "string" ? [{ path: src }] : src;
  const name = new URL(files[0]?.path ?? "font", location.href).pathname.split("/").pop() ?? "font";
  return registerFont(name, files.map(({ path, ...face }) => ({ ...face, url: path })), options);
}
