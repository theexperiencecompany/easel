import type { Barrel } from "./barrels.ts";

/** What Easel must know about a codebase to draw its components. One folder per codebase in server/adapters/. */
export type Adapter = {
  name: string;
  /** The web app inside `root`, or null when this adapter is not for that repo. */
  findApp(root: string): string | null;
  /**
   * Stylesheets every design gets, in order, and folders Tailwind scans for classes. Absolute paths.
   * The scanned classes are added to the last sheet.
   */
  styles(app: string): { sheets: [...string[], string]; sources: string[] };
  /** The app's own import aliases. */
  alias(app: string, root: string): { find: RegExp; replacement: string }[];
  /** How imports of the app's own code start, so they are not taken for packages. */
  ownPrefixes: string[];
  /** Packages designs may use any part of, such as the component library. The rest only carry what the app imports. */
  wholePackages: string[];
  /** Big index files, such as an icon library, that designs should import one file at a time from. */
  barrels(app: string): Barrel[];
  /** A component that wraps every design with the app's providers. */
  providers: string;
  /** Replaces `process.env.X`, so the code reads values that make sense here. */
  env: Record<string, string>;
  /** The API's OpenAPI file, for made-up answers. null when there is none. */
  openapi(root: string): string | null;
  /** The path the API lives under, so sample data can leave it out. */
  apiPrefix: string;
};
