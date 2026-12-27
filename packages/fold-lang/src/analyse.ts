import type { NodePath } from "@babel/traverse";
import traverseModule from "@babel/traverse";
import { parse as parseModule } from "@babel/parser";
import * as t from "@babel/types";
import type { Component, Embedded, FoldFile, Layout, LoadStatement, Markup, Name, Span, Statement, Store } from "./ast.ts";
import type { Diagnostics } from "./diagnostics.ts";
import { spanOf } from "./parser.ts";

export type Reactive = { kind: "prop" | "state" | "const" | "load" | "function" | "store"; name: Name; statement: Statement | null; typeText: string | null };

/** `count += 1`, `query = ""` or `open++` on a state. */
export interface WriteEdit extends Span {
  kind: "write";
  node: t.AssignmentExpression | t.UpdateExpression;
  state: string;
}

/** A place in a component that reads a store: `cart.items`, `cart.has(id)` or `cart` alone. */
export interface StoreEdit extends Span {
  kind: "store";
  store: string;
  /** The value it reads, or null when it needs the whole store. */
  field: string | null;
  shorthand: boolean;
}

/** `bind={query}` or `bind={form.name}` on a form control. */
export interface BindEdit extends Span {
  kind: "bind";
  name: Span;
  state: string;
  /** The store, for `bind={filters.query}`. Then `state` is the value in it. */
  store: string | null;
  path: string[];
  control: "text" | "number" | "checkbox" | "radio";
  /** For a radio button, its `value`. */
  value: t.JSXAttribute["value"] | null;
}

export interface EachEdit extends Span {
  kind: "each";
  of: t.Expression;
  /** The name of the `load` this shows, or null for a plain list. */
  load: string | null;
  slots: Partial<Record<EachSlot, t.Expression>>;
  item: t.Expression;
  /** Places in the inline `error` callback that read its parameter. */
  errorReads: { node: t.Identifier; shorthand: boolean }[];
  insideJsx: boolean;
}

export type EachSlot = "idle" | "loading" | "error" | "empty";
export type Edit = WriteEdit | BindEdit | EachEdit | StoreEdit;

export interface AnalysedComponent {
  component: Component;
  names: Map<string, Reactive>;
  edits: Edit[];
  /** Inputs of each effect, load and const: the names it depends on. */
  dependencies: Map<Statement, string[]>;
  /** Names that need a stable identity because an effect or load depends on them. */
  memoized: Set<string>;
  /** The store values that the component shows or depends on, as `cart.items`, or `cart` for all of it. */
  storeValues: string[];
}

export interface AnalysedStore extends AnalysedComponent {
  store: Store;
}

export interface Analysis {
  components: AnalysedComponent[];
  stores: AnalysedStore[];
  /** Local names that the file imports from "react", by their exported name. */
  reactImports: Map<string, string>;
  /** Where generated imports go: after directives such as "use client". */
  importOffset: number;
}

const traverse = ((traverseModule as unknown as { default?: typeof traverseModule }).default ?? traverseModule) as typeof traverseModule;
const HOOK = /^use[A-Z]/;
const RENDER_CALLS = /^(?:map|flatMap|filter|forEach|reduce|reduceRight|some|every|find|findIndex|findLast|sort|toSorted|useMemo)$/;
const ARRAY_MUTATORS = /^(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)$/;
const COLLECTION_MUTATORS = /^(?:set|add|delete|clear)$/;
const STRING_METHODS = /^(?:trim|trimStart|trimEnd|toLowerCase|toUpperCase|includes|startsWith|endsWith|indexOf|join|toFixed|toString|padStart|padEnd|replace|replaceAll|charAt|test|some|every)$/;
const SLOTS: readonly string[] = ["idle", "loading", "error", "empty"];

export function analyse(source: string, file: FoldFile, diagnostics: Diagnostics): Analysis {
  const module = readModule(source, file, diagnostics);
  return {
    reactImports: module.reactImports,
    importOffset: module.importOffset,
    components: file.components.map((component) => new ComponentAnalyser(source, component, diagnostics, module).run()),
    stores: file.stores.map((store) => {
      const component: Component = { ...store, exported: "no", typeParameters: null, props: [], layouts: [], markup: [] };
      return { ...new ComponentAnalyser(source, component, diagnostics, module, true).run(), store };
    }),
  };
}

/** Checks the TypeScript outside components, with the components blanked out so offsets stay the same. */
function readModule(source: string, file: FoldFile, diagnostics: Diagnostics) {
  let text = source;
  for (const c of [...file.components, ...file.stores]) {
    text = text.slice(0, c.start) + text.slice(c.start, c.end).replace(/[^\n]/g, " ") + text.slice(c.end);
  }
  const reactImports = new Map<string, string>();
  const names = new Set<string>();
  /** Names that are stores, or probably are, because they come from a .fold file and start with a small letter. */
  const stores = new Set(file.stores.map((s) => s.name.text));
  let importOffset = 0;
  try {
    const { program } = parseModule(text, { sourceType: "module", plugins: ["typescript", "jsx"] });
    importOffset = program.directives.at(-1)?.end ?? program.interpreter?.end ?? 0;
    for (const statement of program.body) {
      if (statement.type !== "ImportDeclaration") continue;
      for (const s of statement.specifiers) {
        names.add(s.local.name);
        if (statement.source.value.endsWith(".fold") && /^[a-z]/.test(s.local.name)) stores.add(s.local.name);
        const typeOnly = statement.importKind === "type" || (s.type === "ImportSpecifier" && s.importKind === "type");
        if (statement.source.value === "react" && s.type === "ImportSpecifier" && s.imported.type === "Identifier" && !typeOnly) {
          reactImports.set(s.imported.name, s.local.name);
        }
      }
    }
  } catch (error) {
    const { pos = 0, message } = error as { pos?: number; message: string };
    diagnostics.error("FOLD002", `${message.replace(/ \(\d+:\d+\)$/, "").replace(/\.$/, "")}.`, { start: pos, end: pos + 1 });
  }
  return { reactImports, importOffset, names, stores };
}

