import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Adapter } from "../../src/adapter.ts";

export const gaia: Adapter = {
  name: "gaia",
  findApp(root) {
    const manifest = path.join(root, "apps/web/package.json");
    if (!existsSync(manifest)) return null;
    const { name } = JSON.parse(readFileSync(manifest, "utf8")) as { name: string };
    return name === "gaia" ? path.dirname(manifest) : null;
  },
  styles: (app) => ({
    sheets: [path.join(app, "src/app/styles/base.css"), path.join(app, "src/app/styles/app.css")],
    sources: [path.join(app, "src"), path.join(app, "../../libs/shared/ts/src")],
  }),
  alias: (app, root) => [
    { find: /^@\//, replacement: `${app}/src/` },
    { find: /^@shared\//, replacement: `${root}/libs/shared/ts/src/` },
    // A workspace package whose exports are its source files, so its types can be read too.
    { find: /^@gaia\/artifacts\//, replacement: `${root}/libs/artifacts/src/` },
    { find: /^@shared-assets\//, replacement: `${root}/libs/shared/assets/` },
    { find: /^@card-kit$/, replacement: `${app}/src/components/card-kit/index.tsx` },
    { find: /^@card-kit\//, replacement: `${app}/src/components/card-kit/` },
  ],
  ownPrefixes: ["@/", "@shared/", "@shared-assets/", "@card-kit"],
  wholePackages: ["@heroui/react"],
  barrels: (app) => [{ name: "@icons", index: path.join(app, "node_modules/@theexperiencecompany/gaia-icons/dist/solid-rounded/index.js") }],
  providers: path.join(import.meta.dirname, "providers.tsx"),
  knowledge: path.join(import.meta.dirname, "knowledge.ts"),
  env: { NEXT_PUBLIC_API_BASE_URL: "globalThis.__EASEL__.api" },
  openapi: (root) => path.join(root, "apps/api/openapi.json"),
  apiPrefix: "/api/v1",
};
