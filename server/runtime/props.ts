/** What values a prop can take, read from TypeScript or from the API's schema. */
export type Schema =
  | { kind: "string"; format?: string }
  | { kind: "number" }
  | { kind: "boolean" }
  | { kind: "literal"; values: (string | number | boolean | null)[] }
  | { kind: "array"; of: Schema }
  | { kind: "tuple"; items: Schema[] }
  | { kind: "object"; fields: Record<string, Field> }
  | { kind: "record"; of: Schema }
  | { kind: "union"; options: Schema[] }
  | { kind: "function"; returns: Schema }
  | { kind: "node" }
  | { kind: "component" }
  | { kind: "date" }
  | { kind: "ref" }
  | { kind: "nothing" }
  /** A required value whose type could not be read. */
  | { kind: "unknown" };
export type Field = { schema: Schema; optional: boolean };
export type Fields = Record<string, Field>;

/** The first variations are the ones designs usually break on. After those, everything is random. */
const STYLES = ["typical", "minimal", "long text", "empty lists"] as const;
type Style = (typeof STYLES)[number] | "random";

const WORDS = "launch review draft invoice travel weekly budget garden meeting notes supplier contract photo recipe dentist flight parcel birthday report plumber podcast library interview lease roadmap backlog handover museum tickets".split(" ");
const PEOPLE = ["Maya Chen", "Jonas Weber", "Amara Okafor", "Luis Ortega", "Priya Nair", "Tom Becker", "Yuki Tanaka", "Elena Rossi"];
const SENTENCES = [
  "Send the signed copy back before Friday.", "The supplier moved the delivery to next week.", "Two people have not answered yet.",
  "Compare the three quotes and pick one.", "Everything is booked, only the seats are left.", "The first draft is ready to read.",
];
/** Served by Easel. Short, because some components show the address itself. */
const PICTURE = "/sample.svg";
/** Made-up dates sit around this one, so the same seed always draws the same thing. */
const NOW = Date.UTC(2026, 11, 27, 9, 30);
const HOUR = 3_600_000;
const DEEPEST = 7;
const MOST_VARIATIONS = 8;

