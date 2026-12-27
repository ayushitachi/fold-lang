import type { Span, Statement } from "./ast.ts";
import type { AnalysedComponent, AnalysedStore, Analysis } from "./analyse.ts";
import { Output } from "./output.ts";
import { spanOf } from "./parser.ts";
import { areaTag } from "./react.ts";

const PRELUDE = `import type { ReactNode as __Node } from "react";
type __Loaded<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: Error }
  | { readonly status: "ready"; readonly data: T };
declare function __state<T>(value: T): T;
declare function __loaded<T>(): __Loaded<T>;
type __Use<V> = { useValue<T>(select: (now: V) => T): T };
declare function __store<S, R>(state: S, rest: R): S & Readonly<R> & __Use<Readonly<S & R>>;
declare function __use(store: __Use<any>): void;
`;
const EACH = `declare function Each<T>(props: {
  of: readonly T[] | __Loaded<readonly T[]>;
  idle?: __Node;
  loading?: __Node;
  error?: __Node | ((error: Error) => __Node);
  empty?: __Node;
  children: (item: T, index: number) => __Node;
}): __Node;
`;

/**
 * Prints the file as TypeScript for the type checker only. The user's code is copied without changes,
 * so that every error, hover and rename lands on the right place in the .fold file.
 */
export function toTypes(source: string, analysis: Analysis): Output {
  const out = new Output(source);
  let at = 0;
  const blocks = [...analysis.components, ...analysis.stores].sort((a, b) => a.component.start - b.component.start);
  for (const analysed of blocks) {
    out.copy({ start: at, end: analysed.component.start });
    if ("store" in analysed) store(out, analysed as AnalysedStore);
    else component(out, analysed);
    at = analysed.component.end;
  }
  out.copy({ start: at, end: source.length }).add(`\n${PRELUDE}`);
  if (/<Each\b/.test(source) && !/import[^;"']*\bEach\b/.test(source)) out.add(EACH);
  return out.add("export {};\n");
}

function component(out: Output, { component: c, edits }: AnalysedComponent): void {
  if (c.exported !== "no") out.add(c.exported === "default" ? "export default " : "export ");
  out.add("function ").copy(c.name);
  if (c.typeParameters) out.copy(c.typeParameters);
  out.add("(");
  if (c.props.length) {
    out.add("{ ");
    for (const p of c.props) {
      if (p.rest) out.add("...");
      out.copy(p.name);
      if (p.initial) out.add(" = ").copy(p.initial);
      if (p !== c.props.at(-1)) out.add(", ");
    }
    out.add(" }: {");
    for (const p of c.props) {
      if (!p.rest) out.copy(p.name).add(p.initial || p.optional ? "?: " : ": ").copy(p.type).add("; ");
    }
    out.add("}");
    const rest = c.props.find((p) => p.rest);
    if (rest) out.add(" & ").copy(rest.type);
  }
  out.add("): __Node {\n");
  statements(out, c.statements);
  out.add("return (<>\n");
  const swaps: (Span & { text: string })[] = [];
  for (const e of edits) {
    if (e.kind === "bind") swaps.push({ ...e.name, text: { text: "value", number: "value", checkbox: "checked", radio: "data-bind" }[e.control] });
  }
  for (const m of c.markup) {
    if (!c.layouts.length || !m.tag || m.node?.type !== "JSXElement") continue;
    swaps.push({ ...m.tag, text: areaTag(m.tag.text) });
    const close = m.node.closingElement;
    if (close) swaps.push({ ...spanOf(close.name), text: areaTag(m.tag.text) });
  }
  swaps.sort((a, b) => a.start - b.start);
  for (const m of c.markup) {
    if (!m.node) continue;
    let at = m.start;
    for (const swap of swaps) {
      if (swap.start < m.start || swap.end > m.end) continue;
      out.copy({ start: at, end: swap.start }).replace(swap, swap.text);
      at = swap.end;
    }
    out.copy({ start: at, end: m.end }).add("\n");
  }
  out.add("</>);\n}\n");
}

function store(out: Output, { store: s }: AnalysedStore): void {
  out.add(`${s.exported ? "export " : ""}const `).copy(s.name).add(" = (() => {\n");
  statements(out, s.statements);
  const list = (kinds: string[]) => {
    out.add("{ ");
    for (const x of s.statements) {
      if (!kinds.includes(x.kind)) continue;
      for (const name of x.kind === "const" ? x.names : "name" in x ? [x.name] : []) out.copy(name).add(", ");
    }
    out.add("}");
  };
  out.add("return __store(");
  list(["state"]);
  out.add(", ");
  list(["const", "function"]);
  out.add(");\n})();\n");
}

function statements(out: Output, list: Statement[]): void {
  for (const s of list) {
    switch (s.kind) {
      case "state":
        if (!s.initial.node) break;
        out.add("let ").copy(s.name);
        if (s.type) out.add(": ").copy(s.type);
        out.add(" = __state");
        if (s.type) out.add("<").copy(s.type).add(">");
        out.add("(").copy(s.initial).add(");\n");
        break;
      case "const":
      case "function":
        if (s.code.node) out.copy(s.code).add(";\n");
        break;
      case "effect":
        if (s.body.node) out.add("void ((): void | (() => void) => ").copy(s.body).add(");\n");
        break;
      case "use":
        for (const name of s.names) out.add("__use(").copy(name).add(");\n");
        break;
      case "load":
        if (!s.value.node) break;
        out.add("const ").copy(s.name).add(" = __loaded<").copy(s.type).add(">();\n");
        out.add("void (async (signal: AbortSignal): Promise<").copy(s.type).add("> => {\nvoid signal;\n");
        if (s.when) out.add("if (!(").copy(s.when).add(')) throw "idle";\n');
        if (s.debounce) out.add("setTimeout(() => {}, ").copy(s.debounce).add(");\n");
        out.add("return ").copy(s.value).add(";\n});\n");
        break;
    }
  }
}
