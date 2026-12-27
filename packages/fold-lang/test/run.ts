import { createRequire } from "node:module";
import { transformSync } from "esbuild";
import type { ComponentType } from "react";
import { compile } from "../src/index.ts";

const require = createRequire(import.meta.url);

export function react(source: string): string {
  const { code, diagnostics } = compile(source);
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => `${d.code} ${d.message}`).join("\n"));
  return code;
}

/** Compiles a .fold file and loads what it exports. `modules` stands in for its other imports. */
export function load(source: string, modules: Record<string, unknown> = {}): Record<string, ComponentType<any>> {
  const { code } = transformSync(react(source), { loader: "tsx", format: "cjs", jsx: "automatic" });
  const module = { exports: {} };
  new Function("module", "exports", "require", code)(module, module.exports, (id: string) => modules[id] ?? require(id));
  return module.exports;
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