type Module = ReturnType<typeof readModule>;

type Owner = Statement | Markup;
/** `rendered` is false when only an event can reach the read. */
type StoreRead = StoreEdit & { called: boolean; rendered: boolean };
type Read = { name: string; node: t.Node; path: NodePath; deferred: boolean; rendered: boolean };

class ComponentAnalyser {
  private readonly names = new Map<string, Reactive>();
  private readonly edits: Edit[] = [];
  private readonly reads = new Map<Owner, Read[]>();
  private readonly storeReads = new Map<Owner, StoreRead[]>();
  private readonly dependencies = new Map<Statement, string[]>();
  private readonly source: string;
  private readonly component: Component;
  private readonly diagnostics: Diagnostics;
  private readonly module: Module;
  private readonly isStore: boolean;
  private readonly hasBrokenLines: boolean;

  constructor(source: string, component: Component, diagnostics: Diagnostics, module: Module, isStore = false) {
    this.source = source;
    this.component = component;
    this.diagnostics = diagnostics;
    this.module = module;
    this.isStore = isStore;
    this.hasBrokenLines = diagnostics.list.some((d) => d.start >= component.start && d.end <= component.end);
  }

  run(): AnalysedComponent {
    const { component } = this;
    this.collectNames();
    for (const statement of component.statements) {
      for (const [code, role] of partsOf(statement)) if (code.node) this.visit(statement, code.node, role);
    }
    for (const markup of component.markup) if (markup.node) this.visit(markup, markup.node, "markup");
    const storeValues = this.connectStores();
    this.checkOrder();
    this.checkLayouts();
    for (const s of component.statements) {
      if (s.kind !== "function" && s.kind !== "state" && s.kind !== "use") this.dependencies.set(s, this.inputsOf(s));
    }
    this.checkEffectLoops();
    return { component, names: this.names, edits: this.edits, dependencies: this.dependencies, memoized: this.findMemoized(), storeValues };
  }

  // ---- Names

  private collectNames(): void {
    const { component, source } = this;
    const add = (kind: Reactive["kind"], name: Name, statement: Statement | null, type: Span | null) => {
      if (this.names.has(name.text)) {
        this.error("FOLD016", `"${name.text}" is already declared in ${component.name.text}. Pick another name.`, name);
        return;
      }
      if (this.isStore && name.text === "useValue") {
        this.error("FOLD016", 'Every store already has "useValue". Pick another name.', name);
      }
      if (name.text === "signal" && component.statements.some((s) => s.kind === "load")) {
        this.error("FOLD016", '"signal" is the abort signal that load provides. Pick another name.', name);
      }
      this.names.set(name.text, { kind, name, statement, typeText: type && source.slice(type.start, type.end) });
    };
    for (const p of component.props) add("prop", p.name, null, p.type);
    for (const s of component.statements) {
      if (s.kind === "use") {
        for (const name of s.names) {
          add("store", name, s, null);
          if (!this.module.stores.has(name.text) && !this.module.names.has(name.text)) {
            this.error("FOLD022", `There is no store called "${name.text}" here. Import it first, such as import { ${name.text} } from "./${name.text}.fold".`, name);
          }
        }
      } else if (this.isStore && s.kind === "const" && (s.names.length !== 1 || (s.code.node?.type === "VariableDeclaration" && s.code.node.declarations[0]!.id.type !== "Identifier"))) {
        this.error("FOLD001", "In a store, give each const its own line and one name, such as const total = 0.", s);
      } else if (s.kind === "const") for (const name of s.names) add("const", name, s, null);
      else if (s.kind !== "effect") add(s.kind, s.name, s, s.kind === "function" ? null : s.type);
    }
  }

  /** The Fold name an identifier refers to, or null when a closer variable has the same name. */
  private lookup(path: NodePath, name: string): Reactive | null {
    const binding = path.scope.getBinding(name);
    if (binding && !binding.scope.path.isProgram()) return null;
    return this.names.get(name) ?? null;
  }

  // ---- Expressions

