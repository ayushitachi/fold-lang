import { analyse } from "./analyse.ts";
import { type Diagnostic, Diagnostics } from "./diagnostics.ts";
import type { Segment, SourceMapV3 } from "./output.ts";
import { parse } from "./parser.ts";
import { toReact } from "./react.ts";
import { toTypes } from "./types.ts";

export type * from "./ast.ts";
export { type Diagnostic, formatDiagnostic, positionAt } from "./diagnostics.ts";
export type { Segment, SourceMapV3 } from "./output.ts";
export { type PreviewArea, type PreviewComponent, preview, renderPreview } from "./preview.ts";
export { parse };

export interface CompileResult {
  /** React and TypeScript, or an empty string when there are errors. */
  code: string;
  map: SourceMapV3 | null;
  diagnostics: Diagnostic[];
}

/** Turns a .fold file into React. */
export function compile(source: string, filename = "component.fold"): CompileResult {
  const diagnostics = new Diagnostics();
  const analysis = analyse(source, parse(source, diagnostics), diagnostics);
  if (diagnostics.hasErrors) return { code: "", map: null, diagnostics: diagnostics.sorted() };
  const output = toReact(source, analysis);
  return { code: output.text, map: output.map(filename), diagnostics: diagnostics.sorted() };
}

export interface TypesResult {
  code: string;
  segments: Segment[];
  diagnostics: Diagnostic[];
}

/** Turns a .fold file into TypeScript that is only for the type checker. */
export function compileTypes(source: string): TypesResult {
  const diagnostics = new Diagnostics();
  const analysis = analyse(source, parse(source, diagnostics), diagnostics);
  const output = toTypes(source, analysis);
  return { code: output.text, segments: output.segments, diagnostics: diagnostics.sorted() };
}

/** Finds the problems in a .fold file without producing code. */
export function check(source: string): Diagnostic[] {
  const diagnostics = new Diagnostics();
  analyse(source, parse(source, diagnostics), diagnostics);
  return diagnostics.sorted();
}
