import { type ComponentType, lazy, type ReactNode, Suspense } from "react";

type Loaded = ComponentType<object> | { default: ComponentType<object> };
type Options = { loading?: (state: { isLoading: boolean; error: null }) => ReactNode; loader?: () => Promise<Loaded> };

/** next/dynamic: loads the component when it is first drawn. */
export default function dynamic(load: (() => Promise<Loaded>) | Options, options: Options = {}) {
  const loader = typeof load === "function" ? load : load.loader;
  const loading = options.loading ?? (typeof load === "function" ? undefined : load.loading);
  if (!loader) throw new Error("next/dynamic was called without a loader");
  const Lazy = lazy(async () => {
    const loaded = await loader();
    return "default" in loaded ? loaded : { default: loaded as ComponentType<object> };
  });
  return function Dynamic(props: object) {
    return <Suspense fallback={loading?.({ isLoading: true, error: null }) ?? null}><Lazy {...props} /></Suspense>;
  };
}
