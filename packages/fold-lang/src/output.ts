import { GenMapping, maybeAddMapping, setSourceContent, toEncodedMap } from "@jridgewell/gen-mapping";
import type { Span } from "./ast.ts";

/** How a piece of output relates to the source: copied as it is, or replaced as one unit. */
export interface Segment {
  output: number;
  outputLength: number;
  source: number;
  sourceLength: number;
  copied: boolean;
}

export interface SourceMapV3 {
  version: 3;
  file?: string | null;
  sources: (string | null)[];
  sourcesContent?: (string | null)[];
  names: string[];
  mappings: string;
}

/** Text built from generated code and pieces of the source, remembering where each piece came from. */
export class Output {
  text = "";
  readonly segments: Segment[] = [];
  readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  add(text: string): this {
    this.text += text;
    return this;
  }

  copy({ start, end }: Span): this {
    if (end > start) {
      this.segments.push({ output: this.text.length, outputLength: end - start, source: start, sourceLength: end - start, copied: true });
      this.text += this.source.slice(start, end);
    }
    return this;
  }

  /** Adds generated text that stands for a piece of the source. */
  replace({ start, end }: Span, text: string): this {
    this.segments.push({ output: this.text.length, outputLength: text.length, source: start, sourceLength: end - start, copied: false });
    this.text += text;
    return this;
  }

  /** A version 3 source map with one mapping per word, so breakpoints and stack traces are exact. */
  map(filename: string): SourceMapV3 {
    const map = new GenMapping();
    setSourceContent(map, filename, this.source);
    const from = lineTable(this.source);
    const to = lineTable(this.text);
    for (const s of this.segments) {
      const add = (output: number, source: number) =>
        maybeAddMapping(map, { source: filename, generated: at(to, output), original: at(from, source) });
      if (!s.copied) {
        add(s.output, s.source);
        continue;
      }
      for (const word of this.text.slice(s.output, s.output + s.outputLength).matchAll(/[\w$]+|[^\s\w$]/g)) {
        add(s.output + word.index, s.source + word.index);
      }
    }
    return toEncodedMap(map) as SourceMapV3;
  }
}

function lineTable(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

function at(table: number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = table.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (table[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: offset - table[low]! };
}
