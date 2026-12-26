import mono from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url";
import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import { registerFont } from "./font";

type Options = { variable?: string; fallback?: string[] };

// Shipped with Easel so designs look right offline. A font missing here fails to import, by name.
export const Inter = (options: Options) => registerFont("Inter", [{ url: inter, weight: "100 900" }], options);
export const Geist_Mono = (options: Options) => registerFont("Geist Mono", [{ url: mono, weight: "100 900" }], options);