/** The same seed always gives the same numbers. */
export function randomFrom(text: string): () => number {
  let state = 2166136261;
  for (let index = 0; index < text.length; index++) state = Math.imul(state ^ text.charCodeAt(index), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const styleOf = (seed: number): Style => STYLES[seed] ?? "random";

/** Props with a short list of values, such as a status. Variations walk through them, since they change the look most. */
function choices(fields: Fields): [string, (string | number | boolean | null)[]][] {
  return Object.entries(fields).flatMap(([name, { schema }]) => {
    if (schema.kind === "boolean" && /^(is|has|show|can|should)|ed$|ing$|^(open|active|selected|loading|compact)$/.test(name)) return [[name, [false, true]]];
    return schema.kind === "literal" && schema.values.length > 1 ? [[name, schema.values]] : [];
  });
}

/** How many variations show something new: enough for every value of the longest choice, and one for a component without props. */
export function countVariations(fields: Fields, wanted: number): number {
  if (Object.values(fields).every(({ schema }) => schema.kind === "function" || schema.kind === "nothing")) return 1;
  return Math.max(wanted, Math.min(MOST_VARIATIONS, ...[Math.max(0, ...choices(fields).map(([, values]) => values.length))]));
}

/** What one variation shows, in a few words: `long text, status: done`. */
export function describeVariation(fields: Fields, seed: number): string {
  const chosen = choices(fields).slice(0, 2).map(([name, values]) => {
    const value = values[seed % values.length];
    return typeof value === "boolean" ? (value ? name : null) : `${name}: ${value}`;
  });
  return [styleOf(seed), ...chosen.filter((text) => text !== null)].join(", ");
}

export function makeProps(fields: Fields, seed: number): Record<string, unknown> {
  const chosen = new Map(choices(fields).map(([name, values]) => [name, values[seed % values.length]]));
  return makeObject(fields, new Maker(`${seed}`, styleOf(seed)), 0, chosen);
}

export const makeAnswer = (schema: Schema, seed: number, name: string): unknown => new Maker(`${seed}/${name}`, styleOf(seed)).make(schema, name, 1);

function makeObject(fields: Fields, maker: Maker, depth: number, chosen?: Map<string, unknown>): Record<string, unknown> {
  const made: Record<string, unknown> = {};
  for (const [name, { schema, optional }] of Object.entries(fields)) {
    if (chosen?.has(name)) made[name] = chosen.get(name);
    else if (!optional || maker.keepsOptional(depth)) made[name] = maker.make(schema, name, depth + 1);
  }
  return made;
}

class Maker {
  readonly #random: () => number;
  readonly #style: Style;

  constructor(seed: string, style: Style) {
    this.#random = randomFrom(seed);
    this.#style = style;
  }

  keepsOptional(depth: number): boolean {
    if (this.#style === "minimal" || depth >= DEEPEST) return false;
    return this.#style === "random" ? this.#random() < 0.6 : true;
  }

  make(schema: Schema, name: string, depth: number): unknown {
    switch (schema.kind) {
      case "string": return this.#text(name, schema.format);
      case "number": return this.#number(name);
      case "boolean": return this.#random() < 0.5;
      case "literal": return this.#pick(schema.values);
      case "array": return depth >= DEEPEST ? [] : Array.from({ length: this.#count() }, () => this.make(schema.of, singular(name), depth + 1));
      case "tuple": return schema.items.map((item) => this.make(item, name, depth + 1));
      case "object": return makeObject(schema.fields, this, depth);
      case "record": return depth >= DEEPEST ? {} : Object.fromEntries(Array.from({ length: this.#count() }, () => [this.#pick(WORDS), this.make(schema.of, name, depth + 1)]));
      case "union": return this.make(this.#option(schema.options, depth), name, depth);
      case "function": {
        const { returns } = schema;
        return () => (returns.kind === "nothing" ? undefined : this.make(returns, name, depth + 1));
      }
      case "node": return this.#text(name === "children" ? "label" : name);
      case "component": return Placeholder;
      case "date": return new Date(this.#time());
      case "ref": return { current: null };
      case "nothing": return undefined;
      case "unknown": return this.#anything(name);
    }
  }

  /** Most often a translation function, so it can be called, and its methods too. */
  #anything(name: string): unknown {
    if (/^(href|to|url|link|src)$/i.test(name)) return "/sample";
    if (/^(children|title|label|text|name|content|description)$/i.test(name)) return this.#text(name);
    const say = (key?: unknown) => (typeof key === "string" ? words(key) : this.#title());
    return Object.assign(say, { rich: say, markup: say, has: () => true, raw: () => [] });
  }

  /** Prefers something to show over null, except in the minimal variation. */
  #option(options: Schema[], depth: number): Schema {
    const empty = options.find(({ kind, ...rest }) => kind === "nothing" || (kind === "literal" && "values" in rest && (rest.values as unknown[]).every((value) => value === null)));
    if (empty && (this.#style === "minimal" || depth >= DEEPEST)) return empty;
    const full = options.filter((option) => option !== empty);
    return this.#pick(full.length > 0 ? full : options);
  }

  #count(): number {
    if (this.#style === "empty lists") return 0;
    if (this.#style === "minimal") return 1;
    if (this.#style === "long text") return 6;
    return this.#style === "typical" ? 3 : Math.floor(this.#random() * 6);
  }

  #number(name: string): number {
    if (/timestamp|_ms$|At$|epoch/.test(name)) return this.#time();
    if (/percent|progress/i.test(name)) return Math.round(this.#random() * 100);
    if (/threshold|opacity|ratio|amount|volume|intensity|share|^(lat|lng|latitude|longitude)$/i.test(name)) return Math.round(this.#random() * 100) / 100;
    if (/decimals|digits|precision|radius|gap|padding/i.test(name)) return Math.floor(this.#random() * 3);
    if (/delay|duration|interval|timeout/i.test(name)) return /^(delay|duration)$/.test(name) ? 0.3 : 300;
    if (/(size|width|height)$/i.test(name)) return 24;
    // How many of something to draw. A big one would draw for ever.
    if (/count|length|rows|columns|cols|items|lines|steps|limit|depth|level|index|page|max|min|^n$/i.test(name)) return Math.floor(this.#random() * 6) + 1;
    return Math.floor(this.#random() * (this.#style === "long text" ? 9_000 : 40));
  }

  #time(): number {
    return NOW + Math.round((this.#random() - 0.5) * 240) * HOUR;
  }

  #text(name: string, format?: string): string {
    if (format === "date" || format === "date-time" || /(_at|At|date|Date|_time|timestamp|deadline)$|^(time|when|day|start|end|since|until|created|updated|published|modified|expires|due|joined)$|(last|next)_?(run|seen|used|active|sync)/i.test(name)) {
      const text = new Date(this.#time()).toISOString();
      return format === "date" ? text.slice(0, 10) : text;
    }
    if (/^(id|key|uuid|slug)$|(_id|Id|_key|Key)$/.test(name)) return Math.floor(this.#random() * 0xffffffffff).toString(16).padStart(12, "0");
    if (/class(name)?$/i.test(name)) return "";
    if (/currency/i.test(name)) return "USD";
    if (/^(language|lang)$/i.test(name)) return "typescript";
    if (/locale/i.test(name)) return "en";
    if (/margin|padding|radius|(width|height|size)$/i.test(name)) return "16px";
    if (/colou?r$/i.test(name)) return this.#pick(["#5b7fff", "#f0a04b", "#5fd27f", "#e4678b"]);
    if (/email/i.test(name)) return `${this.#pick(PEOPLE).toLowerCase().replace(" ", ".")}@example.com`;
    if (/(image|avatar|picture|photo|thumbnail|icon|logo|favicon|src)(_?ur[il])?$/i.test(name)) return PICTURE;
    if (format === "uri" || /(ur[il]|href|link)$/i.test(name)) return `https://example.com/${this.#pick(WORDS)}`;
    if (/timezone/i.test(name)) return "Europe/Berlin";
    if (/^(author|user|sender|from|assignee|owner|person|full_?name|user_?name|display_?name)$/i.test(name)) return this.#pick(PEOPLE);
    if (/content|description|body|message|summary|text|reason|prompt|details|subtitle|note/i.test(name)) return this.#sentences(this.#style === "long text" ? 6 : this.#style === "minimal" ? 1 : 2);
    return this.#title();
  }

  #sentences = (count: number) => Array.from({ length: count }, () => this.#pick(SENTENCES)).join(" ");

  #title(): string {
    const count = this.#style === "long text" ? 14 : this.#style === "minimal" ? 1 : 2 + Math.floor(this.#random() * 3);
    const text = Array.from({ length: count }, () => this.#pick(WORDS)).join(" ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  #pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.#random() * from.length)] as T;
  }
}

/** `hero.titleLine` as "Title line". */
const words = (key: string) => {
  const text = (key.split(".").pop() ?? key).replace(/([a-z])([A-Z])|[_-]/g, "$1 $2").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const singular = (name: string) => name.replace(/ies$/, "y").replace(/s$/, "");

/** Stands in for a component passed as a prop, such as an icon. Draws nothing. */
const Placeholder = () => null;
