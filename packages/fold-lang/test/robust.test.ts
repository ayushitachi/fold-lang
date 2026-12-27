import { expect, test } from "vitest";
import { check, compile, compileTypes, parse, preview, renderPreview } from "../src/index.ts";
import { SAMPLES } from "./samples.ts";

// An editor calls the compiler on every key press, so half-written files must never crash it.
test.each(SAMPLES)("%s: any half-written version gives diagnostics, not a crash", (_name, source) => {
  for (let i = 0; i < source.length; i += 3) {
    for (const text of [source.slice(0, i), source.slice(0, i) + source.slice(i + 1), source.slice(0, i) + "{" + source.slice(i), source.slice(0, i) + "<" + source.slice(i)]) {
      for (const d of check(text)) expect(d.end).toBeGreaterThan(d.start);
      compile(text);
      compileTypes(text);
      renderPreview(preview(text, parse(text)));
    }
  }
}, 60_000);
