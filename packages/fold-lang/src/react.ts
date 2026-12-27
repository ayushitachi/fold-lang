import * as t from "@babel/types";
import type { ConstStatement, EffectStatement, Layout, LoadStatement, Markup, Prop, Span, StateStatement, Statement } from "./ast.ts";
import { type AnalysedComponent, type AnalysedStore, type Analysis, type BindEdit, callsHook, type EachEdit, type Edit, type StoreEdit, type WriteEdit } from "./analyse.ts";
import { Output } from "./output.ts";
import { spanOf } from "./parser.ts";

const IDENTIFIERS = /(?<![.\w$])[A-Za-z_$][\w$]*/g;

/** Area names that become the matching HTML element. All others become a div. */
const AREA_TAGS: Record<string, string> = {
  sidebar: "aside",
  ...Object.fromEntries(["header", "footer", "main", "nav", "aside", "section", "article", "form", "figure", "ul", "ol"].map((tag) => [tag, tag])),
};

export function areaTag(name: string): string {
  return Object.hasOwn(AREA_TAGS, name) ? AREA_TAGS[name]! : "div";
}

/** Prints the file as React and TypeScript. */
export function toReact(source: string, analysis: Analysis): Output {
  const taken = new Set(source.match(IDENTIFIERS));
  const hooks = new Map<string, string>();
  const hook = (name: string): string => {
    let local = analysis.reactImports.get(name) ?? hooks.get(name);
    if (!local) hooks.set(name, (local = unique(name, taken)));
    return local;
  };
  const body = new Output(source);
  let at = analysis.importOffset;
  const blocks = [...analysis.components, ...analysis.stores].sort((a, b) => a.component.start - b.component.start);
  for (const analysed of blocks) {
    body.copy({ start: at, end: analysed.component.start });
    const printer = "store" in analysed ? new StorePrinter(source, body, analysed, taken, hook) : new ComponentPrinter(source, body, analysed, taken, hook);
    printer.print();
    at = analysed.component.end;
  }
  body.copy({ start: at, end: source.length });

  const out = new Output(source);
  out.copy({ start: 0, end: analysis.importOffset });
  if (hooks.size) {
    const names = [...hooks].sort().map(([name, local]) => (name === local ? name : `${name} as ${local}`));
    out.add(`${analysis.importOffset ? "\n" : ""}import { ${names.join(", ")} } from "react";\n`);
  }
  const shift = out.text.length;
  for (const s of body.segments) out.segments.push({ ...s, output: s.output + shift });
  return out.add(body.text);
}

function unique(name: string, taken: Set<string>): string {
  let result = name;
  for (let i = 2; taken.has(result); i++) result = `${name}${i}`;
  return result;
}

class ComponentPrinter {
  protected readonly source: string;
  protected readonly out: Output;
  protected readonly analysed: AnalysedComponent;
  protected readonly taken: Set<string>;
  protected readonly hook: (name: string) => string;
  private readonly setters = new Map<string, string>();
  /** The variables that hold store values, by `cart.items`. */
  private readonly storeNames = new Map<string, string>();
  /** Replacements for the parameter of an inline error callback. */
  private readonly renames = new Map<number, { end: number; text: string }>();

  constructor(source: string, out: Output, analysed: AnalysedComponent, taken: Set<string>, hook: (name: string) => string) {
    this.source = source;
    this.out = out;
    this.analysed = analysed;
    this.taken = taken;
    this.hook = hook;
  }

