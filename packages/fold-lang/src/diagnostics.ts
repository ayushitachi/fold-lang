import type { Span } from "./ast.ts";

export interface Diagnostic extends Span {
  code: string;
  message: string;
  severity: "error" | "warning";
}

export class Diagnostics {
  readonly list: Diagnostic[] = [];

  error(code: string, message: string, at: Span): void {
    this.add({ code, message, severity: "error", start: at.start, end: Math.max(at.end, at.start + 1) });
  }

  warn(code: string, message: string, at: Span): void {
    this.add({ code, message, severity: "warning", start: at.start, end: Math.max(at.end, at.start + 1) });
  }

  get hasErrors(): boolean {
    return this.list.some((d) => d.severity === "error");
  }

  sorted(): Diagnostic[] {
    return [...this.list].sort((a, b) => a.start - b.start);
  }

  private add(diagnostic: Diagnostic): void {
    const seen = this.list.some((d) => d.code === diagnostic.code && d.start === diagnostic.start);
    if (!seen) this.list.push(diagnostic);
  }
}

/** Zero-based line and column of an offset. */
export function positionAt(source: string, offset: number): { line: number; column: number } {
  const before = source.slice(0, offset);
  const lineStart = before.lastIndexOf("\n") + 1;
  let line = 0;
  for (let i = before.indexOf("\n"); i !== -1; i = before.indexOf("\n", i + 1)) line++;
  return { line, column: offset - lineStart };
}

/** `file:line:col - error FOLD003: ...` followed by the source line and a marker. */
export function formatDiagnostic(source: string, filename: string, d: Diagnostic): string {
  const { line, column } = positionAt(source, d.start);
  const text = source.split("\n")[line] ?? "";
  const width = Math.max(1, Math.min(d.end - d.start, text.length - column));
  const gutter = String(line + 1);
  return [
    `${filename}:${line + 1}:${column + 1} - ${d.severity} ${d.code}: ${d.message}`,
    "",
    `${gutter} | ${text}`,
    `${" ".repeat(gutter.length)} | ${" ".repeat(column)}${"^".repeat(width)}`,
  ].join("\n");
}
