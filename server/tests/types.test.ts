import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { type Fields, makeProps, type Schema } from "../runtime/props.ts";
import { TypeReader } from "../src/types.ts";

/** Reads the props of the one component in a made-up app. Files are by path, packages under node_modules/. */
function read(files: Record<string, string>): Fields {
  const dir = mkdtempSync(path.join(tmpdir(), "easel-types-"));
  for (const [name, code] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), code);
  }
  const reader = new TypeReader((importer, from) => (from.startsWith(".") ? [".ts", ".tsx", ".d.ts"].map((end) => path.join(path.dirname(importer), from) + end).find((file) => Object.keys(files).some((name) => path.join(dir, name) === file)) ?? null : null));
  return reader.components(path.join(dir, "a.tsx"))[0]?.props ?? {};
}

const component = (props: string, before = "", parameter = "props") => ({ "a.tsx": `${before}\nexport function Card(${parameter}: ${props}) { return <div/>; }` });
const schema = (fields: Fields, name: string) => fields[name]?.schema as Schema;
const values = (fields: Fields, name: string) => (schema(fields, name) as { values: unknown[] }).values;

test("maps, sets and records by any key are read", () => {
  const fields = read(component("{ seen: ReadonlyMap<string, boolean>; picked: Set<string>; rows: { [key: string]: number } }"));
  assert.deepEqual([schema(fields, "seen").kind, schema(fields, "picked").kind, schema(fields, "rows").kind], ["map", "set", "record"]);
  assert.ok((makeProps(fields, 0).seen as Map<string, boolean>).size > 0);
});

test("a generic component's props use the bound of its type parameter", () => {
  const fields = read({ "a.tsx": `export function Card<D extends "now" | "later">(props: { value: D }) { return <div/>; }` });
  assert.deepEqual(values(fields, "value"), ["now", "later"]);
});

test("an array of something unreadable is empty, not missing", () => {
  assert.deepEqual(makeProps(read(component("{ panels: Panel[] }")), 0).panels, []);
});

test("a constant's `as` casts say its types", () => {
  const fields = read(component('typeof SHAPE', 'const SHAPE = { id: "" as string, date: undefined as string | undefined };'));
  assert.equal(schema(fields, "date").kind, "string");
  assert.equal(fields.date?.optional, true);
});

test("ReturnType of a hook reads what it hands back", () => {
  const fields = read(component("{ bridge: ReturnType<typeof useBridge> }", `
    function useBridge() {
      const [status] = useState<{ paired: boolean } | null>(null);
      const pair = useCallback(() => {}, []);
      return { status, pair, isBusy: somewhere.else };
    }`));
  const bridge = (schema(fields, "bridge") as { fields: Fields }).fields;
  assert.deepEqual(["status", "pair", "isBusy"].map((name) => schema(bridge, name).kind), ["union", "function", "boolean"]);
});

test("Extract picks shapes by a field", () => {
  const fields = read(component('{ view: Extract<{ type: "a"; title: string } | { type: "b"; size: number }, { type: "b" }> }'));
  assert.deepEqual(Object.keys((schema(fields, "view") as { fields: Fields }).fields), ["type", "size"]);
});

test("tv and cva variants are choices, the default first", () => {
  for (const make of ["tv({ variants, defaultVariants: { size: 'lg' } })", "cva('base', { variants, defaultVariants: { size: 'lg' } })"]) {
    const fields = read(component("VariantProps<typeof look>", `const variants = { size: { sm: "", lg: "" }, flat: { true: "", false: "" } };\nconst look = ${make};`));
    assert.deepEqual(values(fields, "size"), ["lg", "sm"]);
    assert.equal(schema(fields, "flat").kind, "boolean");
  }
});

test("of a package's props only the ones that change the look are taken", () => {
  const fields = read({
    ...component('Omit<ButtonProps, "color"> & ComponentProps<"button">', 'import type { ButtonProps } from "kit";'),
    "node_modules/kit/package.json": '{ "name": "kit", "types": "index.d.ts" }',
    "node_modules/kit/index.d.ts": `export interface ButtonProps { variant?: "solid" | "ghost"; isDisabled?: boolean; autoFocus?: boolean; type?: "a" | "b"; onPress?: () => void; color?: "red" | "blue" }`,
  });
  assert.deepEqual(Object.keys(fields).sort(), ["children", "isDisabled", "variant"]);
});

test("a default in the parameter is the usual value", () => {
  const fields = read(component('{ variant?: "user" | "explore" }', "", '{ variant = "explore" }'));
  assert.deepEqual(values(fields, "variant"), ["explore", "user"]);
  // Closed by default, but a picture of nothing shows nothing.
  assert.equal(schema(read(component("{ isOpen: boolean }", "", "{ isOpen = false }")), "isOpen").kind, "boolean");
});

test("a type a package has to make is named for the adapter", () => {
  const fields = read(component("{ control: Control<{ title: string }> }", 'import type { Control } from "react-hook-form";'));
  assert.equal((schema(fields, "control") as { name: string }).name, "react-hook-form#Control");
});

test("zod literals named by a constant, spread fields and dates said in a comment are read", () => {
  const fields = read(component("z.infer<typeof Item> & { at?: string; // ISO date\n }", `const KIND = { REPLY: "reply" } as const;
    const place = { id: z.string() };
    const Item = z.object({ kind: z.literal(KIND.REPLY), ...place });`));
  assert.deepEqual([values(fields, "kind"), schema(fields, "id").kind, schema(fields, "at")], [["reply"], "string", { kind: "string", format: "date-time" }]);
});

test("a part of a package's component holds content, unless it draws a void element", () => {
  const from = 'import * as Kit from "kit";';
  assert.deepEqual(Object.keys(read(component("ComponentProps<typeof Kit.Item>", from))), ["children"]);
  assert.deepEqual(Object.keys(read(component("ComponentProps<typeof Kit.Image>", from))), []);
});
