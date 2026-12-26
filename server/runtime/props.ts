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
  | { kind: "map"; key: Schema; of: Schema }
  | { kind: "set"; of: Schema }
  /** A type of a package or the browser, by `package#Name`. Only what the page knows how to make can be made. */
  | { kind: "external"; name: string; args: Schema[] }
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

/** What a codebase's adapter tells the maker, through the page it draws in. */
export type Knowledge = {
  /** Makes a value of an external type, by `package#Name`. `args` are made-up values of its type arguments. */
  values?: Record<string, (args: unknown[], count: number) => unknown>;
  /** The keys a record really has, by the name of the prop that holds it. */
  recordKeys?: Record<string, string[]>;
};

const knowledge = (): Knowledge => (globalThis as { __EASEL__?: Knowledge }).__EASEL__ ?? {};

/** Browser values any codebase may ask for. */
const BROWSER: NonNullable<Knowledge["values"]> = {
  ImageBitmap: () => Object.assign(document.createElement("canvas"), { width: 600, height: 200 }),
};

const factory = (name: string) => knowledge().values?.[name] ?? BROWSER[name];
/** An external type nothing can make counts as one that could not be read. */
const known = (schema: Schema) => schema.kind !== "external" || Boolean(factory(schema.name));

type Style = "typical" | "minimal" | "long text" | "empty lists" | "random";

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
/** API answers follow the seed of the frame that asks, typical first. */
const ANSWER_STYLES: Style[] = ["typical", "minimal", "long text", "empty lists"];
/** As long as MongoDB's ids, which code that checks an id's shape asks for. */
const DATABASE_ID_LENGTH = 24;
const MOST_VARIATIONS = 24;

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

type Value = string | number | boolean | null;
type Variation = { style: Style; set: [string, Value][]; label: string };

/** Booleans that change how a thing looks, by name. */
const STATE = /^(is|has|show|can|should)[A-Z]|ed$|ing$|^(open|active|selected|loading|compact|invalid|visible|interactive|fullWidth)$/;
/** Open things are typically open, or there would be nothing to look at. */
const OPEN = /^(open|isOpen|visible|isVisible)$/;

/** What changes a look most comes first, so it is what stays when there are too many to show. */
const FIRST = [/variant$/i, /size$/i, /(colou?r|status|state|tone|type|kind)$/i];
const rank = (name: string, values: Value[]) => {
  const at = FIRST.findIndex((pattern) => pattern.test(name));
  return at >= 0 ? at : FIRST.length + (typeof values[0] === "boolean" ? 0 : 1);
};

/** Props with a short list of values, such as a status. The first value of each is the typical one. */
function choices(fields: Fields): [string, Value[]][] {
  return Object.entries(shown(fields)).flatMap(([name, { schema }]): [string, Value[]][] => {
    if (schema.kind === "boolean" && STATE.test(name)) return [[name, OPEN.test(name) ? [true, false] : [false, true]]];
    return schema.kind === "literal" && schema.values.length > 1 ? [[name, schema.values]] : [];
  }).sort(([a, some], [b, other]) => rank(a, some) - rank(b, other));
}

/** `asChild` hands the look to the one element given as a child, which made-up content is not. */
const shown = ({ asChild, ...fields }: Fields): Fields => fields;

/** Whether any prop holds something of this kind, however deep. */
function holds(schema: Schema, wanted: (schema: Schema, name: string) => boolean, name = "", depth = 0): boolean {
  if (wanted(schema, name)) return true;
  if (depth >= DEEPEST) return false;
  const inside: [Schema, string][] = schema.kind === "object" ? Object.entries(schema.fields).map(([key, field]) => [field.schema, key])
    : schema.kind === "union" ? schema.options.map((option) => [option, name])
    : schema.kind === "tuple" ? schema.items.map((item) => [item, name])
    : schema.kind === "array" || schema.kind === "record" || schema.kind === "set" || schema.kind === "map" ? [[schema.of, name]] : [];
  return inside.some(([next, key]) => holds(next, wanted, key, depth + 1));
}