  private visit(owner: Owner, node: t.Node, role: Role): void {
    const reads = this.reads.get(owner) ?? [];
    this.reads.set(owner, reads);
    const storeReads = this.storeReads.get(owner) ?? [];
    this.storeReads.set(owner, storeReads);
    const statement = t.isStatement(node) ? node : t.expressionStatement(node as t.Expression);

    traverse(t.file(t.program([statement])), {
      Identifier: (path) => {
        const { name } = path.node;
        if (!path.isReferencedIdentifier()) return;
        if (this.module.stores.has(name) && !this.names.has(name)) this.checkMissingUse(path, role);
        if (!this.names.has(name)) return;
        if (path.parentPath?.isUpdateExpression() || path.findParent((p) => p.isTSType())) return;
        const found = this.lookup(path, name);
        if (!found) return;
        const rendered = role === "markup" ? !isDeferred(path) && !isEventHandler(path) : true;
        if (found.kind === "store") {
          const read = this.storeRead(path, role, rendered);
          if (read) storeReads.push(read);
          return;
        }
        reads.push({ name, node: path.node, path, deferred: path.getFunctionParent() !== null, rendered });
      },
      ThisExpression: (path) => {
        const home = path.findParent((p) => p.isClassBody() || p.isObjectMethod() || p.isFunctionExpression());
        if (!home) this.error("FOLD004", 'Fold has no "this". Use the name directly.', spanOf(path.node));
      },
      AssignmentExpression: (path) => this.write(role, path, path.node.left),
      UpdateExpression: (path) => this.write(role, path, path.node.argument),
      ForXStatement: (path) => {
        if (path.node.left.type !== "VariableDeclaration") this.write(role, path, path.node.left);
      },
      CallExpression: (path) => {
        this.checkMutatingCall(path);
        this.checkHook(path, role);
        this.checkMapKeys(path);
      },
      JSXAttribute: (path) => {
        if (path.node.name.name === "bind") this.bind(path);
      },
      JSXElement: (path) => {
        const { name } = path.node.openingElement;
        if (name.type === "JSXIdentifier" && name.name === "Each" && !this.module.names.has("Each")) this.each(path, node);
      },
    });
  }

  private write(role: Role, path: NodePath, target: t.Node): void {
    if (target.type === "MemberExpression") return this.checkMemberWrite(role, path, target);
    if (target.type !== "Identifier") {
      for (const name of Object.keys(t.getBindingIdentifiers(target))) {
        if (this.lookup(path, name)) {
          this.error("FOLD005", `Set "${name}" in its own statement, such as ${name} = value.`, spanOf(target));
        }
      }
      return;
    }
    const found = this.lookup(path, target.name);
    if (!found) return;
    const { name } = target;
    if (found.kind !== "state") {
      const what = { store: "a store", prop: "a prop", const: "a const", load: "loaded data", function: "a function" }[found.kind];
      this.error("FOLD005", `"${name}" is ${what}, so it cannot be assigned. Only state can change.`, spanOf(target));
      return;
    }
    if (path.isForXStatement()) {
      this.error("FOLD005", `A loop cannot assign to the state "${name}". Use a const in the loop.`, spanOf(target));
      return;
    }
    const node = path.node as WriteEdit["node"];
    if (role !== "function" && role !== "effect" && !isDeferred(path)) {
      this.error("FOLD006", `"${name}" changes while the component renders. Move this into a function or an effect.`, spanOf(node));
      return;
    }
    if (!isStatementPosition(path)) {
      this.error("FOLD020", `This uses the result of changing "${name}". Change it in its own statement.`, spanOf(node));
    }
    // In a store, a change is there at once.
    if (this.isStore) this.checkOldValue(path, name, (p) => p.isIdentifier({ name }) && p.isReferencedIdentifier() && this.lookup(p, name) !== null);
    else this.checkReadAfterWrite(path, name);
    this.edits.push({ kind: "write", ...spanOf(node), node, state: name });
  }

  private checkReadAfterWrite(write: NodePath, name: string): void {
    const home = write.getFunctionParent() ?? write.scope.getProgramParent().path;
    const loop = write.findParent((p) => p === home || p.isLoop());
    const inLoop = loop && loop !== home ? loop.node : null;
    home.traverse({
      Identifier: (read) => {
        if (read.node.name !== name || !read.isReferencedIdentifier() || !this.lookup(read, name)) return;
        if (read.parentPath?.isUpdateExpression()) return;
        const { start, end } = spanOf(read.node);
        const after = start >= write.node.end! && !areExclusive(write, read);
        const nextTurn = inLoop !== null && start >= inLoop.start! && end <= inLoop.end!;
        if (!after && !nextTurn) return;
        this.error(
          "FOLD003",
          `"${name}" still has its old value here, because React applies the change on the next render. Put the new value in a const first and use that.`,
          { start, end },
        );
      },
    });
  }

  /**
   * Finds a change to shared state that is worked out from a value read before an `await`. Another
   * component may have changed the state while this one waited, and that change would be lost.
   */
  private checkOldValue(write: NodePath, name: string, isRead: (path: NodePath) => boolean): void {
    if (!write.isAssignmentExpression()) return;
    const home = write.getFunctionParent();
    if (!home) return;
    const report = (at: t.Node) =>
      this.error("FOLD023", `"${name}" may have changed during the await, and this would undo that change. Read ${name} after the await.`, spanOf(at));

    // cart.items = [...cart.items, await getItem()] reads the list first and then waits.
    const awaits: Span[] = [];
    const reads: t.Node[] = [];
    write.get("right").traverse({ AwaitExpression: (p) => void awaits.push(spanOf(p.node)) });
    if (write.get("right").isAwaitExpression()) awaits.push(spanOf(write.node.right));
    write.get("right").traverse({ enter: (p) => void (isRead(p) && reads.push(p.node)) });
    if (write.node.operator !== "=" && awaits.length) return report(write.node.left);
    const early = reads.find((r) => awaits.some((a) => r.end! <= a.start));
    if (early) return report(early);

    // const old = items; await ...; items = [...old, item]
    write.get("right").traverse({ Identifier: (p) => check(p) });
    if (write.get("right").isIdentifier()) check(write.get("right") as NodePath<t.Identifier>);
    function check(p: NodePath<t.Identifier>): void {
      const declared = p.isReferencedIdentifier() ? p.scope.getBinding(p.node.name)?.path : null;
      if (!declared?.isVariableDeclarator() || declared.getFunctionParent() !== home) return;
      const init = declared.get("init") as NodePath;
      let old = isRead(init);
      init.traverse({ enter: (q) => void (old ||= isRead(q)) });
      if (!old) return;
      let waited = false;
      home!.traverse({
        Function: (q) => q.skip(),
        AwaitExpression: (q) => void (waited ||= q.node.start! >= declared.node.end! && q.node.end! <= write.node.start!),
      });
      if (waited) report(p.node);
    }
  }

