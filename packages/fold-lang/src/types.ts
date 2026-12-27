import type { Span } from "./ast.ts";
import type { AnalysedComponent, Analysis } from "./analyse.ts";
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
  for (const analysed of analysis.components) {
    out.copy({ start: at, end: analysed.component.start });
    component(out, analysed);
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
  for (const s of c.statements) {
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
