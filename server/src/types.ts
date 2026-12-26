import { readFileSync } from "node:fs";
import path from "node:path";
import { parseSync } from "oxc-parser";
import { ResolverFactory } from "oxc-resolver";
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
/** Finds a package's type declarations. */
const DECLARATIONS = new ResolverFactory({ conditionNames: ["types", "import", "default"], mainFields: ["types", "typings", "main"], extensions: [".d.ts", ".ts"], extensionAlias: { ".js": [".d.ts", ".js"] } });
/** Of a package's props only those that change the look are read: these lists of values, and these booleans. */
const LOOK = /(variant|size|color|status|tone|radius|shape|orientation|placement|align|position|layout|elevation|inset)$/i;
const LOOK_STATE = /^(is[A-Z]\w*|fullWidth|disabled|loading)$/;
/** Elements that hold no content, so their components take no children. */
const EMPTY_TAGS = new Set(["input", "img", "textarea", "svg", "hr", "br", "video", "audio", "canvas", "iframe", "path", "select"]);
/** Parts of a package that draw an element which may hold nothing. */
const CHILDLESS = /(Image|Input|Separator|Thumb|Arrow)$/;
const CHILDREN: Fields = { children: { schema: { kind: "node" }, optional: false } };
/** Values only a browser has, which cannot be written out from their fields. */
const BROWSER = new Set(["ImageBitmap"]);
const UNKNOWN: Schema = { kind: "unknown" };
const BOOLEAN: Schema = { kind: "boolean" };
/** A name that says yes or no, for a value whose source says nothing more. */
const YES_OR_NO = /^(is|has|can|should)[A-Z]/;
const COMPARISON = /^([!=<>]=?=?|in|instanceof)$/;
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
      const scope: Scope = new Map();
      for (const parameter of found.typeParameters) {
        const bound = parameter.constraint ?? parameter.default;
        if (bound) scope.set(parameter.name.name ?? parameter.name, { file: found.props?.file ?? file, node: bound, scope: new Map() });
      }
      const fields = found.props ? this.#fields(this.#schema(found.props, scope, 0, [])) : {};
      // Closed by default is right in an app, and leaves nothing to look at in a picture.
      return [{ export: exported, name, props: mapFields(fields, (field, prop) => (/^(open|isOpen|visible|isVisible)$/.test(prop) ? field : usually(field, found.defaults.get(prop)))) }];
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
      case "FunctionDeclaration": case "ClassDeclaration": case "TSDeclareFunction": if (statement.id) file.values.set(statement.id.name, statement); break;
      case "VariableDeclaration": for (const { id, init } of statement.declarations) if (id.type === "Identifier") file.values.set(id.name, { type: "Variable", id, init }); break;
    }
  }

  /** The function behind an export, through memo and forwardRef, and the type of its first parameter. */
  #component(file: File, node: Node, given: Place | null = null): { name: string | undefined; props: Place | null; typeParameters: Node[]; defaults: Map<string, unknown> } | null {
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
        // `{ variant = "primary" }` says which value is the usual one.
        const defaults = new Map<string, unknown>((pattern?.properties ?? []).flatMap((property: Node) => (property.value?.right?.type === "Literal" ? [[property.key.name, property.value.right.value]] : [])));
        return { name: node.id?.name, props: annotation ? { file, node: annotation } : given, typeParameters: node.typeParameters?.params ?? [], defaults };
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
      case "TSTypeLiteral": return this.#shaped({ file, node }, node.members, scope, depth, [...above, node]);
      case "TSTypeOperator": return node.operator === "readonly" ? inner(node.typeAnnotation, 0) : node.operator === "keyof" ? this.#keys(this.#lookup(file, node.typeAnnotation, scope, depth, above)) : NOTHING;
      case "TSIndexedAccessType": return this.#indexed({ file, node }, scope, depth, above);
      case "TSTypeQuery": return this.#constant(file, node.exprName, depth);
      case "TSMappedType": return { kind: "record", of: inner(node.typeAnnotation) };
      case "TSTypeReference": return this.#reference({ file, node }, scope, depth, above);
      // `import("./button").ButtonProps`, which only declaration files say.
      case "TSImportType": {
        const target = DECLARATIONS.sync(path.dirname(file.path), node.source.value).path;
        const found = target && node.qualifier?.name ? this.#find(this.#open(target), node.qualifier.name) : null;
        return found ? this.#declared(found, [], depth, [...above, node]) : NOTHING;
      }
      default: return NOTHING;
    }
  }

  /** An object, or a record when all its type says is what any key holds. */
  #shaped(place: Place, members: Node[], scope: Scope, depth: number, above: Node[], inherited: Fields = {}): Schema {
    const fields = { ...inherited, ...this.#members(place, members, scope, depth, above) };
    const index = members.find((member) => member.type === "TSIndexSignature");
    if (!index || Object.keys(fields).length > 0) return { kind: "object", fields };
    return this.#record(NOTHING, this.#schema({ file: place.file, node: index.typeAnnotation?.typeAnnotation }, scope, depth + 1, above));
  }

  #members({ file }: Place, members: Node[], scope: Scope, depth: number, above: Node[]): Fields {
    const fields: Record<string, Field> = {};
    for (const member of members) {
      const name = member.key?.name ?? member.key?.value;
      if (member.type === "TSMethodSignature" && name) fields[name] = { optional: Boolean(member.optional), schema: { kind: "function", returns: this.#schema({ file, node: member.returnType?.typeAnnotation }, scope, depth + 1, above) } };
      if (member.type !== "TSPropertySignature" || !name) continue;
      let schema = this.#schema({ file, node: member.typeAnnotation?.typeAnnotation }, scope, depth + 1, above);
      // `value?: string; // ISO date string`: the type cannot say it, and a made-up title is not a date.
      if (schema.kind === "string" && /^[^\n]*\/\/[^\n]*\bISO\b/.test(file.source.slice(member.end))) schema = { kind: "string", format: "date-time" };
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
      case "Map": case "ReadonlyMap": return { kind: "map", key: inner(given[0]), of: inner(given[1]) };
      case "Set": case "ReadonlySet": return { kind: "set", of: inner(given[0]) };
      case "ReturnType": return given[0]?.type === "TSTypeQuery" ? this.#returnOf(file, given[0].exprName.name, depth) : NOTHING;
      case "Partial": return { kind: "object", fields: mapFields(this.#fields(inner(given[0], 0)), (field) => ({ ...field, optional: true })) };
      case "Required": return { kind: "object", fields: mapFields(this.#fields(inner(given[0], 0)), (field) => ({ ...field, optional: false })) };
      case "Readonly": case "NonNullable": case "Awaited": return withoutNull(inner(given[0], 0), name === "NonNullable");
      case "Pick": case "Omit": {
        const keys = literals(inner(given[1]));
        const fields = Object.entries(this.#fields(inner(given[0], 0)));
        return { kind: "object", fields: Object.fromEntries(fields.filter(([key]) => keys.includes(key) === (name === "Pick"))) };
      }
      case "VariantProps": return given[0]?.type === "TSTypeQuery" ? { kind: "object", fields: this.#variants(file, given[0].exprName.name, 0) } : NOTHING;
      case "ButtonHTMLAttributes": case "AnchorHTMLAttributes": case "HTMLAttributes": return { kind: "object", fields: CHILDREN };
      case "Exclude": case "Extract": {
        const from = inner(given[0]);
        const by = inner(given[1]);
        const keys = literals(by);
        // Of several shapes, those told apart by a field: `Extract<View, { type: "a" }>`.
        if (from.kind === "union" && by.kind === "object") return union(from.options.filter((option) => matches(option, by.fields) === (name === "Extract")));
        const values = literals(from).filter((value) => keys.includes(value) === (name === "Extract"));
        return values.length > 0 ? { kind: "literal", values } : NOTHING;
      }
      case "SetStateAction": return inner(given[0]);
      case "PropsWithChildren": return { kind: "object", fields: { ...this.#fields(inner(given[0], 0)), children: { schema: { kind: "node" }, optional: false } } };
      case "ComponentProps": case "ComponentPropsWithoutRef": case "ComponentPropsWithRef": {
        // `ComponentProps<"button">`: what it holds is its content, and nothing else of an element is made up.
        const tag = given[0]?.type === "TSLiteralType" ? given[0].literal.value : undefined;
        return tag ? { kind: "object", fields: EMPTY_TAGS.has(tag) ? {} : CHILDREN } : this.#propsOf(file, given[0]);
      }
    }
    // z.infer<typeof schema>: the schema is written out in code, so it can be read like a type.
    if ((full === "z.infer" || full === "z.output" || full === "z.input" || name === "infer") && given[0]?.type === "TSTypeQuery") return this.#zod(file, given[0].exprName, 0);
    if (/EventHandler$/.test(name)) return { kind: "function", returns: NOTHING };
    return REACT[name] ?? this.#external(file, full, given.map((argument) => inner(argument)));
  }

  /** A type the app does not declare: from a package, or the browser. The adapter may know how to make one. */
  #external(file: File, full: string, args: Schema[]): Schema {
    const [first = "", ...rest] = full.split(".");
    const imported = file.imports.get(first);
    if (!imported) return BROWSER.has(full) ? { kind: "external", name: full, args } : NOTHING;
    if (imported.from.startsWith(".") || this.#resolve(file.path, imported.from) !== null) return NOTHING;
    // What an app type takes over from a package's props.
    if (/(Props|Variants)$/.test(full)) {
      const found = this.#packaged(file, first, "types");
      const fields = found ? this.#look(this.#declared(found, [], 0, [])) : {};
      if (Object.keys(fields).length > 0) return { kind: "object", fields };
    }
    return { kind: "external", name: `${imported.from}#${rest.at(-1) ?? imported.name}`, args };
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
    return this.#shaped({ file, node }, node.body.body, inside, depth, next, Object.assign({}, ...inherited));
  }

  #packageImport(file: File, name: string) {
    const imported = file.imports.get(name);
    return imported && !imported.from.startsWith(".") && this.#resolve(file.path, imported.from) === null ? imported : null;
  }

  /** A declaration a file imports from a package, in the package's type declarations. */
  #packaged(file: File, name: string, space: "types" | "values"): Place | null {
    const imported = this.#packageImport(file, name);
    if (!imported) return null;
    const target = DECLARATIONS.sync(path.dirname(file.path), imported.from).path;
    return target && /\.tsx?$/.test(target) ? this.#search(this.#open(target), imported.name, space, new Set()) : null;
  }

  /** The props of a package's type that show in a picture. */
  #look(schema: Schema): Fields {
    return Object.fromEntries(Object.entries(this.#fields(schema)).flatMap(([name, field]): [string, Field][] => {
      if (name === "children") return [[name, { schema: { kind: "node" }, optional: false }]];
      const values = literals(field.schema).filter((value) => value !== null);
      if (LOOK.test(name) && values.length > 1) return [[name, { schema: { kind: "literal", values }, optional: true }]];
      const flag = field.schema.kind === "boolean" || (field.schema.kind === "union" && field.schema.options.some(({ kind }) => kind === "boolean"));
      return flag && LOOK_STATE.test(name) ? [[name, { schema: BOOLEAN, optional: true }]] : [];
    }));
  }

  /** The props `tv()` and `cva()` give: one for each variant, with its keys as values. The first is the default. */
  #variants(file: File, name: string, depth: number): Fields {
    const value = this.#packaged(file, name, "values") ?? this.#findValue(file, name);
    if (!value || depth > DEEPEST) return {};
    const fields: Fields = {};
    const add = (prop: string, keys: string[], usual?: unknown) => {
      const before = fields[prop]?.schema;
      const all = [...new Set([...(before ? (before.kind === "boolean" ? ["false", "true"] : literals(before).map(String)) : []), ...keys])];
      const flag = all.every((key) => key === "true" || key === "false");
      if (typeof usual === "string" && all.includes(usual)) all.splice(0, 0, ...all.splice(all.indexOf(usual), 1));
      fields[prop] = { optional: true, schema: flag ? BOOLEAN : { kind: "literal", values: all } };
    };
    // A package declares `TVReturnType<{ size: { sm: ... } }, ...>`.
    const declared = value.node.id?.typeAnnotation?.typeAnnotation?.typeArguments?.params[0];
    if (declared?.type === "TSTypeLiteral") {
      for (const member of declared.members) add(member.key?.name ?? member.key?.value, (member.typeAnnotation?.typeAnnotation?.members ?? []).map((key: Node) => String(key.key?.name ?? key.key?.value)));
      return fields;
    }
    const call = value.node.init;
    if (call?.type !== "CallExpression") return {};
    const config = this.#entries(value.file, call.arguments[call.callee.name === "cva" ? 1 : 0], 0);
    const extended = config.get("extend")?.node;
    if (extended?.type === "Identifier") for (const [prop, field] of Object.entries(this.#variants(value.file, extended.name, depth + 1))) add(prop, field.schema.kind === "boolean" ? ["false", "true"] : literals(field.schema).map(String));
    const part = (key: string) => { const found = config.get(key); return found ? this.#entries(found.file, found.node, 0) : new Map<string, Place>(); };
    const usual = part("defaultVariants");
    for (const [prop, place] of part("variants")) add(prop, [...this.#entries(place.file, place.node, 0).keys()], usual.get(prop)?.node.value);
    return fields;
  }

  /** The entries of an object written in code, through constants and spreads. */
  #entries(file: File, node: Node, depth: number): Map<string, Place> {
    if (!node || depth > DEEPEST) return new Map();
    if (node.type === "Identifier") {
      const value = this.#findValue(file, node.name);
      return value ? this.#entries(value.file, value.node.init, depth + 1) : new Map();
    }
    if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression") return this.#entries(file, node.expression, depth);
    const entries = new Map<string, Place>();
    for (const property of node.properties ?? []) {
      if (property.type === "SpreadElement") for (const [key, place] of this.#entries(file, property.argument, depth + 1)) entries.set(key, place);
      else entries.set(String(property.key.name ?? property.key.value), { file, node: property.value });
    }
    return entries;
  }

  #propsOf(file: File, target: Node | undefined): Schema {
    // `typeof Primitive.Item`, a part of a package: what it shows is what it is given to hold.
    const part = target?.type === "TSTypeQuery" && target.exprName.type === "TSQualifiedName" ? target.exprName : null;
    if (part && this.#packageImport(file, part.left.name)) return { kind: "object", fields: CHILDLESS.test(part.right.name) ? {} : CHILDREN };
    const named = target?.type === "TSTypeQuery" ? target.exprName.name : undefined;
    // Next's link is a package, and a link without an address throws.
    if (named && file.imports.get(named)?.from === "next/link") return { kind: "object", fields: { href: { schema: { kind: "string" }, optional: false }, children: { schema: { kind: "node" }, optional: false } } };
    const value = named ? (this.#findValue(file, named) ?? this.#packaged(file, named, "values")) : null;
    if (value?.file.path.includes("/node_modules/")) {
      const props = this.#declaredProps(value.node);
      return props ? { kind: "object", fields: this.#look(this.#schema({ file: value.file, node: props }, new Map(), 1, [])) } : NOTHING;
    }
    const found = value && this.#component(value.file, value.node);
    return found?.props ? this.#schema(found.props, new Map(), 1, []) : { kind: "object", fields: {} };
  }

  /** The props type of a component a declaration file only describes. */
  #declaredProps(node: Node): Node | null {
    if (node.type === "TSDeclareFunction") return node.params[0]?.typeAnnotation?.typeAnnotation ?? null;
    let type = node.id?.typeAnnotation?.typeAnnotation;
    // `(props) => Element` and `{ (props): Element; Root: ... }`, alone or joined with the parts of a compound component.
    while (type?.type === "TSIntersectionType" || type?.type === "TSParenthesizedType") type = type.typeAnnotation ?? type.types[0];
    const call = type?.type === "TSTypeLiteral" ? type.members.find((member: Node) => member.type === "TSCallSignatureDeclaration") : type?.type === "TSFunctionType" ? type : null;
    if (call) return (call.params ?? call.parameters)?.[0]?.typeAnnotation?.typeAnnotation ?? null;
    return type?.typeArguments?.params[0] ?? null;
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
    if (names.length > 0) return { kind: "object", fields: Object.fromEntries(names.map((name) => [String(name), { schema: of, optional: false }])) };
    // Entries of a type that could not be read would be holes. No entries is safe.
    return of.kind === "nothing" ? { kind: "object", fields: {} } : { kind: "record", of };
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
      case "literal": case "enum": return union((first?.type === "ArrayExpression" ? first.elements : [first]).map((value: Node) => this.#written(file, value)));
      case "array": return arrayOf(inner(first));
      case "union": return union((first?.elements ?? []).map(inner));
      case "discriminatedUnion": return union((second?.elements ?? []).map(inner));
      case "record": return { kind: "record", of: inner(second ?? first) };
      case "tuple": return { kind: "tuple", items: (first?.elements ?? []).map(inner) };
      case "lazy": return inner(first?.body);
      case "object": case "strictObject": case "looseObject":
        // Entries, so that fields shared through `...spread` are read too, each from the file that wrote it.
        return { kind: "object", fields: Object.fromEntries([...this.#entries(file, first, 0)].flatMap(([key, { file: from, node: value }]) => {
          const schema = this.#zod(from, value, depth + 1);
          const optional = /\.(optional|nullish|default)\(/.test(from.source.slice(value.start, value.end).replace(/\{[\s\S]*\}/, ""));
          return schema.kind === "nothing" ? [] : [[key, { schema, optional }]];
        })) };
      default: return NOTHING;
    }
  }

  /** A value written out, or named as a constant's entry: `"reply"` or `KIND.REPLY`. */
  #written(file: File, node: Node): Schema {
    if (node?.type !== "MemberExpression") return shapeOf(node);
    const entry = this.#entries(file, node.object, 0).get(node.property.name);
    return entry ? shapeOf(entry.node) : NOTHING;
  }

  /** The shape of a constant, for `typeof OPTIONS`. */
  #constant(file: File, name: Node, depth: number): Schema {
    const value = this.#findValue(file, name?.name);
    return value ? shapeOf(value.node.init ?? value.node, (node) => this.#schema({ file: value.file, node }, new Map(), depth + 1, [value.node])) : NOTHING;
  }

  /** `ReturnType<typeof useThing>`: its declared type, or else what its source hands back. */
  #returnOf(file: File, name: string | undefined, depth: number): Schema {
    const value = this.#findValue(file, name);
    let node = value?.node.type === "Variable" ? value.node.init : value?.node;
    if (node?.type === "CallExpression") node = node.arguments[0];
    if (!value || !/Function/.test(node?.type ?? "") || depth > DEEPEST * 2) return NOTHING;
    return this.#result(value.file, node, depth);
  }

  #result(file: File, fn: Node, depth: number): Schema {
    // A written return type is read like any other, however deep the calls that led here.
    if (fn.returnType) return this.#schema({ file, node: fn.returnType.typeAnnotation }, new Map(), 1, [fn]);
    if (fn.body?.type !== "BlockStatement") return this.#value(file, fn.body, [], depth + 1);
    const last = fn.body.body.findLast((statement: Node) => statement.type === "ReturnStatement");
    return last?.argument ? this.#value(file, last.argument, fn.body.body, depth + 1) : NOTHING;
  }

  /** The type an expression would have, as far as reading its function and its file can tell. */
  #value(file: File, node: Node, body: Node[], depth: number, name = ""): Schema {
    const otherwise = YES_OR_NO.test(name) ? BOOLEAN : UNKNOWN;
    if (!node || depth > DEEPEST * 2) return otherwise;
    const inner = (next: Node, key = name) => this.#value(file, next, body, depth + 1, key);
    switch (node.type) {
      case "Literal": return node.value === null ? { kind: "literal", values: [null] } : typeof node.value === "boolean" ? BOOLEAN : typeof node.value === "number" ? { kind: "number" } : { kind: "string" };
      case "TemplateLiteral": return { kind: "string" };
      case "ParenthesizedExpression": case "TSSatisfiesExpression": case "TSNonNullExpression": case "AwaitExpression": return inner(node.expression ?? node.argument);
      case "TSAsExpression": return node.typeAnnotation.typeName?.name === "const" ? inner(node.expression) : this.#schema({ file, node: node.typeAnnotation }, new Map(), 1, []);
      case "ArrowFunctionExpression": case "FunctionExpression": return { kind: "function", returns: NOTHING };
      case "ArrayExpression": return node.elements.length === 0 ? { kind: "tuple", items: [] } : arrayOf(inner(node.elements[0]));
      case "ObjectExpression": {
        const fields: Fields = {};
        for (const property of node.properties) {
          if (property.type === "SpreadElement") Object.assign(fields, this.#fields(inner(property.argument)));
          else {
            const key = property.key.name ?? property.key.value;
            fields[key] = { schema: property.method ? { kind: "function", returns: NOTHING } : inner(property.value, key), optional: false };
          }
        }
        return { kind: "object", fields };
      }
      case "UnaryExpression": return node.operator === "!" ? BOOLEAN : otherwise;
      case "BinaryExpression": return COMPARISON.test(node.operator) ? BOOLEAN : otherwise;
      case "ConditionalExpression": case "LogicalExpression": {
        const [first, second] = node.type === "ConditionalExpression" ? [node.consequent, node.alternate] : [node.right, node.left];
        const found = inner(first);
        return found.kind === "unknown" || (found.kind === "literal" && found.values[0] === null) ? inner(second) : found;
      }
      case "MemberExpression": {
        const from = node.computed ? undefined : this.#fields(inner(node.object, ""))[node.property.name];
        return from?.schema ?? (YES_OR_NO.test(node.property.name ?? "") ? BOOLEAN : otherwise);
      }
      case "CallExpression": return this.#call(file, node, depth, name);
      case "Identifier": return this.#binding(file, node.name, body, depth, name);
      default: return otherwise;
    }
  }

  #call(file: File, node: Node, depth: number, name: string): Schema {
    const [first] = node.arguments;
    switch (node.callee.name ?? node.callee.property?.name) {
      case "useCallback": return { kind: "function", returns: NOTHING };
      case "useRef": return { kind: "ref" };
      case "Boolean": return BOOLEAN;
      case "useMemo": return first?.body ? this.#result(file, first, depth + 1) : UNKNOWN;
      default: {
        const found = node.callee.type === "Identifier" ? this.#returnOf(file, node.callee.name, depth + 1) : NOTHING;
        return found.kind === "nothing" ? (YES_OR_NO.test(name) ? BOOLEAN : UNKNOWN) : found;
      }
    }
  }

  /** What a name inside a function body stands for: one of its own declarations, or a constant of the file. */
  #binding(file: File, wanted: string, body: Node[], depth: number, name: string): Schema {
    for (const statement of body) {
      if (statement.type === "FunctionDeclaration" && statement.id.name === wanted) return { kind: "function", returns: NOTHING };
      for (const { id, init } of statement.type === "VariableDeclaration" ? statement.declarations : []) {
        if (id.type === "Identifier" && id.name === wanted) return this.#value(file, init, body, depth + 1, name);
        if (id.type === "ArrayPattern") {
          const position = id.elements.findIndex((element: Node) => element?.name === wanted);
          if (position < 0) continue;
          if (init?.callee?.name !== "useState") return UNKNOWN;
          if (position === 1) return { kind: "function", returns: NOTHING };
          const given = init.typeArguments?.params[0];
          if (given) return this.#schema({ file, node: given }, new Map(), 1, []);
          const [start] = init.arguments;
          return start?.type === "ArrowFunctionExpression" ? this.#result(file, start, depth + 1) : this.#value(file, start, body, depth + 1, name);
        }
        const property = id.type === "ObjectPattern" ? id.properties.find((each: Node) => each.value?.name === wanted) : undefined;
        if (property) return this.#fields(this.#value(file, init, body, depth + 1))[property.key.name]?.schema ?? (YES_OR_NO.test(wanted) ? BOOLEAN : UNKNOWN);
      }
    }
    const constant = this.#findValue(file, wanted);
    if (!constant) return YES_OR_NO.test(name) ? BOOLEAN : UNKNOWN;
    if (constant.node.type !== "Variable") return { kind: "function", returns: NOTHING };
    const annotation = constant.node.id.typeAnnotation?.typeAnnotation;
    if (annotation) return this.#schema({ file: constant.file, node: annotation }, new Map(), 1, []);
    return this.#value(constant.file, constant.node.init, [], depth + 1, name);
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
    // Inside a package, other packages are followed too: that is where its exports come from.
    const target = file.path.includes("/node_modules/") && !from.startsWith(".") ? (DECLARATIONS.sync(path.dirname(file.path), from).path ?? null) : this.#resolve(file.path, from);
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

const matches = (shape: Schema, wanted: Fields) =>
  shape.kind === "object" && Object.entries(wanted).every(([name, { schema }]) => literals(shape.fields[name]?.schema ?? NOTHING).some((value) => literals(schema).includes(value)));
const drawable = (node: Node) => node?.type === "TSTypeReference" && /(ReactNode|ReactElement|Element)$/.test(typeName(node) ?? "");
const literals = (schema: Schema) => (schema.kind === "literal" ? schema.values : schema.kind === "union" ? schema.options.flatMap((option) => (option.kind === "literal" ? option.values : [])) : []);
const arrayOf = (of: Schema): Schema => (of.kind === "nothing" ? { kind: "tuple", items: [] } : { kind: "array", of });
const mapFields = (fields: Fields, change: (field: Field, name: string) => Field): Fields => Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, change(field, name)]));

/** The same prop with its usual value first. */
function usually(field: Field, usual: unknown): Field {
  const { schema } = field;
  if (schema.kind === "boolean" && typeof usual === "boolean") return { ...field, schema: { kind: "literal", values: [usual, !usual] } };
  if (schema.kind !== "literal") return field;
  const first = schema.values.find((value) => value === usual);
  return first === undefined ? field : { ...field, schema: { kind: "literal", values: [first, ...schema.values.filter((value) => value !== first)] } };
}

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

/** The type of a value written out in code. `cast` reads the type one is said to have. */
function shapeOf(node: Node, cast?: (type: Node) => Schema): Schema {
  switch (node?.type) {
    case "TSAsExpression": return cast && node.typeAnnotation.typeName?.name !== "const" ? cast(node.typeAnnotation) : shapeOf(node.expression, cast);
    case "TSSatisfiesExpression": case "ParenthesizedExpression": return shapeOf(node.expression, cast);
    case "Literal": return { kind: "literal", values: [node.value] };
    case "ArrayExpression": {
      const items: Schema[] = node.elements.map((element: Node) => shapeOf(element, cast));
      const all = union(items);
      return all.kind === "literal" ? all : { kind: "tuple", items };
    }
    case "ObjectExpression": return { kind: "object", fields: Object.fromEntries(node.properties.filter((property: Node) => property.type === "Property").map((property: Node) => [property.key.name ?? property.key.value, { schema: shapeOf(property.value, cast), optional: Boolean(cast) && canBeUndefined(property.value.typeAnnotation) }])) };
    default: return NOTHING;
  }
}
