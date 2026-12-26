// @ts-nocheck: these imports resolve inside the codebase being drawn, not here.
import { createFormControl } from "react-hook-form";

/** Makes the values GAIA's components take that a package has to make, by `package#Type`. */
export const values = {
  // A real form holding made-up values, so fields can watch and set them.
  "react-hook-form#Control": ([defaultValues]) => createFormControl({ defaultValues }).control,
  // Lays out a few equal columns. A real one measures a scrolling element, which no component here is handed.
  "@tanstack/react-virtual#Virtualizer": (_args, count) => {
    const items = Array.from({ length: count }, (_, index) => ({ index, key: index, size: COLUMN, start: index * COLUMN, end: (index + 1) * COLUMN, lane: 0 }));
    return { getTotalSize: () => count * COLUMN, getVirtualItems: () => items, measureElement: () => {}, scrollToIndex: () => {}, scrollToOffset: () => {}, options: { count, horizontal: true } };
  },
};

const COLUMN = 140;

/**
 * The keys of the API's records by the field that holds them. The generated types only say `string`;
 * `propertyNames` in apps/api/openapi.json says which.
 */
const FEATURES = ["ai_models", "web_search", "page_reading", "code_running", "file_storage", "email", "integrations", "weather", "scanned_documents", "skill_installs", "browser", "voice"];
const PROVIDERS = ["cloudflare", "openrouter", "gemini", "ollama", "custom", "tavily", "exa", "brave", "searxng", "composio", "e2b", "openai", "resend", "cloudinary", "firecrawl", "openweather", "llamaparse", "github"];
/** Engines built into GAIA, which components look up among the providers too. */
const ENGINES = ["duckduckgo", "page_reader", "local_sandbox", "local_disk", "s3_bucket", "local_parser", "public_github", "hosted_browser", "hosted_voice"];

export const recordKeys = { features: FEATURES, providers: [...PROVIDERS, ...ENGINES], custom_presets: ["opencode", "nous"] };