  print(): void {
    const { out } = this;
    const { component } = this.analysed;
    const defaults = this.stableDefaults();
    if (component.exported !== "no") out.add(component.exported === "default" ? "export default " : "export ");
    out.add("function ").copy(component.name);
    if (component.typeParameters) out.copy(component.typeParameters);
    out.add("(");
    this.props(component.props, defaults);
    out.add(") {\n");
    const effects = component.statements.filter((s) => s.kind === "effect");
    for (const value of this.analysed.storeValues) this.storeValue(value);
    for (const s of component.statements) {
      if (s.kind === "effect" || s.kind === "use") continue;
      this.comments(s.comments);
      if (s.kind === "state") this.state(s);
      else if (s.kind === "const") this.constant(s);
      else if (s.kind === "load") this.load(s);
      else this.copy(s.code);
      out.add("\n\n");
    }
    // Effects come last, so they can depend on anything the component declares.
    for (const s of effects) {
      this.comments(s.comments);
      this.effect(s);
      out.add("\n\n");
    }
    if (component.layouts.length) this.grid(component.layouts, component.markup);
    else this.html(component.markup);
    out.add("}");
  }

  // ---- Props

  /** Moves object and list defaults out of the component, so that they stay the same between renders. */
  private stableDefaults(): Map<Prop, string> {
    const { component } = this.analysed;
    const names = new Map<Prop, string>();
    if (component.typeParameters) return names;
    for (const p of component.props) {
      if (!p.initial || !/^[[{]/.test(this.source.slice(p.initial.start, p.initial.end))) continue;
      const name = unique(`default${capitalize(p.name.text)}`, this.taken);
      this.taken.add(name);
      names.set(p, name);
      this.out.add(`const ${name}: `).copy(p.type).add(" = ").copy(p.initial).add(";\n\n");
    }
    return names;
  }

  private props(props: Prop[], defaults: Map<Prop, string>): void {
    if (!props.length) return;
    const { out } = this;
    out.add("{ ");
    props.forEach((p, i) => {
      if (i) out.add(", ");
      if (p.rest) out.add("...");
      out.copy(p.name);
      if (defaults.has(p)) out.add(` = ${defaults.get(p)}`);
      else if (p.initial) out.add(" = ").copy(p.initial);
    });
    out.add(" }: ");
    const named = props.filter((p) => !p.rest);
    if (named.length) {
      out.add("{ ");
      for (const p of named) out.copy(p.name).add(p.initial || p.optional ? "?: " : ": ").copy(p.type).add("; ");
      out.add("}");
    }
    const rest = props.find((p) => p.rest);
    if (rest) out.add(named.length ? " & " : "").copy(rest.type);
  }

  // ---- Stores

  private storeValue(value: string): void {
    const [store, field] = value.split(".") as [string, string?];
    const name = this.storeName(value);
    this.out.add(`const ${name} = ${store}.useValue((${store}) => ${store}${field ? `.${field}` : ""});\n\n`);
  }

  private storeName(value: string): string {
    let name = this.storeNames.get(value);
    if (!name) {
      const [store, field] = value.split(".") as [string, string?];
      this.storeNames.set(value, (name = unique(`${store}${field ? capitalize(field) : "Now"}`, this.taken)));
    }
    return name;
  }

  private storeRead(edit: StoreEdit): void {
    const name = this.storeName(edit.field === null ? edit.store : `${edit.store}.${edit.field}`);
    this.out.replace(edit, edit.shorthand ? `${edit.store}: ${name}` : name);
  }

  /** The names a statement depends on, as they are called in the output. */
  private inputs(s: Statement): string[] {
    const { dependencies, storeValues } = this.analysed;
    return dependencies.get(s)!.map((name) => (storeValues.includes(name) ? this.storeName(name) : name));
  }

  // ---- Statements

  protected comments(comments: Span | null): void {
    if (comments) this.out.copy(comments).add("\n");
  }

  private state(s: StateStatement): void {
    const { out } = this;
    out.add("const [").copy(s.name).add(`, ${this.setter(s.name.text)}] = ${this.hook("useState")}`);
    if (s.type) out.add("<").copy(s.type).add(">");
    const { node } = s.initial;
    // A call runs once instead of on every render. A stored function must not be mistaken for that call.
    const lazy = node !== null && (this.holdsFunction(s, node) || (runsCode(node) && !callsHook(node)));
    out.add(lazy ? "(() => " : "(");
    this.copy(s.initial, lazy && node?.type === "ObjectExpression");
    out.add(");");
  }

  private constant(s: ConstStatement): void {
    const { node } = s.code;
    const declaration = node?.type === "VariableDeclaration" ? node.declarations[0] : null;
    const name = s.names[0]?.text;
    if (!name || !declaration?.init || !this.analysed.memoized.has(name)) {
      this.copy(s.code);
      this.out.add(";");
      return;
    }
    this.copy({ start: s.code.start, end: declaration.init.start! });
    this.out.add(`${this.hook("useMemo")}(() => `);
    this.copy(spanOf(declaration.init), declaration.init.type === "ObjectExpression");
    this.out.add(`, [${this.inputs(s).join(", ")}]);`);
  }

  private effect(s: EffectStatement): void {
    this.out.add(`${this.hook("useEffect")}(() => `);
    this.copy(s.body);
    this.out.add(`, [${this.inputs(s).join(", ")}]);`);
  }

  private load(s: LoadStatement): void {
    const { out } = this;
    const name = s.name.text;
    const inputs = this.inputs(s);
    const result = unique(`${name}Result`, this.taken);
    const setResult = unique(`set${capitalize(result)}`, this.taken);
    // These live inside the effect, so they only have to avoid the names used there.
    const used = new Set([...inputs, ...(this.source.slice(s.start, s.end).match(IDENTIFIERS) ?? [])]);
    const [data, error, controller, run, timer] = ["data", "error", "controller", "run", "timer"]
      .map((n) => unique(n, used)) as [string, string, string, string, string];
    const list = inputs.join(", ");
    const saved = inputs.length ? `inputs: { ${list} }, ` : "";

    out.add(`const [${result}, ${setResult}] = ${this.hook("useState")}<{ `);
    if (inputs.length) out.add(`inputs: { ${inputs.map((i) => `${i}: typeof ${i}`).join("; ")} }; `);
    out.add("data: ").copy(s.type).add(" | null; error: Error | null } | null>(null);\n\n");

    out.add(`${this.hook("useEffect")}(() => {\n`);
    if (s.when) {
      out.add("if (!(");
      this.copy(s.when);
      out.add(")) return;\n");
    }
    out.add(`const ${controller} = new AbortController();\nconst { signal } = ${controller};\n`);
    out.add(`const ${run} = async () => {\ntry {\nconst ${data}: `).copy(s.type).add(" = await ");
    this.wrapped(s.value);
    const dataField = data === "data" ? "data" : `data: ${data}`;
    out.add(`;\nif (!signal.aborted) ${setResult}({ ${saved}${dataField}, error: null });\n`);
    out.add(`} catch (${error}) {\nif (!signal.aborted) ${setResult}({ ${saved}data: null, error: ${error} instanceof Error ? ${error} : new Error(String(${error})) });\n}\n};\n`);
    if (s.debounce) {
      out.add(`const ${timer} = setTimeout(${run}, `);
      this.copy(s.debounce);
      out.add(`);\nreturn () => {\nclearTimeout(${timer});\n${controller}.abort();\n};\n`);
    } else out.add(`void ${run}();\nreturn () => ${controller}.abort();\n`);
    out.add(`}, [${list}]);\n\n`);

    const memo = this.analysed.memoized.has(name);
    out.add("const ").copy(s.name).add(memo ? ` = ${this.hook("useMemo")}(() => ` : " = ");
    if (s.when) {
      out.add("!(");
      this.copy(s.when);
      out.add(') ? { status: "idle" as const } : ');
    }
    const outdated = inputs.map((i) => ` || !Object.is(${result}.inputs.${i}, ${i})`).join("");
    out.add(`${result} === null${outdated} ? { status: "loading" as const } : `);
    out.add(`${result}.error !== null ? { status: "error" as const, error: ${result}.error } : `);
    out.add(`{ status: "ready" as const, data: ${result}.data as `).copy(s.type).add(" }");
    out.add(memo ? `, [${[result, ...inputs].join(", ")}]);` : ";");
  }

  // ---- HTML

  private html(markup: Markup[]): void {
    const [only] = markup;
    const single = markup.length === 1 && only!.node?.type === "JSXElement" && !this.editAt(only!, "each");
    this.out.add("return (\n");
    if (!single) this.out.add("<>\n");
    for (const m of markup) {
      this.copy(m);
      this.out.add("\n");
    }
    if (!single) this.out.add("</>\n");
    this.out.add(");\n");
  }

  private grid(layouts: Layout[], markup: Markup[]): void {
    const { out } = this;
    const { name } = this.analysed.component;
    const rules = (className: string) => layouts.map((l) => gridRule(className, l)).join("\n");
    const className = `${name.text}-${hash(rules(name.text))}`;
    const css = unique("layoutStyles", this.taken);
    out.add(`const ${css} = \`\n${rules(className)}\n\`;\n\n`);
    out.add(`return (\n<div className="${className}">\n<style href="${className}" precedence="default">{${css}}</style>\n`);
    for (const m of markup) {
      if (m.node?.type !== "JSXElement") continue;
      const { openingElement, closingElement } = m.node;
      const area = m.tag!.text;
      const tag = areaTag(area);
      out.add("<").replace(m.tag!, tag).add(` style={{ gridArea: "${area}" }}`);
      this.copy({ start: m.tag!.end, end: openingElement.end! });
      if (closingElement) {
        this.copy({ start: openingElement.end!, end: closingElement.start! });
        out.add("</").replace(spanOf(closingElement.name), tag).add(">");
      }
      out.add("\n");
    }
    out.add("</div>\n);\n");
  }

  // ---- Copying user code

  /** Copies source, replacing Fold's own syntax inside it with React. */
  protected copy(span: Span, parenthesize = false): void {
    const { out } = this;
    if (parenthesize) out.add("(");
    let at = span.start;
    const inside = this.analysed.edits.filter((e) => e.start >= span.start && e.end <= span.end);
    const outermost: (Edit | { start: number; end: number; text: string })[] = inside.filter(
      (e) => !inside.some((o) => o !== e && o.start <= e.start && o.end >= e.end),
    );
    for (const [start, { end, text }] of this.renames) {
      if (start >= span.start && end <= span.end && !outermost.some((e) => e.start <= start && e.end >= end)) outermost.push({ start, end, text });
    }
    for (const edit of outermost.sort((a, b) => a.start - b.start)) {
      out.copy({ start: at, end: edit.start });
      if ("text" in edit) out.replace(edit, edit.text);
      else if (edit.kind === "write") this.write(edit);
      else if (edit.kind === "store") this.storeRead(edit);
      else if (edit.kind === "bind") this.bind(edit);
      else this.each(edit);
      at = edit.end;
    }
    out.copy({ start: at, end: span.end });
    if (parenthesize) out.add(")");
  }

  /** Copies an expression, with brackets when it would otherwise mix with the code around it. */
  private wrapped(part: { node: t.Node | null } & Span): void {
    this.copy(part, part.node === null || !isTight(part.node));
  }

  protected node(node: t.Node): void {
    this.wrapped({ node, ...spanOf(node) });
  }

  protected write(edit: WriteEdit): void {
    const { out } = this;
    const { node, state } = edit;
    const target = node.type === "UpdateExpression" ? node.argument : node.left;
    out.replace(spanOf(target), this.setter(state)).add("(");
    if (node.type === "UpdateExpression") {
      out.add(`(${state}) => ${state} ${node.operator[0]} 1)`);
      return;
    }
    if (node.operator === "=") {
      const { statement } = this.analysed.names.get(state)!;
      if (statement?.kind === "state" && this.holdsFunction(statement, node.right)) out.add("() => ");
      this.copy(spanOf(node.right));
    } else {
      // An updater cannot wait, so an await keeps the value from before it, as in plain JavaScript.
      if (!hasAwait(node.right)) out.add(`(${state}) => `);
      out.add(`${state} ${node.operator.slice(0, -1)} `);
      this.node(node.right);
    }
    out.add(")");
  }

  private bind(edit: BindEdit): void {
    const { out } = this;
    const { state, path, control } = edit;
    const store = edit.store;
    const read = [store ? this.storeName(`${store}.${state}`) : state, ...path].join(".");
    const event = unique("event", new Set([state, store ?? ""]));
    const typeText = store ? null : this.analysed.names.get(state)!.typeText;
    const cast = control === "text" && (store || (typeText && typeText !== "string")) ? ` as typeof ${read}` : "";
    let next = { text: `${event}.target.value${cast}`, number: `${event}.target.valueAsNumber`, checkbox: `${event}.target.checked`, radio: "" }[control];
    if (control === "radio") {
      const value = this.attributeText(edit.value!);
      out.replace(edit.name, "checked").add(`={${read} === ${value}}`);
      next = value;
    } else if (control === "checkbox") out.replace(edit.name, "checked").add(`={${read}}`);
    else if (control === "number") out.replace(edit.name, "value").add(`={Number.isNaN(${read}) ? "" : ${read}}`);
    else out.replace(edit.name, "value").add(`={${read}}`);
    if (store) {
      const target = `${store}.${state}`;
      out.add(` onChange={(${control === "radio" ? "" : event}) => { ${target} = ${path.length ? updated(target, path, next) : next}; }}`);
      return;
    }
    const update = path.length ? `(${state}) => (${updated(state, path, next)})` : next;
    // The event is not available later, so the updater form reads it first.
    if (path.length && control !== "radio") {
      const value = unique("value", new Set([state]));
      out.add(` onChange={(${event}) => { const ${value} = ${next}; ${this.setter(state)}((${state}) => (${updated(state, path, value)})); }}`);
    } else out.add(` onChange={(${control === "radio" ? "" : event}) => ${this.setter(state)}(${update})}`);
  }

  private attributeText(value: NonNullable<t.JSXAttribute["value"]>): string {
    if (value.type === "StringLiteral") return JSON.stringify(value.value);
    const node = value.type === "JSXExpressionContainer" ? value.expression : value;
    return this.source.slice(node.start!, node.end!);
  }

  private each(edit: EachEdit): void {
    const { out } = this;
    const { load, slots } = edit;
    if (!edit.insideJsx) out.add("<>");
    if (!load) {
      out.add("{");
      if (slots.empty) {
        this.node(edit.of);
        out.add(".length === 0 ? ");
        this.slot(slots.empty);
        out.add(" : ");
      }
      this.node(edit.of);
      out.add(".map(");
      this.copy(spanOf(edit.item));
      out.add(")}");
    } else {
      for (const status of ["idle", "loading"] as const) {
        if (!slots[status]) continue;
        out.add(`{${load}.status === "${status}" && `);
        this.slot(slots[status]);
        out.add("}\n");
      }
      if (slots.error) {
        out.add(`{${load}.status === "error" && `);
        this.errorSlot(slots.error, edit);
        out.add("}\n");
      }
      out.add(`{${load}.status === "ready" && `);
      if (slots.empty) {
        out.add(`(${load}.data.length === 0 ? `);
        this.slot(slots.empty);
        out.add(" : ");
      }
      out.add(`${load}.data.map(`);
      this.copy(spanOf(edit.item));
      out.add(slots.empty ? "))}" : ")}");
    }
    if (!edit.insideJsx) out.add("</>");
  }

  private slot(node: t.Expression): void {
    if (node.type === "StringLiteral") this.out.replace(spanOf(node), JSON.stringify(node.value));
    else this.node(node);
  }

  private errorSlot(node: t.Expression, edit: EachEdit): void {
    const value = `${edit.load}.error`;
    if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression" && node.type !== "Identifier") return this.slot(node);
    const inline = node.type === "ArrowFunctionExpression" && node.body.type !== "BlockStatement"
      && (node.params.length === 0 || (node.params.length === 1 && node.params[0]!.type === "Identifier"));
    if (!inline) {
      this.out.add("(");
      this.copy(spanOf(node));
      this.out.add(`)(${value})`);
      return;
    }
    for (const { node: read, shorthand } of edit.errorReads) {
      this.renames.set(read.start!, { end: read.end!, text: shorthand ? `${read.name}: ${value}` : value });
    }
    this.slot(node.body as t.Expression);
  }

  // ---- Helpers

  protected setter(state: string): string {
    let name = this.setters.get(state);
    if (!name) this.setters.set(state, (name = unique(`set${capitalize(state)}`, this.taken)));
    return name;
  }

  private holdsFunction(s: StateStatement, value: t.Node): boolean {
    const type = this.analysed.names.get(s.name.text)!.typeText;
    return value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression" || (type !== null && /^\(?[^{[]*=>/.test(type));
  }

  private editAt(span: Span, kind: Edit["kind"]): boolean {
    return this.analysed.edits.some((e) => e.kind === kind && e.start === span.start && e.end === span.end);
  }
}

/**
 * Prints a store as plain variables, with one setter for each state. The setter also works out
 * the consts that depend on that state, and then tells the components that use the store.
 */
class StorePrinter extends ComponentPrinter {
  override print(): void {
    const { out } = this;
    const { store, dependencies } = this.analysed as AnalysedStore;
    const used = new Set([...this.taken]);
    const [listeners, value, read, publish, subscribe, listener] = ["listeners", "value", "read", "publish", "subscribe", "listener"]
      .map((n) => unique(n, used)) as [string, string, string, string, string, string];
    const consts = store.statements.filter((s): s is ConstStatement => s.kind === "const");
    const compute = new Map(consts.map((s) => [s, unique(`work${capitalize(s.names[0]!.text)}`, used)]));

    out.add(`${store.exported ? "export " : ""}const `).copy(store.name).add(" = (() => {\n");
    for (const s of store.statements) {
      this.comments(s.comments);
      if (s.kind === "state") {
        out.add("let ").copy(s.name);
        if (s.type) out.add(": ").copy(s.type);
        out.add(" = ");
        this.copy(s.initial);
        out.add(";\n\n");
      } else if (s.kind === "const" && s.code.node?.type === "VariableDeclaration") {
        const { init, id } = s.code.node.declarations[0]!;
        out.add(`const ${compute.get(s)} = () => `);
        this.copy(spanOf(init!), init!.type === "ObjectExpression");
        out.add(";\nlet ").copy(spanOf(id)).add(` = ${compute.get(s)}();\n\n`);
      } else if (s.kind === "function") {
        this.copy(s.code);
        out.add("\n\n");
      }
    }
    for (const s of store.statements) {
      if (s.kind !== "state") continue;
      const name = s.name.text;
      const changed = new Set([name]);
      const next = unique("next", new Set([name]));
      out.add(`function ${this.setter(name)}(${next}: typeof ${name}) {\nif (Object.is(${name}, ${next})) return;\n${name} = ${next};\n`);
      for (const c of consts) {
        if (!dependencies.get(c)!.some((d) => changed.has(d))) continue;
        changed.add(c.names[0]!.text);
        out.add(`${c.names[0]!.text} = ${compute.get(c)}();\n`);
      }
      out.add(`${publish}();\n}\n\n`);
    }
    const names = store.statements.flatMap((s) => (s.kind === "const" ? s.names.map((n) => n.text) : s.kind === "state" || s.kind === "function" ? [s.name.text] : []));
    out.add(`const ${listeners} = new Set<() => void>();\nconst ${read} = () => ({ ${names.join(", ")} });\nlet ${value} = ${read}();\n\n`);
    out.add(`function ${publish}() {\n${value} = ${read}();\nfor (const ${listener} of [...${listeners}]) ${listener}();\n}\n\n`);
    out.add(`function ${subscribe}(${listener}: () => void) {\n${listeners}.add(${listener});\nreturn () => {\n${listeners}.delete(${listener});\n};\n}\n\n`);
    out.add(`function useValue<T>(select: (now: typeof ${value}) => T): T {\nreturn ${this.hook("useSyncExternalStore")}(${subscribe}, () => select(${value}), () => select(${value}));\n}\n\nreturn {\n`);
    for (const s of store.statements) {
      if (s.kind === "function") out.add(`${s.name.text},\n`);
      else if (s.kind === "const") out.add(`get ${s.names[0]!.text}() {\nreturn ${s.names[0]!.text};\n},\n`);
      else if (s.kind === "state") {
        const name = s.name.text;
        const next = unique("next", new Set([name]));
        out.add(`get ${name}() {\nreturn ${name};\n},\nset ${name}(${next}) {\n${this.setter(name)}(${next});\n},\n`);
      }
    }
    out.add("useValue,\n};\n})();");
  }

  /** Inside a store a state is a plain variable, so the new value can be worked out from it directly. */
  protected override write(edit: WriteEdit): void {
    const { out } = this;
    const { node, state } = edit;
    out.replace(spanOf(node.type === "UpdateExpression" ? node.argument : node.left), this.setter(state)).add("(");
    if (node.type === "UpdateExpression") out.add(`${state} ${node.operator[0]} 1`);
    else if (node.operator === "=") this.copy(spanOf(node.right));
    else {
      out.add(`${state} ${node.operator.slice(0, -1)} `);
      this.node(node.right);
    }
    out.add(")");
  }
}

function gridRule(className: string, l: Layout): string {
  const rows = l.rows.map((row) => `    "${row.map((cell) => cell.text).join(" ")}"`).join("\n");
  const lines = [
    ...(l.below === null ? ["  display: grid;"] : []),
    ...(l.gap ? [`  gap: ${l.gap};`] : []),
    `  grid-template-columns: ${l.columns ?? `repeat(${l.rows[0]!.length}, minmax(0, 1fr))`};`,
    ...(l.rowSizes ? [`  grid-template-rows: ${l.rowSizes};`] : l.below !== null ? ["  grid-template-rows: none;"] : []),
    `  grid-template-areas:\n${rows};`,
  ];
  const rule = `.${className} {\n${lines.join("\n")}\n}`;
  return l.below === null ? rule : `@media (width < ${l.below}px) {\n${rule}\n}`;
}

/** `{ ...form, address: { ...form.address, city: value } }` */
function updated(base: string, [key, ...rest]: string[], value: string): string {
  return `{ ...${base}, ${key}: ${rest.length ? updated(`${base}.${key}`, rest, value) : value} }`;
}

function isTight(node: t.Node): boolean {
  return /^(?:Identifier|StringLiteral|NumericLiteral|BooleanLiteral|NullLiteral|TemplateLiteral|MemberExpression|CallExpression|ArrayExpression|ParenthesizedExpression|JSXElement|JSXFragment)$/.test(node.type);
}

/** Whether evaluating the expression calls something, outside of nested functions. */
function runsCode(node: t.Node): boolean {
  if (t.isFunction(node)) return false;
  if (node.type === "CallExpression" || node.type === "NewExpression" || node.type === "TaggedTemplateExpression") return true;
  return t.VISITOR_KEYS[node.type]!.some((key) => {
    const child = (node as unknown as Record<string, t.Node | t.Node[] | null>)[key];
    return Array.isArray(child) ? child.some((c) => c && runsCode(c)) : Boolean(child && runsCode(child));
  });
}

function hasAwait(node: t.Node): boolean {
  let found = false;
  t.traverseFast(node, (n) => {
    if (n.type === "AwaitExpression") found = true;
  });
  return found;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A short, stable id, so that two components with the same name never share styles. */
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