/** Text a person reads, as opposed to ids, classes and addresses. */
const isText = (schema: Schema, name: string) => (schema.kind === "node" || schema.kind === "string") && !/(class(name)?|^id|Id|_id|[kK]ey|ur[il]|href|src)$/.test(name);
const isList = (schema: Schema) => schema.kind === "array" || schema.kind === "set" || schema.kind === "map" || schema.kind === "record";

/**
 * The variations worth a picture each: the typical one, one for every other value of every choice, changing only that,
 * then content at its extremes, for a component that has content which can show it.
 */
function variations(fields: Fields): { listed: Variation[]; varies: boolean } {
  const chosen = choices(fields);
  const own = Object.entries(shown(fields)).filter(([name]) => !chosen.some(([each]) => each === name));
  const typical: [string, Value][] = chosen.map(([name, values]) => [name, values[0] as Value]);
  const listed: Variation[] = [{ style: "typical", set: typical, label: "typical" }];
  for (const [name, values] of chosen) {
    for (const value of values.slice(1)) {
      const label = value === true ? name : `${name}: ${value ?? "none"}`;
      listed.push({ style: "typical", set: typical.map(([each, usual]) => [each, each === name ? value : usual]), label });
    }
  }
  const content: Schema = { kind: "object", fields: Object.fromEntries(own) };
  const text = holds(content, isText);
  const lists = holds(content, isList);
  const optional = own.some(([, field]) => field.optional && field.schema.kind !== "function" && field.schema.kind !== "external");
  if (optional) listed.push({ style: "minimal", set: typical, label: "minimal" });
  if (text) listed.push({ style: "long text", set: typical, label: "long text" });
  if (lists) listed.push({ style: "empty lists", set: typical, label: "empty lists" });
  return { listed, varies: text || lists || holds(content, (schema) => schema.kind === "number" || schema.kind === "date") };
}

/** How many variations show something new: all of the listed ones, then random content up to `wanted`. */
export function countVariations(fields: Fields, wanted: number): number {
  const { listed, varies } = variations(fields);
  return Math.min(MOST_VARIATIONS, varies ? Math.max(wanted, listed.length) : listed.length);
}

/** What one variation shows that the typical one does not: `variant: ghost`. */
export function describeVariation(fields: Fields, seed: number): string {
  const { listed } = variations(fields);
  const label = listed[seed]?.label ?? "random";
  const left = listed.length - MOST_VARIATIONS;
  return left > 0 && seed === MOST_VARIATIONS - 1 ? `${label} (${left} more left out)` : label;
}

export function makeProps(fields: Fields, seed: number): Record<string, unknown> {
  const listed = variations(fields).listed[seed];
  const set = listed?.set ?? choices(fields).map(([name, values]): [string, Value] => [name, values[seed % values.length] as Value]);
  // A choice's picture differs from the typical one in that choice only, so it is made from the same numbers.
  return makeObject(fields, new Maker(listed?.style === "typical" ? "0" : `${seed}`, listed?.style ?? "random"), 0, new Map(set));
}

export const makeAnswer = (schema: Schema, seed: number, name: string): unknown => new Maker(`${seed}/${name}`, ANSWER_STYLES[seed] ?? "random").make(schema, name, 1);