  private checkMemberWrite(role: Role, path: NodePath, target: t.MemberExpression): void {
    const root = rootOf(target);
    const found = root && this.lookup(path, root.name);
    if (found?.kind === "store") {
      if (target.object !== root) {
        const holder = this.source.slice(target.object.start!, target.object.end!);
        this.error("FOLD007", `React cannot see a change inside "${holder}". Assign a changed copy to ${storeField(target) ?? holder}.`, spanOf(target));
      } else if (role !== "function" && role !== "effect" && !isDeferred(path)) {
        this.error("FOLD006", `"${root.name}" changes while the component renders. Move this into a function or an effect.`, spanOf(path.node));
      } else if (storeField(target)) {
        this.checkOldValue(path, storeField(target)!, (p) => p.isMemberExpression() && p.node.object.type === "Identifier" && storeField(p.node) === storeField(target));
      }
      return;
    }
    if (!found || (found.kind !== "state" && found.kind !== "prop" && found.kind !== "load")) return;
    if (found.kind === "prop" && !target.computed && t.isIdentifier(target.property, { name: "current" })) return;
    const name = root.name;
    const key = target.object === root && !target.computed && target.property.type === "Identifier" ? target.property.name : null;
    const fix = found.kind !== "state" ? "Copy it first." : key ? `Write ${name} = { ...${name}, ${key}: value }.` : `Assign a changed copy to ${name}.`;
    this.error("FOLD007", `React cannot see a change inside "${name}". ${fix}`, spanOf(target));
  }

  private checkMutatingCall(path: NodePath<t.CallExpression>): void {
    const { callee } = path.node;
    if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return;
    const root = rootOf(callee.object);
    const found = root && this.lookup(path, root.name);
    const method = callee.property.name;
    if (found?.kind === "store" && callee.object !== root && storeField(callee.object) === this.source.slice(callee.object.start!, callee.object.end!) && ARRAY_MUTATORS.test(method)) {
      const list = storeField(callee.object)!;
      return this.error("FOLD007", `${list}.${method}() changes "${list}" in place, so React cannot see it. Assign a changed copy to ${list}.`, spanOf(callee));
    }
    if (!found || (found.kind !== "state" && found.kind !== "prop")) return;
    const initial = found.statement?.kind === "state" ? found.statement.initial.node : null;
    const direct = callee.object === root;
    const isList = initial?.type === "ArrayExpression" || /(?:\[\]|^(?:Readonly)?Array<.*>)$/.test(found.typeText ?? "");
    const isCollection = (initial?.type === "NewExpression" && t.isIdentifier(initial.callee) && /^(?:Map|Set)$/.test(initial.callee.name))
      || /^(?:Map|Set)</.test(found.typeText ?? "");
    if (!direct || !((isList && ARRAY_MUTATORS.test(method)) || (isCollection && COLLECTION_MUTATORS.test(method)))) return;
    const name = root.name;
    const fix = method === "push" ? `Write ${name} = [...${name}, item].`
      : method === "sort" || method === "reverse" ? `Use ${name}.to${method === "sort" ? "Sorted" : "Reversed"}().`
      : `Assign a changed copy to ${name}.`;
    this.error("FOLD007", `${name}.${method}() changes "${name}" in place, so React cannot see it. ${fix}`, spanOf(callee));
  }

  private checkHook(path: NodePath<t.CallExpression>, role: Role): void {
    const { callee } = path.node;
    const name = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && callee.property.type === "Identifier" ? callee.property.name : "";
    if (!HOOK.test(name)) return;
    const branch = path.findParent((p) => p.isFunction() || p.isConditionalExpression() || p.isLogicalExpression());
    if (this.isStore) return this.error("FOLD021", `A store cannot call ${name}, because it lives outside of React. Call it in a component.`, spanOf(callee));
    if ((role === "const" || role === "state") && !branch) return;
    this.error("FOLD021", `Call ${name} in its own const at the top of the component, such as const value = ${name}(...).`, spanOf(callee));
  }

  // ---- HTML

