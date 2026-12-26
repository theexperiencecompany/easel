import type { ComponentType, ReactElement } from "react";
import type { Knowledge } from "../runtime/props.ts";
import type { Barrel } from "./barrels.ts";

/** A wrapper for the parts of a family that only work inside a parent. `name` is the part's export. */
export type Parent = ComponentType<{ name: string; children: ReactElement }>;
/**
 * What a codebase knows that only its page can use. The `knowledge` module sets these on `globalThis.__EASEL__`.
 * `parents` is by the end of a source file's path.
 */
export type PageKnowledge = Knowledge & { parents?: Record<string, Parent> };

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
  /** A module whose default export wraps every design with the app's providers. */
  providers: string;
  /**
   * A module that sets the PageKnowledge. Only loaded where components are drawn with made-up props.
   * What it imports may be missing: a branch can be older than Easel, and then only the components that need it fail.
   */
  knowledge: string;
  /** Replaces `process.env.X`, so the code reads values that make sense here. */
  env: Record<string, string>;
  /** The API's OpenAPI file, for made-up answers. null when there is none. */
  openapi(root: string): string | null;
  /** The path the API lives under, so sample data can leave it out. */
  apiPrefix: string;
};
