import type { ComponentProps } from "react";
import { navigate } from "./navigation";

type Href = string | { pathname?: string; query?: Record<string, string>; hash?: string };
type Props = Omit<ComponentProps<"a">, "href"> & {
  href: Href; as?: string; replace?: boolean; scroll?: boolean; prefetch?: boolean | null | "auto"; shallow?: boolean;
  passHref?: boolean; legacyBehavior?: boolean; locale?: string | false; transitionTypes?: string[]; onNavigate?: () => void;
};

/** next/link: a link that changes the design's pretend address and never leaves the frame. */
export default function Link({ href, as, replace, scroll, prefetch, shallow, passHref, legacyBehavior, locale, transitionTypes, onNavigate, onClick, ...rest }: Props) {
  const url = typeof href === "string" ? href : `${href.pathname ?? ""}${href.query ? `?${new URLSearchParams(href.query)}` : ""}${href.hash ?? ""}`;
  return (
    <a
      {...rest}
      href={url}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        navigate(url);
      }}
    />
  );
}
