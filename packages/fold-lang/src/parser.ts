import { parse as parseModule, parseExpression, type ParserOptions } from "@babel/parser";
import type * as t from "@babel/types";
import type {
  Component, Embedded, FoldFile, Layout, LoadStatement, Markup, Name, Prop, Span, Statement, Store,
} from "./ast.ts";
import { Diagnostics, positionAt } from "./diagnostics.ts";
import { ScanError, Scanner } from "./scanner.ts";

const COMPONENT = /^(export[ \t]+(?:default[ \t]+)?)?component(?=[ \t]+[A-Za-z_$]|[ \t]*(?:[({]|$))/m;
const STORE = /^(export[ \t]+)?store(?=[ \t]+[A-Za-z_$][\w$]*[ \t]*(?:\{|$))/m;
const STATEMENT_START = /^(?:(?:state|const|load|effect|layout|function)\b|use[ \t]+[A-Za-z_$]|async[ \t]+function\b|<(?:[A-Za-z]|>))/;
const CONTINUES = /^(?:[.?:+\-*/%&|^=,([<>`]|(?:with|as|satisfies|instanceof|in)\b)/;
const WORDS = "state, const, load, effect, function, use, layout or an HTML tag";
const STORE_WORDS = "state, const or function";
const HINTS: Record<string, string> = {
  let: 'Use "state" for a value that changes, or "const" for one that does not.',
  var: 'Use "state" for a value that changes, or "const" for one that does not.',
  if: "Put the condition inside the HTML, such as {ready && <p>Done</p>}.",
  for: "Use <Each of={items}> in the HTML to repeat something.",
  return: "Fold has no return here. Write the HTML directly in the component.",
  import: "Move imports above the component.",
  type: "Move types above the component.",
  interface: "Move types above the component.",
  derived: 'Use "const". It recalculates when the values it reads change.',
  useEffect: 'Use "effect { ... }".',
};
const LAYOUT_OPTIONS = ["columns", "rows", "gap", "below"];

export function parse(source: string, diagnostics = new Diagnostics()): FoldFile {
  return new Parser(source, diagnostics).file();
}

class Parser {
  private p = 0;
  private readonly source: string;
  private readonly diagnostics: Diagnostics;
  private readonly scan: Scanner;

  constructor(source: string, diagnostics: Diagnostics) {
    this.source = source;
    this.diagnostics = diagnostics;
    this.scan = new Scanner(source);
  }

  file(): FoldFile {
    const components: Component[] = [];
    const stores: Store[] = [];
    while (this.p < this.source.length) {
      const lineStart = this.p === 0 || this.source[this.p - 1] === "\n";
      const match = lineStart ? COMPONENT.exec(this.source.slice(this.p)) : null;
      if (match?.index === 0) {
        components.push(this.component(match));
        continue;
      }
      const store = lineStart ? STORE.exec(this.source.slice(this.p)) : null;
      if (store?.index === 0) {
        stores.push(this.store(store));
        continue;
      }
      try {
        this.p = this.scan.skip(this.p);
      } catch {
        this.p++; // Module code outside components is checked by TypeScript, not here.
      }
    }
    return { components, stores };
  }

  // ---- Components

  private component(match: RegExpExecArray): Component {
    const start = this.p;
    const keyword = start + (match[1]?.length ?? 0);
    this.p += match[0].length;
    const component: Component = {
      start, end: start, name: { text: "", start: keyword, end: this.p },
      exported: !match[1] ? "no" : match[1].includes("default") ? "default" : "named",
      typeParameters: null, props: [], statements: [], layouts: [], markup: [],
    };
    const errorsBefore = this.diagnostics.list.length;
    try {
      component.name = this.name("a component name, such as UserCard");
      if (!/^[A-Z]/.test(component.name.text)) {
        this.fail(`Component names start with a capital letter. Rename it to ${capitalize(component.name.text)}.`, component.name);
      }
      if (this.source[this.p] === "<") component.typeParameters = this.typeParameters();
      this.spaces();
      if (this.source[this.p] === "(") component.props = this.props();
      this.spaces();
      if (this.source[this.p] !== "{") throw new ScanError('Expected "{" to start the component.', this.p);
      this.p++;
    } catch (error) {
      this.report(error);
      const body = this.source.indexOf("{\n", this.p);
      const next = this.nextComponent(this.p);
      if (body === -1 || body > next) {
        this.p = next;
        component.end = this.p;
        return component;
      }
      this.p = body + 1;
    }
    this.body(component);
    component.end = this.p;
    const clean = this.diagnostics.list.length === errorsBefore;
    if (clean && component.markup.length === 0) {
      this.fail(`${component.name.text} has no HTML yet. Add a tag, such as <p>Hello</p>.`, component.name);
    }
    return component;
  }

  private store(match: RegExpExecArray): Store {
    const start = this.p;
    this.p += match[0].length;
    const name = this.name("a name for the store");
    if (/^[A-Z]/.test(name.text)) {
      this.fail(`Store names start with a small letter. Rename it to ${name.text.charAt(0).toLowerCase()}${name.text.slice(1)}.`, name);
    }
    this.spaces();
    this.p++; // The "{" that STORE looked for, or the end of a half-written line.
    const store: Store = { start, end: start, name, exported: Boolean(match[1]), statements: [] };
    this.body(store);
    store.end = this.p;
    return store;
  }

  private body(component: Component | Store): void {
    for (;;) {
      const before = this.p;
      let comments: Span | null = null;
      try {
        const first = this.firstComment(before);
        this.p = this.scan.trivia(before);
        if (first !== null) comments = { start: first, end: this.commentsEnd(first, this.p) };
        const c = this.source[this.p];
        if (c === "}") {
          this.p++;
          return;
        }
        if (c === undefined || this.atComponent(this.p)) {
          this.fail(`${component.name.text} is never closed. Add "}" at its end.`, component.name);
          return;
        }
        this.statement(component, comments);
      } catch (error) {
        this.report(error);
        this.recover(before);
      }
    }
  }

  private statement(component: Component | Store, comments: Span | null): void {
    const start = this.p;
    if (!("markup" in component)) return this.storeStatement(component, comments);
    if (this.source[start] === "<" || this.source[start] === "{") {
      component.markup.push(this.markup());
      return;
    }
    const word = this.name(WORDS);
    switch (word.text) {
      case "state": component.statements.push(this.state(start, comments)); return;
      case "const": component.statements.push(this.constant(start, comments)); return;
      case "load": component.statements.push(this.load(start, comments)); return;
      case "effect": component.statements.push(this.effect(start, comments)); return;
      case "use": component.statements.push(this.use(start, comments)); return;
      case "layout": component.layouts.push(this.layout(start)); return;
      case "async":
      case "function": component.statements.push(this.func(start, word, comments)); return;
    }
    const hint = Object.hasOwn(HINTS, word.text) ? HINTS[word.text]! : `Start this line with ${WORDS}.`;
    throw new ScanError(`Fold does not know "${word.text}" here. ${hint}`, word.start, word.end);
  }

  private storeStatement(store: Store, comments: Span | null): void {
    const start = this.p;
    const word = this.name(STORE_WORDS);
    if (word.text === "state") store.statements.push(this.state(start, comments));
    else if (word.text === "const") store.statements.push(this.constant(start, comments));
    else if (word.text === "function" || word.text === "async") store.statements.push(this.func(start, word, comments));
    else throw new ScanError(`A store holds only ${STORE_WORDS}. Put "${word.text}" in a component that uses the store.`, word.start, word.end);
  }

  // ---- Statements

  private use(start: number, comments: Span | null): Statement {
    const names = [this.name("the name of a store")];
    while (this.source[this.p] === ",") {
      this.p++;
      names.push(this.name("the name of a store"));
    }
    return { kind: "use", start, end: this.p, comments, names };
  }

  private state(start: number, comments: Span | null): Statement {
    const name = this.name("a name for the state");
    const type = this.optionalType();
    this.equals(`Give ${name.text} a first value, such as state ${name.text} = "".`, name);
    const value = this.value(name);
    return { kind: "state", start, end: this.p, comments, name, type, initial: this.expression(value) };
  }

  private constant(start: number, comments: Span | null): Statement {
    const code = this.program({ start, end: this.value({ start, end: start + 5 }).end });
    const names: Name[] = [];
    if (code.node?.type === "VariableDeclaration") {
      for (const d of code.node.declarations) collectNames(d.id, names);
    }
    return { kind: "const", start, end: this.p, comments, names, code };
  }

  private load(start: number, comments: Span | null): LoadStatement {
    const name = this.name("a name for the data");
    const type = this.optionalType();
    if (!type) {
      throw new ScanError(`Say what ${name.text} contains, such as load ${name.text}: Item[] = ...`, name.start, name.end);
    }
    this.equals(`Say how to get ${name.text}, such as = fetchItems({ signal }).`, name);
    const whole = this.value(name);
    let options: Span | null = null;
    let end = whole.end;
    for (let q = whole.start; q < whole.end; q = this.scan.skip(q)) {
      if (/^with\s*\{/.test(this.source.slice(q, q + 200)) && /\s/.test(this.source[q - 1]!)) {
        options = { start: this.source.indexOf("{", q), end: whole.end };
        end = this.trimEnd(whole.start, q);
        break;
      }
    }
    const load: LoadStatement = {
      kind: "load", start, end: this.p, comments, name, type,
      value: this.expression({ start: whole.start, end }), when: null, debounce: null,
    };
    if (options) this.loadOptions(load, options);
    return load;
  }

  private loadOptions(load: LoadStatement, span: Span): void {
    const object = this.expression(span);
    if (object.node?.type !== "ObjectExpression") return;
    for (const property of object.node.properties) {
      const key = property.type === "ObjectProperty" && !property.computed && property.key.type === "Identifier" ? property.key.name : "";
      if (property.type !== "ObjectProperty" || (key !== "when" && key !== "debounce")) {
        this.fail('load takes two options: "when" and "debounce".', spanOf(property));
        continue;
      }
      load[key] = { node: property.value, ...spanOf(property.value) };
    }
  }

  private effect(start: number, comments: Span | null): Statement {
    this.spaces();
    if (this.source[this.p] !== "{") throw new ScanError("Write the effect as effect { ... }.", start, start + 6);
    const open = this.p;
    this.p = this.scan.bracket(open);
    return { kind: "effect", start, end: this.p, comments, body: this.program({ start: open, end: this.p }) };
  }

  private func(start: number, word: Name, comments: Span | null): Statement {
    if (word.text === "async" && this.name("function").text !== "function") {
      throw new ScanError('Expected "function" after "async".', word.start, word.end);
    }
    const name = this.name("a name for the function");
    if (this.source[this.p] === "<") this.typeParameters();
    this.spaces();
    if (this.source[this.p] !== "(") throw new ScanError(`Expected "(" after function ${name.text}.`, name.start, name.end);
    this.p = this.scan.bracket(this.p);
    this.spaces();
    if (this.source[this.p] === ":") {
      this.p = this.scan.trivia(this.p + 1);
      if (this.source[this.p] === "{") this.p = this.scan.bracket(this.p); // An object return type.
      while (this.p < this.source.length && this.source[this.p] !== "{" && !this.newStatementAt(this.p)) this.p = this.scan.skip(this.p);
    }
    this.spaces();
    if (this.source[this.p] !== "{") {
      throw new ScanError(`Expected "{" after function ${name.text}(...).`, name.start, name.end);
    }
    this.p = this.scan.bracket(this.p);
    return { kind: "function", start, end: this.p, comments, name, code: this.program({ start, end: this.p }) };
  }

  private layout(start: number): Layout {
    const word = { start, end: start + 6 };
    const layout: Layout = { ...word, rows: [], columns: null, rowSizes: null, gap: null, below: null };
    this.spaces();
    if (this.source[this.p] === "(") this.layoutOptions(layout);
    this.spaces();
    if (this.source[this.p] !== "{") throw new ScanError("Write the layout as layout { ... } with one row of names per line.", word.start, word.end);
    const open = this.p;
    const close = this.source.indexOf("}", open);
    if (close === -1) throw new ScanError('This layout is never closed. Add "}".', word.start, word.end);
    let line = open + 1;
    for (const raw of this.source.slice(open + 1, close).split("\n")) {
      const text = raw.replace(/\/\/.*$/, "");
      const cells: Name[] = [];
      for (const cell of text.matchAll(/\S+/g)) {
        const at = { start: line + cell.index, end: line + cell.index + cell[0].length };
        if (!/^(?:\.|[a-z][\w-]*)$/.test(cell[0])) {
          throw new ScanError(
            cell[0].startsWith("<")
              ? 'A layout holds only names. Close it with "}" and write the HTML below it.'
              : `"${cell[0]}" is not an area name. Use a lowercase word, or "." for an empty cell.`,
            at.start, at.end);
        }
        cells.push({ text: cell[0], ...at });
      }
      if (cells.length) layout.rows.push(cells);
      line += raw.length + 1;
    }
    this.p = close + 1;
    if (!layout.rows.length) throw new ScanError("This layout is empty. Add one row of area names per line.", word.start, word.end);
    return layout;
  }

  private layoutOptions(layout: Layout): void {
    const open = this.p;
    this.p = this.scan.bracket(open);
    let q = open + 1;
    while ((q = this.scan.trivia(q)) < this.p - 1) {
      const match = /^([A-Za-z]+)\s*:\s*("[^"\n]*"|'[^'\n]*'|\d+(?:\.\d+)?)\s*(,|\))/.exec(this.source.slice(q, this.p));
      if (!match) throw new ScanError('Write layout options as name: value, such as columns: "240px 1fr".', q, this.p - 1);
      const [, key, raw] = match as unknown as [string, string, string];
      const at = { start: q, end: q + key.length };
      const value = /^["']/.test(raw) ? raw.slice(1, -1) : Number(raw);
      if (typeof value === "string" && /[;{}<>`\\]|\$\{/.test(value)) this.fail(`"${value}" is not a CSS size.`, at);
      const size = typeof value === "number" ? `${value}px` : value;
      if (key === "columns") layout.columns = size;
      else if (key === "rows") layout.rowSizes = size;
      else if (key === "gap") layout.gap = size;
      else if (key === "below" && typeof value === "number") layout.below = value;
      else if (key === "below") this.fail("below is a screen width in pixels, such as below: 640.", at);
      else this.fail(`A layout has no option "${key}". Use ${LAYOUT_OPTIONS.join(", ")}.`, at);
      q += match[0].length;
    }
  }

  private markup(): Markup {
    const start = this.p;
    if (this.source[start] === "{") {
      this.p = this.scan.bracket(start);
      const inner = this.trim(start + 1, this.p - 1);
      return { ...this.expression(inner), start, end: this.p, tag: null };
    }
    if (this.source.startsWith("</", start)) {
      const close = /^<\/[\w.:-]*>?/.exec(this.source.slice(start))![0];
      this.p = start + close.length;
      throw new ScanError(`This ${close} has no opening tag.`, start, this.p);
    }
    const tag = /^<([\w.:-]*)/.exec(this.source.slice(start))![1]!;
    this.p = this.scan.jsx(start);
    return { ...this.expression({ start, end: this.p }), tag: { text: tag, start: start + 1, end: start + 1 + tag.length } };
  }

  // ---- Props

  private props(): Prop[] {
    const open = this.p;
    this.p = this.scan.bracket(open);
    const node = this.babel({ start: open, end: this.p }, (text, options) => parseExpression(`${text}=>{}`, options));
    if (node?.type !== "ArrowFunctionExpression") return [];
    const props: Prop[] = [];
    for (const param of node.params) {
      const initial = param.type === "AssignmentPattern" ? param.right : null;
      const target = param.type === "AssignmentPattern" ? param.left : param.type === "RestElement" ? param.argument : param;
      const annotation = param.type === "RestElement" ? param.typeAnnotation : "typeAnnotation" in target ? target.typeAnnotation : null;
      if (target.type !== "Identifier") {
        this.fail("List each prop by name, such as (title: string, count: number).", spanOf(param));
        continue;
      }
      const nameSpan = { start: target.start!, end: target.start! + target.name.length };
      if (annotation?.type !== "TSTypeAnnotation") {
        this.fail(`Add a type to ${target.name}, such as ${target.name}: string.`, nameSpan);
        continue;
      }
      props.push({
        ...spanOf(param), name: { text: target.name, ...nameSpan }, type: spanOf(annotation.typeAnnotation),
        initial: initial ? spanOf(initial) : null, optional: Boolean(target.optional), rest: param.type === "RestElement",
      });
    }
    return props;
  }

  private typeParameters(): Span {
    const start = this.p;
    let depth = 0;
    do {
      const c = this.source[this.p];
      if (c === undefined || c === "\n") throw new ScanError('This "<" is never closed. Add ">".', start);
      if (c === "<") depth++;
      else if (c === ">" && this.source[this.p - 1] !== "=") depth--;
      this.p++;
    } while (depth > 0);
    return { start, end: this.p };
  }

  // ---- Values

  /** Moves past `: Type`, stopping at the "=" that follows it. */
  private optionalType(): Span | null {
    this.spaces();
    if (this.source[this.p] !== ":") return null;
    const start = this.p + 1;
    this.p = start;
    while (this.p < this.source.length) {
      const c = this.source[this.p]!;
      if (c === "=" && this.source[this.p + 1] !== ">") break;
      if (c === "=") this.p += 2;
      else if (c === "\n" && this.newStatementAt(this.p)) break;
      else if (c === "}") break;
      else this.p = c === "<" ? this.p + 1 : this.scan.skip(this.p);
    }
    const span = this.trim(start, this.p);
    if (span.start === span.end) throw new ScanError("Expected a type here, such as string.", start);
    return span;
  }

  private equals(message: string, name: Name): void {
    this.spaces();
    if (this.source[this.p] !== "=") throw new ScanError(message, name.start, name.end);
    this.p++;
  }

  /** Reads an expression that may span lines. A line break ends it when the next line starts something new. */
  private value(owner: Span): Span {
    let start = -1;
    let last = this.p; // The end of the value so far, without spaces and comments.
    while (this.p < this.source.length) {
      const c = this.source[this.p]!;
      if (c === ";" || c === "}" || (c === "\n" && this.valueEndsAt(this.p, last - 1))) break;
      const comment = this.scan.comment(this.p);
      const from = this.p;
      this.p = comment === from ? this.scan.skip(from) : comment;
      if (comment !== from || /\s/.test(c)) continue;
      if (start === -1) start = from;
      last = this.p;
    }
    const span = { start: start === -1 ? last : start, end: last };
    if (span.start === span.end) throw new ScanError('A value is missing after "=".', owner.start, owner.end);
    return span;
  }

  private valueEndsAt(newline: number, last: number): boolean {
    const operator = /[=?:&|+\-*%^~!([{.,]/.test(this.source[last]!) || (this.source[last] === ">" && this.source[last - 1] === "=");
    if (operator) return false;
    const next = this.source.slice(this.scan.trivia(newline), this.scan.trivia(newline) + 60);
    return STATEMENT_START.test(next) || !CONTINUES.test(next);
  }

  private newStatementAt(newline: number): boolean {
    if (this.source[newline] !== "\n") return false;
    const next = this.scan.trivia(newline);
    return STATEMENT_START.test(this.source.slice(next, next + 60));
  }

  // ---- Embedded TypeScript

  private expression(span: Span): Embedded {
    const node = this.babel(span, (text, options) => parseExpression(text, options));
    return { ...span, node };
  }

  private program(span: Span): Embedded {
    const node = this.babel(span, (text, options) => {
      const { body, directives } = parseModule(text, { ...options, allowReturnOutsideFunction: true }).program;
      return directives.length ? null : (body[0] ?? null);
    });
    return { ...span, node };
  }

  private babel<T extends t.Node>(span: Span, run: (text: string, options: ParserOptions) => T | null): T | null {
    const at = positionAt(this.source, span.start);
    try {
      return run(this.source.slice(span.start, span.end), {
        sourceType: "module", plugins: ["typescript", "jsx"], allowAwaitOutsideFunction: true,
        startIndex: span.start, startLine: at.line + 1, startColumn: at.column,
      });
    } catch (error) {
      const { pos, message } = error as { pos?: number; message: string };
      const start = Math.min(Math.max(pos ?? span.start, span.start), Math.max(span.start, span.end - 1));
      const text = message.includes("exactly one expression") ? `Unexpected "${this.source[start]}"` : message.replace(/ \(\d+:\d+\)$/, "").replace(/\.$/, "");
      this.fail(`${text}.`, { start, end: start + 1 }, "FOLD002");
      return null;
    }
  }

  // ---- Helpers

  private name(what: string): Name {
    this.spaces();
    const match = /^[A-Za-z_$][\w$]*/.exec(this.source.slice(this.p, this.p + 200));
    if (!match) throw new ScanError(`Expected ${what} here.`, this.p);
    const start = this.p;
    this.p += match[0].length;
    return { text: match[0], start, end: this.p };
  }

  private spaces(): void {
    for (;;) {
      while (/\s/.test(this.source[this.p] ?? "")) this.p++;
      const after = this.scan.comment(this.p);
      if (after === this.p) return;
      this.p = after;
    }
  }

  private trim(start: number, end: number): Span {
    while (start < end && /\s/.test(this.source[start]!)) start++;
    return { start, end: this.trimEnd(start, end) };
  }

  private trimEnd(start: number, end: number): number {
    return Math.max(start, Math.min(end, this.scan.previousSignificant(end) + 1));
  }

  private firstComment(p: number): number | null {
    while (/[\s;]/.test(this.source[p] ?? "")) p++;
    return this.source.startsWith("//", p) || this.source.startsWith("/*", p) ? p : null;
  }

  private commentsEnd(start: number, next: number): number {
    return start + this.source.slice(start, next).trimEnd().length;
  }

  private atComponent(p: number): boolean {
    if (p > 0 && this.source[p - 1] !== "\n") return false;
    const text = this.source.slice(p, p + 200);
    return COMPONENT.exec(text)?.index === 0 || STORE.exec(text)?.index === 0;
  }

  private nextComponent(p: number): number {
    for (let line = this.source.indexOf("\n", p) + 1; line > 0; line = this.source.indexOf("\n", line) + 1) {
      if (this.atComponent(line)) return line;
    }
    return this.source.length;
  }

  /** After an error, continues at the next line that clearly starts a statement at the component's indent. */
  private recover(from: number): void {
    const { source } = this;
    const errorLine = source.lastIndexOf("\n", Math.max(from, this.scan.trivia(from))) + 1;
    const indent = /^[ \t]*/.exec(source.slice(errorLine))![0].length;
    let line = source.indexOf("\n", Math.max(errorLine, from)) + 1;
    while (line > 0) {
      const text = /^[ \t]*/.exec(source.slice(line))![0].length;
      const rest = source.slice(line + text, line + text + 60);
      if (this.atComponent(line) || (text === 0 && rest[0] === "}") || (text <= indent && STATEMENT_START.test(rest))) {
        this.p = line;
        return;
      }
      line = source.indexOf("\n", line) + 1;
    }
    this.p = source.length;
  }

  private report(error: unknown): void {
    if (!(error instanceof ScanError)) throw error;
    this.fail(error.message, error.at);
  }

  private fail(message: string, at: Span, code = "FOLD001"): void {
    this.diagnostics.error(code, message, at);
  }
}

export function spanOf(node: t.Node): Span {
  return { start: node.start!, end: node.end! };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function collectNames(pattern: t.Node, into: Name[]): void {
  switch (pattern.type) {
    case "Identifier": into.push({ text: pattern.name, start: pattern.start!, end: pattern.start! + pattern.name.length }); break;
    case "ObjectPattern": for (const p of pattern.properties) collectNames(p.type === "RestElement" ? p.argument : p.value, into); break;
    case "ArrayPattern": for (const e of pattern.elements) if (e) collectNames(e, into); break;
    case "AssignmentPattern": collectNames(pattern.left, into); break;
    case "RestElement": collectNames(pattern.argument, into); break;
  }
}
