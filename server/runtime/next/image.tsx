import type { ComponentProps } from "react";

type Source = string | { src: string; width?: number; height?: number } | { default: { src: string } };
type Props = Omit<ComponentProps<"img">, "src"> & {
  src: Source; fill?: boolean; priority?: boolean; preload?: boolean; quality?: number; placeholder?: string;
  blurDataURL?: string; unoptimized?: boolean; loader?: unknown; overrideSrc?: string; onLoadingComplete?: unknown;
};

const base = import.meta.env.BASE_URL.replace(/\/$/, "");

/** next/image as a plain img. Files in public/ are served under the worktree's own path. */
export default function Image({ src, fill, priority, preload, quality, placeholder, blurDataURL, unoptimized, loader, overrideSrc, onLoadingComplete, style, ...rest }: Props) {
  const source = typeof src === "string" ? src : "default" in src ? src.default.src : src.src;
  const size = typeof src === "object" && "width" in src && !fill ? { width: src.width, height: src.height } : {};
  const url = source.startsWith("/") && !source.startsWith(`${base}/`) && !source.startsWith("//") ? base + source : source;
  return <img {...size} {...rest} src={url} style={{ ...(fill ? { position: "absolute", inset: 0, width: "100%", height: "100%" } : {}), color: "transparent", ...style }} />;
}

export function getImageProps(props: Props) {
  return { props: { ...props, src: typeof props.src === "string" ? props.src : "" } };
}