function makeObject(fields: Fields, maker: Maker, depth: number, chosen?: Map<string, unknown>): Record<string, unknown> {
  const made: Record<string, unknown> = {};
  for (const [name, { schema, optional }] of Object.entries(fields)) {
    if (name === "asChild") continue;
    if (chosen?.has(name)) made[name] = chosen.get(name);
    else if (optional && !known(schema)) continue;
    else if (!optional || maker.keepsOptional(depth)) made[name] = maker.make(schema, name, depth + 1);
  }
  // Beside a day of its own, a start or an end is the time on that day: "14:30".
  for (const name of "date" in fields ? ["start", "end"] : []) {
    const value = made[name];
    if (typeof value === "string" && !Number.isNaN(Date.parse(value))) made[name] = value.slice(11, 16);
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
      // Things are mostly there to be used. Saying they are not takes a reason that was not made up with it.
      case "boolean": return name === "available" || this.#random() < 0.5;
      case "literal": return this.#pick(schema.values);
      case "array": {
        if (depth >= DEEPEST || !known(schema.of)) return [];
        const made = Array.from({ length: this.#count() }, () => this.make(schema.of, singular(name), depth + 1));
        // A list of a few named values names each once, and may well be used as keys.
        if (schema.of.kind === "literal") return [...new Set(made)];
        // Numbers too are often keys. Moving a repeat keeps the length, which a neighbouring list may match.
        if (schema.of.kind === "number") return made.reduce<number[]>((all, each) => { let free = each as number; while (all.includes(free)) free++; return [...all, free]; }, []);
        // Likewise things told apart by a named `key`.
        return schema.of.kind === "object" && schema.of.fields.key?.schema.kind === "literal" ? [...new Map(made.map((item) => [(item as { key?: unknown }).key, item])).values()] : made;
      }
      case "tuple": return schema.items.map((item) => this.make(item, name, depth + 1));
      case "object": return makeObject(schema.fields, this, depth);
      case "record": {
        if (depth >= DEEPEST || !known(schema.of)) return {};
        const keys = knowledge().recordKeys?.[name] ?? Array.from({ length: this.#count() }, () => this.#pick(WORDS));
        return Object.fromEntries(keys.map((key) => [key, this.make(schema.of, name, depth + 1)]));
      }
      case "map": return new Map(depth >= DEEPEST || !known(schema.of) ? [] : Array.from({ length: this.#count() }, () => [this.make(schema.key, "key", depth + 1), this.make(schema.of, name, depth + 1)] as const));
      case "set": return new Set(depth >= DEEPEST || !known(schema.of) ? [] : Array.from({ length: this.#count() }, () => this.make(schema.of, singular(name), depth + 1)));
      case "external": {
        const make = factory(schema.name);
        return make ? make(schema.args.map((arg) => this.make(arg, name, depth + 1)), this.#count()) : this.#anything(name);
      }
      case "union": {
        const options = schema.options.filter(known);
        if (options.length === 0) return this.#anything(name);
        return options.length === 1 ? this.make(options[0] as Schema, name, depth) : this.make(this.#option(options, depth), name, depth);
      }
      case "function": {
        const { returns } = schema;
        return () => (returns.kind === "nothing" ? undefined : this.make(returns, name, depth + 1));
      }
      // An icon is drawn by a component, and its address would show as words.
      case "node": return /icon$/i.test(name) ? null : this.#text(name === "children" ? "label" : name);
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
    // Plain data, which components turn into text. A function would become nothing.
    if (/(data|json|payload|metadata|schema)$/i.test(name)) return {};
    const say = (key?: unknown) => (typeof key === "string" ? words(key) : this.#title());
    return Object.assign(say, { rich: say, markup: say, has: () => true, raw: () => [], toJSON: () => ({}) });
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
    if (/decimals|places|digits|precision|radius|gap|padding/i.test(name)) return Math.floor(this.#random() * 3);
    // A position in a list of the same component, so within what the shortest list made here holds.
    if (/index$/i.test(name)) return Math.floor(this.#random() * (this.#style === "typical" || this.#style === "long text" ? 3 : 1));
    // Points on a map. Latitude ends at 90.
    if (/^(center|coordinates?)$/i.test(name)) return Math.round(this.#random() * 6000) / 100;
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
    // A time of day, as the API writes one.
    if (format === "time") return new Date(this.#time()).toISOString().slice(11, 16);
    if (format === "date" || format === "date-time" || /(_at|At|date|Date|dateTime|DateTime|_time|timestamp|deadline)$|^(time|when|day|start|end|since|until|created|updated|published|modified|expires|due|joined)$|(last|next)_?(run|seen|used|active|sync)/i.test(name)) {
      const text = new Date(this.#time()).toISOString();
      return format === "date" ? text.slice(0, 10) : text;
    }
    if (/^(id|key|uuid|slug)$|(_id|Id|_key|Key)$/.test(name)) return Math.floor(this.#random() * 0xffffffffff).toString(16).padStart(DATABASE_ID_LENGTH, "0");
    // Markdown renderers read the language from the class. A class no style knows changes nothing elsewhere.
    if (/^className$/.test(name)) return "language-typescript";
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
