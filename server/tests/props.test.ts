import assert from "node:assert/strict";
import { test } from "node:test";
import { countVariations, describeVariation, type Fields, makeProps, type Schema } from "../runtime/props.ts";

const field = (schema: Schema, optional = false) => ({ schema, optional });
const choice = (...values: string[]) => field({ kind: "literal", values }, true);
const button: Fields = { children: field({ kind: "node" }), variant: choice("solid", "ghost", "link"), size: choice("sm", "lg"), isLoading: field({ kind: "boolean" }, true) };
const all = (fields: Fields) => Array.from({ length: countVariations(fields, 4) }, (_, seed) => describeVariation(fields, seed));

test("each value of each choice gets one picture that changes only that", () => {
  assert.deepEqual(all(button), ["typical", "variant: ghost", "variant: link", "size: lg", "isLoading", "long text"]);
  const typical = makeProps(button, 0);
  assert.deepEqual(makeProps(button, 1), { ...typical, variant: "ghost" });
  assert.deepEqual(makeProps(button, 4), { ...typical, isLoading: true });
});

test("a component with nothing to vary gets one picture", () => {
  assert.deepEqual(all({ onClick: field({ kind: "function", returns: { kind: "nothing" } }) }), ["typical"]);
});

test("at most 24, and the last says how many were left out", () => {
  const many = all({ tone: choice(...Array.from({ length: 30 }, (_, index) => `t${index}`)) });
  assert.equal(many.length, 24);
  assert.equal(many[23], "tone: t23 (6 more left out)");
});

test("made values fit what code checks", () => {
  const made = makeProps({ userId: field({ kind: "string" }), dateTime: field({ kind: "string" }), stepIndex: field({ kind: "number" }), data: field({ kind: "unknown" }) }, 0);
  assert.match(made.userId as string, /^[0-9a-f]{24}$/);
  assert.ok(!Number.isNaN(Date.parse(made.dateTime as string)));
  assert.ok((made.stepIndex as number) < 3);
  assert.equal(JSON.stringify(made.data), "{}");
});

test("a type nothing can make counts as one that could not be read", () => {
  const external: Schema = { kind: "external", name: "kit#Thing", args: [] };
  const made = makeProps({ maybe: field(external, true), list: field({ kind: "array", of: external }), either: field({ kind: "union", options: [external, { kind: "string" }] }) }, 0);
  assert.deepEqual([Object.keys(made), made.list, typeof made.either], [["list", "either"], [], "string"]);
});

test("beside a day, a start is a time of that day", () => {
  const made = makeProps({ date: field({ kind: "string" }), start: field({ kind: "string" }) }, 0);
  assert.match(made.start as string, /^\d\d:\d\d$/);
});

test("a list of named values names each once, and a time is a time", () => {
  const made = makeProps({ keys: field({ kind: "array", of: { kind: "literal", values: ["a", "b"] } }), lands: field({ kind: "string", format: "time" }) }, 0);
  assert.equal((made.keys as string[]).length, new Set(made.keys as string[]).size);
  assert.match(made.lands as string, /^\d\d:\d\d$/);
});