  private bind(path: NodePath<t.JSXAttribute>): void {
    const element = path.parent as t.JSXOpeningElement;
    const at = spanOf(path.node);
    const tag = element.name.type === "JSXIdentifier" ? element.name.name : "";
    if (tag !== "input" && tag !== "select" && tag !== "textarea") {
      return this.error("FOLD017", "bind works on input, select and textarea. Pass value and onChange here.", at);
    }
    const { value } = path.node;
    const target = value?.type === "JSXExpressionContainer" ? value.expression : null;
    const members: string[] = [];
    let root: t.Node | null = target;
    while (root?.type === "MemberExpression" && !root.computed && root.property.type === "Identifier") {
      members.unshift(root.property.name);
      root = root.object;
    }
    const found = root?.type === "Identifier" ? this.lookup(path, root.name) : null;
    const store = found?.kind === "store" && members.length ? found.name.text : null;
    if (found?.kind !== "state" && !store) {
      // A state with a mistake in its own line is already reported there.
      if (!found && root?.type === "Identifier" && this.hasBrokenLines) return;
      return this.error("FOLD017", "bind needs a state, such as bind={query} or bind={form.email}.", at);
    }
    const attribute = (name: string) =>
      element.attributes.find((a): a is t.JSXAttribute => a.type === "JSXAttribute" && a.name.name === name);
    const typeValue = attribute("type")?.value;
    const type = tag === "input" && typeValue?.type === "StringLiteral" ? typeValue.value : "text";
    const control = type === "checkbox" || type === "radio" ? type : type === "number" || type === "range" ? "number" : "text";
    if (type === "file") return this.error("FOLD017", "A file input cannot use bind, because the browser owns its value. Use onChange.", at);
    if (attribute("multiple")) return this.error("FOLD017", "bind does not support multiple. Use value and onChange.", at);
    const clash = ["onChange", "checked", ...(control === "radio" ? [] : ["value"])].map(attribute).find(Boolean);
    if (clash && !(control === "checkbox" && clash.name.name === "value")) {
      return this.error("FOLD017", `bind already sets ${String(clash.name.name)}. Remove one of them.`, spanOf(clash));
    }
    const radioValue = attribute("value")?.value ?? null;
    if (control === "radio" && !radioValue) return this.error("FOLD017", 'A radio button with bind needs a value, such as value="small".', at);
    const state = store ? members.shift()! : found!.name.text;
    this.edits.push({ kind: "bind", ...at, name: spanOf(path.node.name), store, state, path: members, control, value: radioValue });
  }

  private each(path: NodePath<t.JSXElement>, root: t.Node): void {
    const { node } = path;
    const opening = spanOf(node.openingElement.name);
    let of: t.Expression | null = null;
    const slots: EachEdit["slots"] = {};
    for (const a of node.openingElement.attributes) {
      const name = a.type === "JSXAttribute" ? String(a.name.name) : "";
      const value = a.type === "JSXAttribute" ? a.value : null;
      const expression = value?.type === "JSXExpressionContainer" ? value.expression : value;
      if (!expression || expression.type === "JSXEmptyExpression" || (name !== "of" && !SLOTS.includes(name))) {
        this.error("FOLD018", "Each takes of, loading, error, empty and idle.", spanOf(a));
      } else if (name === "of") of = expression;
      else slots[name as EachSlot] = expression;
    }
    if (!of) return this.error("FOLD018", "Each needs a list, such as <Each of={items}>.", opening);
    const children = node.children.filter((c) => !(c.type === "JSXText" && !c.value.trim()) && !(c.type === "JSXExpressionContainer" && c.expression.type === "JSXEmptyExpression"));
    const [child] = children;
    const item = child?.type === "JSXExpressionContainer" ? child.expression : null;
    if (children.length !== 1 || !item || item.type === "JSXEmptyExpression") {
      return this.error("FOLD018", "Put one function inside Each, such as {(item) => <li key={item.id}>{item.name}</li>}.", opening);
    }
    this.checkKey(item);

    const load = of.type === "Identifier" && this.lookup(path, of.name)?.kind === "load" ? of.name : null;
    if (!load) {
      for (const name of ["idle", "loading", "error"] as const) {
        const slot = slots[name];
        if (slot) this.error("FOLD018", `${name} only works when "of" is loaded data. This is a plain list.`, spanOf(slot));
      }
    } else if (!slots.error) {
      this.diagnostics.warn("FOLD015", `Nothing shows when loading "${load}" fails. Add error={(error) => <p>{error.message}</p>}.`, opening);
    }

    const errorReads: EachEdit["errorReads"] = [];
    const { error } = slots;
    if (error?.type === "ArrowFunctionExpression" && error.params[0]?.type === "Identifier") {
      const { name } = error.params[0];
      path.traverse({
        ArrowFunctionExpression(inner) {
          if (inner.node !== error) return;
          for (const reference of inner.scope.getBinding(name)?.referencePaths ?? []) {
            const parent = reference.parent;
            errorReads.push({ node: reference.node as t.Identifier, shorthand: parent.type === "ObjectProperty" && parent.shorthand });
          }
        },
      });
    }
    const insideJsx = node === root || t.isJSXElement(path.parent) || t.isJSXFragment(path.parent);
    this.edits.push({ kind: "each", ...spanOf(node), of, load, slots, item, errorReads, insideJsx });
  }

  private checkMapKeys(path: NodePath<t.CallExpression>): void {
    const { callee, arguments: args } = path.node;
    if (callee.type !== "MemberExpression" || !t.isIdentifier(callee.property, { name: "map" })) return;
    if (path.findParent((p) => p.isJSXExpressionContainer()) && args[0]) this.checkKey(args[0]);
  }

