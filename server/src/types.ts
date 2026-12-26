import { readFileSync } from "node:fs";
import { parseSync } from "oxc-parser";
import type { Field, Fields, Schema } from "../runtime/props.ts";

/** A node of the syntax tree. Only the parts a prop type can use are named. */
type Node = any;
type File = { path: string; source: string; types: Map<string, Node>; values: Map<string, Node>; imports: Map<string, { from: string; name: string }>; exports: Map<string, Node | { from: string; name: string }>; stars: string[] };
type Place = { file: File; node: Node };
/** What the type parameters in reach stand for. */
type Scope = Map<string, Place & { scope: Scope }>;
export type Component = { export: string; name: string; props: Fields };

const NOTHING: Schema = { kind: "nothing" };
const DEEPEST = 7;
const PLAIN: Record<string, Schema> = {
  TSStringKeyword: { kind: "string" }, TSNumberKeyword: { kind: "number" }, TSBigIntKeyword: { kind: "number" }, TSBooleanKeyword: { kind: "boolean" },
  TSNullKeyword: { kind: "literal", values: [null] }, TSTemplateLiteralType: { kind: "string" },
};
const REACT: Record<string, Schema> = {
  ReactNode: { kind: "node" }, ReactElement: { kind: "node" }, Element: { kind: "node" }, ReactChild: { kind: "node" }, PropsWithChildren: NOTHING,
  ComponentType: { kind: "component" }, ElementType: { kind: "component" }, FC: { kind: "component" }, FunctionComponent: { kind: "component" }, ForwardRefExoticComponent: { kind: "component" }, LucideIcon: { kind: "component" },
  Ref: { kind: "ref" }, RefObject: { kind: "ref" }, MutableRefObject: { kind: "ref" }, ForwardedRef: { kind: "ref" }, RefCallback: { kind: "ref" },
  Dispatch: { kind: "function", returns: NOTHING }, CSSProperties: { kind: "object", fields: {} }, Date: { kind: "date" }, Key: { kind: "string" },
};

/**
 * Reads component props from source text, one file at a time, following imports only where a type leads.
 * TypeScript itself would load the whole app and use most of a gigabyte to answer the same question.
 */
export class TypeReader {
  readonly #files = new Map<string, File>();
  readonly #resolve: (importer: string, from: string) => string | null;

  /** `resolve` gives the file behind an import, or null for a package. */
  constructor(resolve: (importer: string, from: string) => string | null) {
    this.#resolve = resolve;
  }

  /** Every component a file exports, or why there is none. */
  components(path: string): Component[] {
    const file = this.#open(path);
    return [...file.exports].flatMap(([exported, target]) => {
      if ("from" in target) return [];
      const found = this.#component(file, target);
      const name = exported === "default" ? (found?.name ?? path.split("/").pop()?.replace(/\.\w+$/, "") ?? "Default") : exported;
      if (!found || !/^[A-Z]/.test(name) || /^[A-Z0-9_]+$/.test(name)) return [];
      return [{ export: exported, name, props: found.props ? this.#fields(this.#schema(found.props, new Map(), 0, [])) : {} }];
    });
  }

  /** Files read for one component stay useful for the next, but not for ever. */
  forget() {
    this.#files.clear();
  }

  #open(path: string): File {
    const known = this.#files.get(path);
    if (known) return known;
    const source = readFileSync(path, "utf8");
    const file: File = { path, source, types: new Map(), values: new Map(), imports: new Map(), exports: new Map(), stars: [] };
    this.#files.set(path, file);
    for (const statement of parseSync(path, source).program.body as Node[]) this.#index(file, statement);
    return file;
  }

  #index(file: File, statement: Node) {
    switch (statement.type) {
      case "ImportDeclaration":
        for (const part of statement.specifiers) file.imports.set(part.local.name, { from: statement.source.value, name: part.type === "ImportSpecifier" ? part.imported.name : part.type === "ImportDefaultSpecifier" ? "default" : "*" });
        break;
      case "ExportNamedDeclaration":
        if (statement.declaration) {
          this.#index(file, statement.declaration);
          for (const name of declaredNames(statement.declaration)) file.exports.set(name, { type: "Identifier", name });
        }
        for (const part of statement.specifiers) file.exports.set(part.exported.name, statement.source ? { from: statement.source.value, name: part.local.name } : { type: "Identifier", name: part.local.name });
        break;
      case "ExportDefaultDeclaration":
        if (statement.declaration.id) this.#index(file, statement.declaration);
        file.exports.set("default", statement.declaration);
        break;
      case "ExportAllDeclaration": file.stars.push(statement.source.value); break;
      case "TSInterfaceDeclaration": case "TSTypeAliasDeclaration": case "TSEnumDeclaration": file.types.set(statement.id.name, statement); break;
      case "FunctionDeclaration": case "ClassDeclaration": if (statement.id) file.values.set(statement.id.name, statement); break;
      case "VariableDeclaration": for (const { id, init } of statement.declarations) if (id.type === "Identifier") file.values.set(id.name, { type: "Variable", id, init }); break;
    }
  }

