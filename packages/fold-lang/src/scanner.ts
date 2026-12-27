import type { Span } from "./ast.ts";

export class ScanError extends Error {
  readonly at: Span;
  constructor(message: string, start: number, end = start + 1) {
    super(message);
    this.at = { start, end };
  }
}

const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const EXPRESSION_WORDS = /(?:^|[^\w$.])(?:return|typeof|case|do|else|in|instanceof|new|void|delete|throw|await|yield|of)$/;

/**
 * Steps over TypeScript and JSX without understanding it. It only needs to know where strings,
 * comments, brackets, regular expressions and tags end, so that Fold can find its own syntax.
 */
export class Scanner {
  readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  /** Returns the offset after the unit at `p`: a whole string, comment, bracket pair or tag, or one character. */
  skip(p: number): number {
    const { source } = this;
    const c = source[p];
    if (c === '"' || c === "'") return this.string(p);
    if (c === "`") return this.template(p);
    if (c === "/") {
      const comment = this.comment(p);
      if (comment !== p) return comment;
      if (this.expressionCanStart(p)) return this.regex(p);
      return p + 1;
    }
    if (c === "<" && /^<(?:>|[A-Za-z][\w.:-]*(?!\s*,|[\w.:-]))/.test(source.slice(p, p + 80)) && this.expressionCanStart(p)) {
      return this.jsx(p);
    }
    if (c !== undefined && c in CLOSERS) return this.bracket(p);
    if (c !== undefined && /[\w$]/.test(c)) {
      let q = p + 1;
      while (q < source.length && /[\w$]/.test(source[q]!)) q++;
      return q;
    }
    return p + 1;
  }

  /** Skips a comment at `p`, or returns `p` when there is none. */
  comment(p: number): number {
    const { source } = this;
    if (source.startsWith("//", p)) {
      const end = source.indexOf("\n", p);
      return end === -1 ? source.length : end;
    }
    if (source.startsWith("/*", p)) {
      const end = source.indexOf("*/", p + 2);
      if (end === -1) throw new ScanError("This comment is never closed. Add */ at its end.", p, p + 2);
      return end + 2;
    }
    return p;
  }

  /** Skips spaces, newlines, semicolons and comments. */
  trivia(p: number): number {
    for (;;) {
      while (p < this.source.length && /[\s;]/.test(this.source[p]!)) p++;
      const after = this.comment(p);
      if (after === p) return p;
      p = after;
    }
  }

  bracket(p: number): number {
    const { source } = this;
    const open = source[p]!;
    const close = CLOSERS[open]!;
    let q = p + 1;
    while (source[q] !== close) {
      if (q >= source.length) throw new ScanError(`This "${open}" is never closed. Add "${close}".`, p);
      if (source[q] === ")" || source[q] === "]" || source[q] === "}") {
        throw new ScanError(`Expected "${close}" to close "${open}" before this "${source[q]}".`, q);
      }
      q = this.skip(q);
    }
    return q + 1;
  }

  /** Skips one JSX element or fragment, including its children. */
  jsx(p: number): number {
    const { source } = this;
    const open = /^<([\w.:-]*)/.exec(source.slice(p))!;
    const tag = open[1]!;
    const nameEnd = p + open[0].length;
    let q = nameEnd;
    while (source[q] !== ">") {
      if (q >= source.length || source[q] === "<") throw new ScanError(`This <${tag}> tag is not finished. Add ">".`, p, nameEnd);
      if (source[q] === "/" && source[q + 1] === ">") return q + 2;
      const c = source[q]!;
      if (c === '"' || c === "'") {
        const end = source.indexOf(c, q + 1);
        const line = source.indexOf("\n", q);
        if (end === -1 || (line !== -1 && line < end && /[=<]/.test(source.slice(line, end)))) {
          throw new ScanError("This text is missing its closing quote.", q);
        }
        q = end + 1;
      } else if (c === "{") q = this.bracket(q);
      else q = Math.max(q + 1, this.comment(q));
    }
    q++;
    for (;;) {
      if (q >= source.length) throw new ScanError(`<${tag}> is never closed. Add </${tag}>.`, p, nameEnd);
      if (source.startsWith("</", q)) {
        const close = /^<\/\s*([\w.:-]*)\s*>/.exec(source.slice(q));
        if (!close) throw new ScanError("This closing tag is not finished.", q, q + 2);
        if (close[1] !== tag) {
          throw new ScanError(`<${tag}> is closed by </${close[1]}>. Add </${tag}> before it.`, p, nameEnd);
        }
        return q + close[0].length;
      }
      if (source[q] === "<") q = this.jsx(q);
      else if (source[q] === "{") q = this.bracket(q);
      else q++;
    }
  }

  /** The offset of the last character before `p` that is not a space or comment, or -1. */
  previousSignificant(p: number): number {
    let q = p - 1;
    for (;;) {
      while (q >= 0 && /\s/.test(this.source[q]!)) q--;
      if (q >= 1 && this.source[q] === "/" && this.source[q - 1] === "*") {
        q = this.source.lastIndexOf("/*", q - 2) - 1;
        continue;
      }
      const lineStart = this.source.lastIndexOf("\n", q) + 1;
      const comment = lineComment(this.source.slice(lineStart, q + 1));
      if (q < 0 || comment === -1) return q;
      q = lineStart + comment - 1;
    }
  }

  /** Whether an expression, rather than a binary operator, can start at `p`. */
  private expressionCanStart(p: number): boolean {
    const q = this.previousSignificant(p);
    if (q < 0) return true;
    const c = this.source[q]!;
    if (/[\w$]/.test(c)) return EXPRESSION_WORDS.test(this.source.slice(Math.max(0, q - 12), q + 1));
    return !/[)\]}"'`]/.test(c);
  }

  private string(p: number): number {
    const quote = this.source[p];
    let q = p + 1;
    while (this.source[q] !== quote) {
      if (q >= this.source.length || this.source[q] === "\n") {
        throw new ScanError("This text is missing its closing quote.", p);
      }
      if (this.source[q] === "\\") q++;
      q++;
    }
    return q + 1;
  }

  private template(p: number): number {
    let q = p + 1;
    while (this.source[q] !== "`") {
      if (q >= this.source.length) throw new ScanError("This template string is missing its closing `.", p);
      if (this.source[q] === "\\") q += 2;
      else if (this.source.startsWith("${", q)) q = this.bracket(q + 1);
      else q++;
    }
    return q + 1;
  }

  private regex(p: number): number {
    let q = p + 1;
    let inClass = false;
    while (q < this.source.length && this.source[q] !== "\n") {
      const c = this.source[q];
      if (c === "\\") q++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) return q + 1;
      q++;
    }
    return p + 1;
  }
}

/** Where a `//` comment starts in a line, or -1. */
function lineComment(line: string): number {
  if (!line.includes("//")) return -1;
  for (const match of line.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\//g)) {
    if (match[0] === "//" && line[match.index - 1] !== ":") return match.index;
  }
  return -1;
}
