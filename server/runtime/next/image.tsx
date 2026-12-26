import type { ComponentProps } from "react";

type Source = string | { src: string; width?: number; height?: number } | { default: { src: string } };
type Props = Omit<ComponentProps<"img">, "src"> & {
  src: Source; fill?: boolean; priority?: boolean; preload?: boolean; quality?: number; placeholder?: string;
  blurDataURL?: string; unoptimized?: boolean; loader?: unknown; overrideSrc?: string; onLoadingComplete?: unknown;
};

/** next/image as a plain img. Files in public/ are served under the worktree's own path. */
export default function Image({ src, fill, priority, preload, quality, placeholder, blurDataURL, unoptimized, loader, overrideSrc, onLoadingComplete, style, ...rest }: Props) {
  const source = typeof src === "string" ? src : "default" in src ? src.default.src : src.src;
  const size = typeof src === "object" && "width" in src && !fill ? { width: src.width, height: src.height } : {};
  const url = /^\/(?!\/|w\/|sample\.svg)/.test(source) ? __EASEL__.publicFiles + source : source;
  // A picture must not be taken before what is on it has loaded.
  const loading = __EASEL__.still ? { loading: "eager" as const } : {};
  return <img {...size} {...rest} {...loading} src={url} style={{ ...(fill ? { position: "absolute", inset: 0, width: "100%", height: "100%" } : {}), color: "transparent", ...style }} />;
}

export function getImageProps(props: Props) {
  return { props: { ...props, src: typeof props.src === "string" ? props.src : "" } };
}