  /** The function behind an export, through memo and forwardRef, and the type of its first parameter. */
  #component(file: File, node: Node, given: Place | null = null): { name: string | undefined; props: Place | null } | null {
    switch (node?.type) {
      case "Identifier": {
        const value = file.values.get(node.name);
        const found = value && this.#component(file, value, given);
        return found ? { ...found, name: found.name ?? node.name } : null;
      }
      case "Variable": {
        const annotation = node.id.typeAnnotation?.typeAnnotation;
        const props = annotation?.typeArguments?.params[0];
        const isFC = annotation && /(^|\.)(FC|FunctionComponent)$/.test(typeName(annotation) ?? "");
        const found = this.#component(file, node.init, isFC && props ? { file, node: props } : given);
        return found && { ...found, name: node.id.name };
      }
      case "TSAsExpression": case "TSSatisfiesExpression": case "ParenthesizedExpression": return this.#component(file, node.expression, given);
      case "CallExpression": {
        const callee = node.callee.property?.name ?? node.callee.name;
        if (callee !== "memo" && callee !== "forwardRef" && callee !== "observer") return null;
        const props = node.typeArguments?.params[callee === "forwardRef" ? 1 : 0];
        return this.#component(file, node.arguments[0], props && props.type !== "TSTypeQuery" ? { file, node: props } : given);
      }
      case "FunctionDeclaration": case "FunctionExpression": case "ArrowFunctionExpression": {
        if (node.async || !/<[A-Za-z>]|\bnull\b|createElement|children/.test(file.source.slice(node.start, node.end))) return null;
        const parameter = node.params.params?.[0] ?? node.params.items?.[0] ?? (Array.isArray(node.params) ? node.params[0] : undefined);
        const pattern = parameter?.pattern ?? parameter;
        const annotation = pattern?.typeAnnotation?.typeAnnotation ?? pattern?.left?.typeAnnotation?.typeAnnotation;
        return { name: node.id?.name, props: annotation ? { file, node: annotation } : given };
      }
      default: return null;
    }
  }

  #fields(schema: Schema): Fields {
    if (schema.kind === "object") return schema.fields;
    // Props that come in several shapes: draw the first, and fill in what the others add when it is optional.
    if (schema.kind === "union") return this.#fields(schema.options.find(({ kind }) => kind === "object") ?? NOTHING);
    return {};
  }

  #schema({ file, node }: Place, scope: Scope, depth: number, above: Node[]): Schema {
    if (!node || depth > DEEPEST || above.includes(node)) return NOTHING;
    const plain = PLAIN[node.type];
    if (plain) return plain;
    const inner = (next: Node, more = 1) => this.#schema({ file, node: next }, scope, depth + more, [...above, node]);
    switch (node.type) {
      case "TSParenthesizedType": case "TSOptionalType": case "TSRestType": return inner(node.typeAnnotation, 0);
      case "TSLiteralType": return literal(node.literal);
      case "TSArrayType": return arrayOf(inner(node.elementType));
      case "TSTupleType": return { kind: "tuple", items: node.elementTypes.map((item: Node) => inner(item.type === "TSNamedTupleMember" ? item.elementType : item)) };
      case "TSUnionType": return union(node.types.map((option: Node) => inner(option, 0)));
      case "TSIntersectionType": return { kind: "object", fields: Object.assign({}, ...node.types.map((part: Node) => this.#fields(inner(part, 0)))) };
      case "TSFunctionType": return drawable(node.returnType?.typeAnnotation) ? { kind: "component" } : { kind: "function", returns: inner(node.returnType?.typeAnnotation) };
      case "TSTypeLiteral": return { kind: "object", fields: this.#members({ file, node }, node.members, scope, depth, [...above, node]) };
      case "TSTypeOperator": return node.operator === "readonly" ? inner(node.typeAnnotation, 0) : node.operator === "keyof" ? this.#keys(this.#lookup(file, node.typeAnnotation, scope, depth, above)) : NOTHING;
      case "TSIndexedAccessType": return this.#indexed({ file, node }, scope, depth, above);
      case "TSTypeQuery": return this.#constant(file, node.exprName);
      case "TSMappedType": return { kind: "record", of: inner(node.typeAnnotation) };
      case "TSTypeReference": return this.#reference({ file, node }, scope, depth, above);
      default: return NOTHING;
    }
  }

  #members({ file }: Place, members: Node[], scope: Scope, depth: number, above: Node[]): Fields {
    const fields: Record<string, Field> = {};
    for (const member of members) {
      const name = member.key?.name ?? member.key?.value;
      if (member.type === "TSMethodSignature" && name) fields[name] = { optional: Boolean(member.optional), schema: { kind: "function", returns: this.#schema({ file, node: member.returnType?.typeAnnotation }, scope, depth + 1, above) } };
      if (member.type !== "TSPropertySignature" || !name) continue;
      const schema = this.#schema({ file, node: member.typeAnnotation?.typeAnnotation }, scope, depth + 1, above);
      if (schema.kind !== "nothing") fields[name] = { schema, optional: Boolean(member.optional) };
      else if (!member.optional) fields[name] = { schema: canBeUndefined(member.typeAnnotation?.typeAnnotation) ? NOTHING : { kind: "unknown" }, optional: false };
    }
    return fields;
  }

  #reference({ file, node }: Place, scope: Scope, depth: number, above: Node[]): Schema {
    const full = typeName(node) ?? "";
    const name = full.split(".").pop() ?? "";
    const given: Node[] = node.typeArguments?.params ?? [];
    const inner = (next: Node | undefined, more = 1) => (next ? this.#schema({ file, node: next }, scope, depth + more, [...above, node]) : NOTHING);

    const bound = scope.get(full);
    if (bound) return this.#schema(bound, bound.scope, depth, above);
    const found = this.#find(file, full);
    if (found) return this.#declared(found, given.map((argument) => ({ file, node: argument, scope })), depth, above);

    switch (name) {
      case "Array": case "ReadonlyArray": return arrayOf(inner(given[0]));
      case "Record": return this.#record(inner(given[0]), inner(given[1]));
      case "Partial": return { kind: "object", fields: mapFields(this.#fields(inner(given[0], 0)), (field) => ({ ...field, optional: true })) };
      case "Required": return { kind: "object", fields: mapFields(this.#fields(inner(given[0], 0)), (field) => ({ ...field, optional: false })) };
      case "Readonly": case "NonNullable": case "Awaited": return withoutNull(inner(given[0], 0), name === "NonNullable");
      case "Pick": case "Omit": {
        const keys = literals(inner(given[1]));
        const fields = Object.entries(this.#fields(inner(given[0], 0)));
        return { kind: "object", fields: Object.fromEntries(fields.filter(([key]) => keys.includes(key) === (name === "Pick"))) };
      }
      case "Exclude": case "Extract": {
        const keys = literals(inner(given[1]));
        const values = literals(inner(given[0])).filter((value) => keys.includes(value) === (name === "Extract"));
        return values.length > 0 ? { kind: "literal", values } : NOTHING;
      }
      case "SetStateAction": return inner(given[0]);
      case "PropsWithChildren": return { kind: "object", fields: { ...this.#fields(inner(given[0], 0)), children: { schema: { kind: "node" }, optional: false } } };
      case "ComponentProps": case "ComponentPropsWithoutRef": case "ComponentPropsWithRef": return this.#propsOf(file, given[0]);
    }
    // z.infer<typeof schema>: the schema is written out in code, so it can be read like a type.
    if ((full === "z.infer" || full === "z.output" || full === "z.input" || name === "infer") && given[0]?.type === "TSTypeQuery") return this.#zod(file, given[0].exprName, 0);
    if (/EventHandler$/.test(name)) return { kind: "function", returns: NOTHING };
    return REACT[name] ?? NOTHING;
  }

  /** A type declared in the app, with its type parameters filled in. */
  #declared({ file, node }: Place, given: (Place & { scope: Scope })[], depth: number, above: Node[]): Schema {
    if (above.includes(node)) return NOTHING;
    if (node.type === "TSEnumDeclaration") return { kind: "literal", values: (node.body?.members ?? node.members).map((member: Node, index: number) => member.initializer?.value ?? index) };
    const inside: Scope = new Map();
    for (const [index, parameter] of (node.typeParameters?.params ?? []).entries()) {
      const value = given[index] ?? (parameter.default || parameter.constraint ? { file, node: parameter.default ?? parameter.constraint, scope: new Map() } : undefined);
      if (value) inside.set(parameter.name.name ?? parameter.name, value);
    }
    const next = [...above, node];
    if (node.type === "TSTypeAliasDeclaration") return this.#schema({ file, node: node.typeAnnotation }, inside, depth, next);
    const inherited = (node.extends ?? []).map((parent: Node) => this.#fields(this.#reference({ file, node: { ...parent, type: "TSTypeReference", typeName: parent.expression } }, inside, depth, next)));
    return { kind: "object", fields: Object.assign({}, ...inherited, this.#members({ file, node }, node.body.body, inside, depth, next)) };
  }

  #propsOf(file: File, target: Node | undefined): Schema {
    const value = target?.type === "TSTypeQuery" ? this.#findValue(file, target.exprName.name) : null;
    const found = value && this.#component(value.file, value.node);
    return found?.props ? this.#schema(found.props, new Map(), 1, []) : { kind: "object", fields: {} };
  }

  /** `T["name"]`, `T[number]` and `(typeof VALUES)[number]`. */
  #indexed({ file, node }: Place, scope: Scope, depth: number, above: Node[]): Schema {
    // Straight to the one member asked for. `components["schemas"]["Todo"]` would otherwise read every type the API has.
    const member = node.indexType.type === "TSLiteralType" ? this.#member({ file, node: node.objectType }, node.indexType.literal.value) : null;
    if (member) return this.#schema(member, new Map(), depth, [...above, node]);
    const from = this.#schema({ file, node: node.objectType }, scope, depth, [...above, node]);
    if (node.indexType.type === "TSNumberKeyword") return from.kind === "array" ? from.of : from.kind === "tuple" ? union(from.items) : from.kind === "literal" ? from : NOTHING;
    if (from.kind === "record") return from.of;
    const fields = this.#fields(from);
    const keys = literals(this.#schema({ file, node: node.indexType }, scope, depth + 1, [...above, node]));
    return union((keys.length > 0 ? keys : Object.keys(fields)).map((key) => fields[String(key)]?.schema ?? NOTHING));
  }

  #member({ file, node }: Place, name: unknown): Place | null {
    switch (node?.type) {
      case "TSParenthesizedType": case "TSTypeAliasDeclaration": return this.#member({ file, node: node.typeAnnotation }, name);
      case "TSTypeReference": {
        const found = this.#find(file, typeName(node) ?? "");
        return found && !found.node.typeParameters ? this.#member(found, name) : null;
      }
      case "TSIndexedAccessType": {
        const inside = node.indexType.type === "TSLiteralType" ? this.#member({ file, node: node.objectType }, node.indexType.literal.value) : null;
        return inside && this.#member(inside, name);
      }
      case "TSInterfaceDeclaration": case "TSTypeLiteral": {
        const found = (node.body?.body ?? node.members).find((member: Node) => (member.key?.name ?? member.key?.value) === name);
        return found?.typeAnnotation ? { file, node: found.typeAnnotation.typeAnnotation } : null;
      }
      default: return null;
    }
  }

  #lookup = (file: File, node: Node, scope: Scope, depth: number, above: Node[]) => this.#schema({ file, node }, scope, depth, above);
  #keys = (schema: Schema): Schema => ({ kind: "literal", values: Object.keys(this.#fields(schema)) });

  #record(keys: Schema, of: Schema): Schema {
    const names = literals(keys);
    return names.length > 0 ? { kind: "object", fields: Object.fromEntries(names.map((name) => [String(name), { schema: of, optional: false }])) } : { kind: "record", of };
  }

  /** The type a zod schema describes: `z.object({ name: z.string().optional() })`. */
  #zod(file: File, node: Node, depth: number): Schema {
    if (!node || depth > DEEPEST) return NOTHING;
    if (node.type === "Identifier") {
      const value = this.#findValue(file, node.name);
      return value ? this.#zod(value.file, value.node.init ?? value.node, depth + 1) : NOTHING;
    }
    if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression") return this.#zod(file, node.expression, depth);
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return NOTHING;
    const { object, property } = node.callee;
    const [first, second] = node.arguments;
    const inner = (next: Node) => this.#zod(file, next, depth + 1);
    if (object.type !== "Identifier" || object.name !== "z") {
      if (property.name === "nullable" || property.name === "nullish") return union([inner(object), { kind: "literal", values: [null] }]);
      if (property.name === "array") return arrayOf(inner(object));
      // describe, min, optional and the rest do not change the shape. Whether it is optional is asked by the object around it.
      return this.#zod(file, object, depth);
    }
    switch (property.name) {
      case "string": case "url": case "email": return { kind: "string" };
      case "number": case "int": return { kind: "number" };
      case "boolean": return { kind: "boolean" };
      case "date": return { kind: "date" };
      case "literal": case "enum": return shapeOf(first);
      case "array": return arrayOf(inner(first));
      case "union": return union((first?.elements ?? []).map(inner));
      case "discriminatedUnion": return union((second?.elements ?? []).map(inner));
      case "record": return { kind: "record", of: inner(second ?? first) };
      case "tuple": return { kind: "tuple", items: (first?.elements ?? []).map(inner) };
      case "lazy": return inner(first?.body);
      case "object": case "strictObject": case "looseObject":
        return { kind: "object", fields: Object.fromEntries((first?.properties ?? []).filter((each: Node) => each.type === "Property").flatMap((each: Node) => {
          const schema = inner(each.value);
          const optional = /\.(optional|nullish|default)\(/.test(file.source.slice(each.value.start, each.value.end).replace(/\{[\s\S]*\}/, ""));
          return schema.kind === "nothing" ? [] : [[each.key.name ?? each.key.value, { schema, optional }]];
        })) };
      default: return NOTHING;
    }
  }

  /** The shape of a constant, for `typeof OPTIONS`. */
  #constant(file: File, name: Node): Schema {
    const value = this.#findValue(file, name?.name);
    return value ? shapeOf(value.node.init ?? value.node) : NOTHING;
  }

  #find(file: File, name: string, seen = new Set<string>()): Place | null {
    return this.#search(file, name, "types", seen);
  }
  #findValue(file: File, name: string | undefined): Place | null {
    return name ? this.#search(file, name, "values", new Set()) : null;
  }

  /** A declaration by the name a file knows it by, through imports and re-exports. */
  #search(file: File, name: string, space: "types" | "values", seen: Set<string>): Place | null {
    const key = `${file.path} ${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const own = file[space].get(name);
    if (own) return { file, node: own };
    const exported = file.exports.get(name);
    const from = file.imports.get(name) ?? (exported && "from" in exported ? exported : null);
    if (from) return this.#searchIn(file, from.from, from.name === "*" ? name : from.name, space, seen);
    if (exported?.type === "Identifier" && exported.name !== name) return this.#search(file, exported.name, space, seen);
    for (const star of file.stars) {
      const found = this.#searchIn(file, star, name, space, seen);
      if (found) return found;
    }
    return null;
  }

  #searchIn(file: File, from: string, name: string, space: "types" | "values", seen: Set<string>): Place | null {
    const target = this.#resolve(file.path, from);
    return target && /\.tsx?$/.test(target) ? this.#search(this.#open(target), name, space, seen) : null;
  }
}

const canBeUndefined = (node: Node): boolean => node?.type === "TSUndefinedKeyword" || (node?.type === "TSUnionType" && node.types.some(canBeUndefined));

function declaredNames(node: Node): string[] {
  return node.declarations ? node.declarations.flatMap(({ id }: Node) => (id.type === "Identifier" ? [id.name] : [])) : node.id ? [node.id.name] : [];
}

function typeName(node: Node): string | null {
  const read = (part: Node): string => (part.type === "TSQualifiedName" ? `${read(part.left)}.${part.right.name}` : part.type === "MemberExpression" ? `${read(part.object)}.${part.property.name}` : part.name);
  return node.typeName ? read(node.typeName) : null;
}

const drawable = (node: Node) => node?.type === "TSTypeReference" && /(ReactNode|ReactElement|Element)$/.test(typeName(node) ?? "");
const literals = (schema: Schema) => (schema.kind === "literal" ? schema.values : schema.kind === "union" ? schema.options.flatMap((option) => (option.kind === "literal" ? option.values : [])) : []);
const arrayOf = (of: Schema): Schema => (of.kind === "nothing" ? { kind: "literal", values: [] } : { kind: "array", of });
const mapFields = (fields: Fields, change: (field: Field) => Field): Fields => Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, change(field)]));

function literal(node: Node): Schema {
  if (node.type === "UnaryExpression") return { kind: "literal", values: [-node.argument.value] };
  return node.type === "TemplateLiteral" ? { kind: "string" } : { kind: "literal", values: [node.value] };
}

function withoutNull(schema: Schema, strict: boolean): Schema {
  if (!strict || schema.kind !== "union") return schema;
  return union(schema.options.filter((option) => option.kind !== "literal" || option.values.some((value) => value !== null)));
}

function union(parts: Schema[]): Schema {
  const values: (string | number | boolean | null)[] = [];
  const options: Schema[] = [];
  for (const part of parts.flatMap((option) => (option.kind === "union" ? option.options : [option]))) {
    if (part.kind === "literal") values.push(...part.values);
    else if (part.kind !== "nothing") options.push(part);
  }
  if (values.length > 0) options.push({ kind: "literal", values: [...new Set(values)] });
  return options.length === 0 ? NOTHING : options.length === 1 ? (options[0] as Schema) : { kind: "union", options };
}

/** The type of a value written out in code. */
function shapeOf(node: Node): Schema {
  switch (node?.type) {
    case "TSAsExpression": case "TSSatisfiesExpression": case "ParenthesizedExpression": return shapeOf(node.expression);
    case "Literal": return { kind: "literal", values: [node.value] };
    case "ArrayExpression": {
      const items = union(node.elements.map(shapeOf));
      return items.kind === "literal" ? items : { kind: "tuple", items: node.elements.map(shapeOf) };
    }
    case "ObjectExpression": return { kind: "object", fields: Object.fromEntries(node.properties.filter((property: Node) => property.type === "Property").map((property: Node) => [property.key.name ?? property.key.value, { schema: shapeOf(property.value), optional: false }])) };
    default: return NOTHING;
  }
}
