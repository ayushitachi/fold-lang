import type * as t from "@babel/types";

/** Half-open range of UTF-16 offsets into the .fold source. */
export interface Span {
  start: number;
  end: number;
}

export interface Name extends Span {
  text: string;
}

/** A piece of TypeScript or JSX. `node` offsets are absolute. It is null when the piece has a syntax error. */
export interface Embedded extends Span {
  node: t.Node | null;
}

export interface Prop extends Span {
  name: Name;
  type: Span;
  initial: Span | null;
  optional: boolean;
  rest: boolean;
}

interface Base extends Span {
  /** Comments written directly above the statement. */
  comments: Span | null;
}

export interface StateStatement extends Base {
  kind: "state";
  name: Name;
  type: Span | null;
  initial: Embedded;
}

export interface ConstStatement extends Base {
  kind: "const";
  names: Name[];
  /** The whole `const ... = ...` statement. */
  code: Embedded;
}

export interface LoadStatement extends Base {
  kind: "load";
  name: Name;
  type: Span;
  value: Embedded;
  when: Embedded | null;
  debounce: Embedded | null;
}

export interface FunctionStatement extends Base {
  kind: "function";
  name: Name;
  code: Embedded;
}

export interface EffectStatement extends Base {
  kind: "effect";
  body: Embedded;
}

/** `use cart` connects a component to shared state. */
export interface UseStatement extends Base {
  kind: "use";
  names: Name[];
}

export type Statement =
  | StateStatement
  | ConstStatement
  | LoadStatement
  | FunctionStatement
  | EffectStatement
  | UseStatement;

export interface Layout extends Span {
  rows: Name[][];
  columns: string | null;
  rowSizes: string | null;
  gap: string | null;
  below: number | null;
}

/** One top-level tag, or a `{...}` expression, in the component body. */
export interface Markup extends Embedded {
  tag: Name | null;
}

export interface Component extends Span {
  name: Name;
  exported: "no" | "named" | "default";
  typeParameters: Span | null;
  props: Prop[];
  statements: Statement[];
  layouts: Layout[];
  markup: Markup[];
}

/** State that any component can use. */
export interface Store extends Span {
  name: Name;
  exported: boolean;
  statements: Statement[];
}

export interface FoldFile {
  components: Component[];
  stores: Store[];
}