  private checkKey(callback: t.Node): void {
    if (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression") return;
    const { body } = callback;
    const last = body.type === "BlockStatement" ? body.body.at(-1) : null;
    const result = body.type === "BlockStatement" ? (last?.type === "ReturnStatement" ? last.argument : null) : body;
    if (result?.type === "JSXFragment") {
      this.error("FOLD013", "Each item needs a key, and <> cannot have one. Use a tag with a key.", spanOf(result.openingFragment));
    }
    if (result?.type !== "JSXElement") return;
    const { attributes, name } = result.openingElement;
    if (attributes.some((a) => a.type === "JSXSpreadAttribute" || a.name.name === "key")) return;
    this.error("FOLD013", "Each item needs a key that stays the same, such as key={item.id}. Without it, React can mix up items.", spanOf(name));
  }

  // ---- Order, dependencies and memoization

  // ---- Stores

  private checkMissingUse(path: NodePath, role: Role): void {
    if (path.scope.getBinding((path.node as t.Identifier).name)?.scope.path.isProgram() === false) return;
    if (!path.parentPath?.isMemberExpression() || path.parentPath.node.object !== path.node) return;
    const { name } = path.node as t.Identifier;
    if (!this.isStore) {
      this.error("FOLD022", `Add "use ${name}" to ${this.component.name.text}, so that it updates when ${name} changes.`, spanOf(path.node));
    } else if (role !== "function") {
      this.error("FOLD022", `A store can read another store only in a function. Work this out in a component that uses both.`, spanOf(path.node));
    }
  }

  private storeRead(path: NodePath, role: Role, rendered: boolean): StoreRead | null {
    const { name } = path.node as t.Identifier;
    const member = path.parentPath?.isMemberExpression() && path.parentPath.node.object === path.node ? path.parentPath : null;
    const field = member && !member.node.computed && member.node.property.type === "Identifier" ? member.node.property.name : null;
    if (member?.parentPath?.isUpdateExpression()) return null;
    const outer = member?.parentPath;
    // Reading a value to change it, as in cart.count += 1, always uses the latest one.
    if (outer?.isAssignmentExpression() && outer.node.left === member!.node) return null;
    const called = Boolean(outer?.isCallExpression() && outer.node.callee === member!.node);
    // An effect or a load that calls a store function does something. It does not show its result.
    if (called && (role === "effect" || role === "load")) return null;
    const parent = path.parentPath;
    const shorthand = Boolean(parent?.isObjectProperty() && parent.node.shorthand);
    const whole = field === null || called;
    return {
      kind: "store", ...spanOf(whole ? path.node : member!.node), store: name, field: whole ? null : field,
      shorthand, called, rendered,
    };
  }

  /**
   * Decides which reads of a store need the value of this render. Those get a hook and an edit.
   * Reads in event handlers stay as they are, and always see the latest value.
   */
  private connectStores(): string[] {
    const rendered = new Set<Statement>();
    const reach = (owner: Owner) => {
      for (const read of this.reads.get(owner) ?? []) {
        const { statement } = this.names.get(read.name)!;
        if (!read.rendered || statement?.kind !== "function" || rendered.has(statement)) continue;
        rendered.add(statement);
        reach(statement);
      }
    };
    for (const s of this.component.statements) if (s.kind !== "function") reach(s);
    for (const m of this.component.markup) reach(m);

    const values = new Set<string>();
    for (const [owner, reads] of this.storeReads) {
      const isEvent = "kind" in owner && owner.kind === "function" && !rendered.has(owner);
      for (const read of reads) {
        if (isEvent || !read.rendered) continue;
        const { called: _called, rendered: _rendered, ...edit } = read;
        values.add(edit.field === null ? edit.store : `${edit.store}.${edit.field}`);
        this.edits.push(edit);
      }
    }
    for (const e of this.edits) if (e.kind === "bind" && e.store) values.add(`${e.store}.${e.state}`);
    return [...values];
  }

  private checkOrder(): void {
    for (const statement of this.component.statements) {
      if (statement.kind === "function" || statement.kind === "effect" || statement.kind === "use") continue;
      for (const read of this.reads.get(statement) ?? []) {
        const found = this.names.get(read.name)!;
        if (!found.statement || found.kind === "function" || found.name.start < statement.start) continue;
        if (statement.kind === "load" || !read.deferred) {
          this.error("FOLD008", `"${read.name}" is used before it is declared. Move its line above this one.`, spanOf(read.node));
        }
      }
    }
  }

  /** The reactive names a statement depends on. Functions count as the names they read. */
  private inputsOf(statement: Statement): string[] {
    const inputs = new Set<string>();
    const seen = new Set<Statement>();
    const visit = (from: Statement) => {
      if (seen.has(from)) return;
      seen.add(from);
      for (const e of this.edits) {
        if (e.kind === "store" && e.start >= from.start && e.end <= from.end) inputs.add(e.field === null ? e.store : `${e.store}.${e.field}`);
      }
      for (const { name } of this.reads.get(from) ?? []) {
        const { statement: declared, kind } = this.names.get(name)!;
        if (declared && (kind === "function" || isFunctionConst(declared))) visit(declared);
        else if (declared !== statement) inputs.add(name);
      }
    };
    visit(statement);
    return [...inputs];
  }

  private findMemoized(): Set<string> {
    const memoized = new Set<string>();
    const visit = (statement: Statement) => {
      for (const name of this.dependencies.get(statement) ?? []) {
        const declared = this.names.get(name)?.statement;
        if (!declared || declared.kind === "use" || memoized.has(name)) continue;
        if (declared.kind === "load" || (declared.kind === "const" && needsMemo(declared.code.node))) {
          memoized.add(name);
          visit(declared);
        }
      }
    };
    for (const s of this.component.statements) if (s.kind === "effect" || s.kind === "load") visit(s);
    return memoized;
  }

  private checkEffectLoops(): void {
    for (const s of this.component.statements) {
      if (s.kind !== "effect" || s.body.node?.type !== "BlockStatement") continue;
      for (const line of s.body.node.body) {
        if (line.type !== "ExpressionStatement") continue;
        const edit = this.edits.find((e) => e.kind === "write" && e.node === line.expression) as WriteEdit | undefined;
        if (edit && this.dependencies.get(s)!.includes(edit.state)) {
          this.error("FOLD014", `This effect reads "${edit.state}" and always changes it, so it would run forever. Use a const, or change it inside a condition.`, edit);
        }
      }
    }
  }

  // ---- Layout

  private checkLayouts(): void {
    const { layouts, markup } = this.component;
    if (!layouts.length) return;
    const tags = new Map<string, Markup>();
    for (const m of markup) {
      const name = m.tag?.text;
      if (!m.tag || !name) {
        this.error("FOLD012", "With a layout, put this inside one of its areas.", m);
      } else if (tags.has(name)) {
        this.error("FOLD012", `<${name}> appears twice. Each area has one tag.`, m.tag);
      } else tags.set(name, m);
      const attributes = m.node?.type === "JSXElement" ? m.node.openingElement.attributes : [];
      const style = attributes.find((a) => a.type === "JSXAttribute" && a.name.name === "style");
      if (style) this.error("FOLD012", "The layout sets style on this tag. Use className, or put the style on a tag inside it.", spanOf(style));
    }
    layouts.forEach((layout, index) => {
      this.checkGrid(layout, tags);
      if (index === 0 && layout.below !== null) this.error("FOLD019", 'The first layout is for all screens. Remove "below" from it.', layout);
      if (index > 0 && layout.below === null) this.error("FOLD019", "Say when this layout applies, such as layout(below: 640).", layout);
    });
    for (const [name, m] of tags) {
      const missing = layouts.find((l) => !l.rows.flat().some((cell) => cell.text === name));
      if (!missing || !m.tag) continue;
      const which = missing.below === null ? "the layout" : `the layout for screens below ${missing.below}`;
      this.error("FOLD012", `<${name}> is not in ${which}. Add ${name} to one of its rows.`, m.tag);
    }
  }

  private checkGrid(layout: Layout, tags: Map<string, Markup>): void {
    const width = layout.rows[0]!.length;
    const boxes = new Map<string, { cell: Name; left: number; right: number; top: number; bottom: number; count: number }>();
    layout.rows.forEach((row, y) => {
      if (row.length !== width) {
        const at = { start: row[0]!.start, end: row.at(-1)!.end };
        this.error("FOLD009", `This row has ${count(row.length, "cell")}, but the first row has ${width}.`, at);
      }
      row.forEach((cell, x) => {
        if (cell.text === ".") return;
        const box = boxes.get(cell.text) ?? { cell, left: x, right: x, top: y, bottom: y, count: 0 };
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.bottom = y;
        box.count++;
        boxes.set(cell.text, box);
      });
    });
    for (const [name, box] of boxes) {
      if ((box.right - box.left + 1) * (box.bottom - box.top + 1) !== box.count) {
        this.error("FOLD010", `"${name}" does not form a rectangle, so it cannot be one area.`, box.cell);
      } else if (!tags.has(name)) {
        this.error("FOLD011", `The layout has "${name}", but there is no <${name}> tag below it.`, box.cell);
      }
    }
  }

  private error(code: string, message: string, at: Span): void {
    this.diagnostics.error(code, message, at);
  }
}

// ---- Helpers

type Role = "state" | "const" | "load" | "function" | "effect" | "markup";

function partsOf(s: Statement): [Embedded, Role][] {
  switch (s.kind) {
    case "state": return [[s.initial, "state"]];
    case "const": return [[s.code, "const"]];
    case "function": return [[s.code, "function"]];
    case "effect": return [[s.body, "effect"]];
    case "use": return [];
    case "load": return loadParts(s).map((part) => [part, "load"]);
  }
}

function loadParts(s: LoadStatement): Embedded[] {
  return [s.value, s.when, s.debounce].filter((part) => part !== null);
}

function rootOf(node: t.Node): t.Identifier | null {
  let current = node;
  while (current.type === "MemberExpression" || current.type === "TSNonNullExpression") {
    current = current.type === "MemberExpression" ? current.object : current.expression;
  }
  return current.type === "Identifier" ? current : null;
}

/** `cart.items` for any path that starts with it. */
function storeField(node: t.Node): string | null {
  let current = node;
  while (current.type === "MemberExpression" || current.type === "TSNonNullExpression") {
    if (current.type === "TSNonNullExpression") current = current.expression;
    else if (current.object.type === "Identifier") {
      return !current.computed && current.property.type === "Identifier" ? `${current.object.name}.${current.property.name}` : null;
    } else current = current.object;
  }
  return null;
}

/** Whether an expression is the handler itself, as in `onClick={save}` or `onClick={cart.clear}`. */
function isEventHandler(path: NodePath): boolean {
  let top = path;
  while (top.parentPath && !top.parentPath.isJSXExpressionContainer()) {
    if (top.parentPath.isCallExpression() || top.isFunction()) return false;
    top = top.parentPath;
  }
  const attribute = top.parentPath?.parentPath;
  return Boolean(attribute?.isJSXAttribute() && /^on[A-Z]/.test(String(attribute.node.name.name)));
}

/** Whether a write in HTML or a const runs later, from an event, rather than during render. */
function isDeferred(path: NodePath): boolean {
  let fn = path.getFunctionParent();
  while (fn) {
    const parent = fn.parentPath;
    const call = parent?.isCallExpression() ? parent.node : null;
    const calledNow = call !== null && (call.callee === fn.node || (call.callee.type === "MemberExpression" && t.isIdentifier(call.callee.property) && RENDER_CALLS.test(call.callee.property.name))
      || (t.isIdentifier(call.callee) && RENDER_CALLS.test(call.callee.name)));
    const holder = parent?.isJSXExpressionContainer() ? parent.parentPath : null;
    const slot = holder?.isJSXAttribute() && SLOTS.includes(String(holder.node.name.name)) && t.isJSXOpeningElement(holder.parent) && t.isJSXIdentifier(holder.parent.name, { name: "Each" });
    if (!calledNow && !holder?.isJSXElement() && !slot) return true;
    fn = fn.getFunctionParent();
  }
  return false;
}

/** Whether nothing uses the value of the expression, so it can become a setter call. */
function isStatementPosition(path: NodePath): boolean {
  let child = path;
  let parent = path.parentPath;
  while (parent) {
    if (parent.isExpressionStatement()) return true;
    if (parent.isArrowFunctionExpression()) return parent.node.body === child.node;
    if (parent.isForStatement()) return parent.node.test !== child.node;
    if (parent.isUnaryExpression({ operator: "void" })) return true;
    if (parent.isLogicalExpression() && parent.node.left === child.node) return false;
    if (parent.isConditionalExpression() && parent.node.test === child.node) return false;
    if (!parent.isLogicalExpression() && !parent.isConditionalExpression() && !parent.isSequenceExpression()) return false;
    child = parent;
    parent = parent.parentPath;
  }
  return false;
}

/** Whether two places can never run one after the other, such as the two sides of an if. */
function areExclusive(write: NodePath, read: NodePath): boolean {
  const shared = write.findParent((p) => read.isDescendant(p));
  for (let p: NodePath | null = write; p && p !== shared; p = p.parentPath) {
    if (p.isBlockStatement() || p.isSwitchCase()) {
      const body: t.Statement[] = p.isBlockStatement() ? p.node.body : (p.node as t.SwitchCase).consequent;
      const last = body.at(-1);
      if (last && /^(?:Return|Throw|Break|Continue)Statement$/.test(last.type)) return true;
    }
    if (p.isReturnStatement()) return true;
    if (p.parentPath === shared && (shared.isIfStatement() || shared.isConditionalExpression())) {
      const { consequent, alternate } = shared.node;
      const inside = (n: t.Node | null | undefined) => Boolean(n && read.node.start! >= n.start! && read.node.end! <= n.end!);
      if (p.node === consequent && inside(alternate)) return true;
    }
  }
  return false;
}

function isFunctionConst(s: Statement): boolean {
  if (s.kind !== "const" || s.code.node?.type !== "VariableDeclaration") return false;
  const init = s.code.node.declarations[0]?.init;
  return init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression";
}

/** Whether a const can be a new object on every render, which would restart an effect each time. */
function needsMemo(node: t.Node | null): boolean {
  if (node?.type !== "VariableDeclaration" || node.declarations.length !== 1) return false;
  const [d] = node.declarations;
  return d?.id.type === "Identifier" && Boolean(d.init) && !isPlainValue(d.init!) && !callsHook(d.init!);
}

function isPlainValue(node: t.Node): boolean {
  switch (node.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": case "NullLiteral":
    case "TemplateLiteral": case "BinaryExpression": case "UnaryExpression":
    case "Identifier": case "MemberExpression": case "OptionalMemberExpression":
      return true;
    case "LogicalExpression": return isPlainValue(node.left) && isPlainValue(node.right);
    case "ConditionalExpression": return isPlainValue(node.consequent) && isPlainValue(node.alternate);
    case "TSAsExpression": case "TSNonNullExpression": case "TSSatisfiesExpression": return isPlainValue(node.expression);
    case "CallExpression":
      if (t.isIdentifier(node.callee)) return /^(?:String|Number|Boolean|encodeURIComponent|parseInt|parseFloat)$/.test(node.callee.name);
      return node.callee.type === "MemberExpression" && t.isIdentifier(node.callee.property)
        && (STRING_METHODS.test(node.callee.property.name) || t.isIdentifier(node.callee.object, { name: "Math" }));
    default: return false;
  }
}

export function callsHook(node: t.Node): boolean {
  let found = false;
  t.traverseFast(node, (n) => {
    if (n.type === "CallExpression" && ((t.isIdentifier(n.callee) && (HOOK.test(n.callee.name) || n.callee.name === "use"))
      || (n.callee.type === "MemberExpression" && t.isIdentifier(n.callee.property) && HOOK.test(n.callee.property.name)))) found = true;
  });
  return found;
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
