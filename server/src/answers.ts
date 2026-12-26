import { readFileSync } from "node:fs";
import { type Field, makeAnswer, type Schema } from "../runtime/props.ts";
import { matchSample } from "./sample.ts";

type JsonSchema = {
  $ref?: string; type?: string; format?: string; enum?: (string | number | boolean | null)[]; const?: string | number | boolean | null;
  properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; allOf?: JsonSchema[];
};
type Operation = { responses?: Record<string, { content?: Record<string, { schema?: JsonSchema }> }> };
type OpenApi = { paths: Record<string, Record<string, Operation>>; components?: { schemas?: Record<string, JsonSchema> } };

const DEEPEST = 7;
const KEEP_MS = 5000;

/** Made-up answers for API calls, in the shape the API's own OpenAPI file promises. */
export class Answers {
  readonly #file: string;
  readonly #prefix: string;
  #api: OpenApi | null = null;
  #forget: NodeJS.Timeout | undefined;

  constructor(file: string, prefix: string) {
    this.#file = file;
    this.#prefix = prefix;
  }

  /** undefined when the API has no such call, or it does not say what it answers. */
  make(method: string, pathname: string, seed: number): unknown {
    const api = this.#open();
    const calls: Record<string, JsonSchema> = {};
    for (const [address, operations] of Object.entries(api.paths)) {
      const operation = operations[method.toLowerCase()];
      const good = operation?.responses?.["200"] ?? operation?.responses?.["201"];
      const schema = good?.content?.["application/json"]?.schema;
      if (schema && address.startsWith(this.#prefix)) calls[`${method} ${address.slice(this.#prefix.length).replace(/\{(\w+)\}/g, ":$1")}`] = schema;
    }
    const match = matchSample(calls, method, pathname);
    return match ? makeAnswer(this.#convert(match.answer as JsonSchema, 0), seed, pathname.split("/").filter(Boolean).pop() ?? "") : undefined;
  }

  /** The file is megabytes once parsed, and calls come in bursts, so it is kept for a moment only. */
  #open(): OpenApi {
    clearTimeout(this.#forget);
    this.#forget = setTimeout(() => { this.#api = null; }, KEEP_MS);
    this.#forget.unref();
    this.#api ??= JSON.parse(readFileSync(this.#file, "utf8")) as OpenApi;
    return this.#api;
  }

  #convert(schema: JsonSchema | undefined, depth: number): Schema {
    if (!schema || depth > DEEPEST) return { kind: "literal", values: [null] };
    if (schema.$ref) return this.#convert(this.#open().components?.schemas?.[schema.$ref.split("/").pop() ?? ""], depth);
    if (schema.const !== undefined) return { kind: "literal", values: [schema.const] };
    if (schema.enum) return { kind: "literal", values: schema.enum };
    const options = schema.anyOf ?? schema.oneOf;
    if (options) return { kind: "union", options: options.map((option) => this.#convert(option, depth)) };
    if (schema.allOf) return this.#convert(schema.allOf[0], depth);
    switch (schema.type) {
      case "string": return { kind: "string", ...(schema.format && { format: schema.format }) };
      case "integer": case "number": return { kind: "number" };
      case "boolean": return { kind: "boolean" };
      case "null": return { kind: "literal", values: [null] };
      case "array": return { kind: "array", of: this.#convert(schema.items, depth + 1) };
      default: break;
    }
    if (!schema.properties) return typeof schema.additionalProperties === "object" ? { kind: "record", of: this.#convert(schema.additionalProperties, depth + 1) } : { kind: "object", fields: {} };
    const fields: Record<string, Field> = {};
    for (const [name, property] of Object.entries(schema.properties)) fields[name] = { schema: this.#convert(property, depth + 1), optional: !schema.required?.includes(name) };
    return { kind: "object", fields };
  }
}
