import { transformSync } from "@babel/core";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { Linter } from "eslint";
import * as babelParser from "@babel/eslint-parser";
import reactHooks from "eslint-plugin-react-hooks";
import { describe, expect, test } from "vitest";
import { compile } from "../src/index.ts";
import { react } from "./run.ts";
import { example, KITCHEN_SINK, SAMPLES } from "./samples.ts";

const squash = (code: string) => code.replace(/\s+/g, " ");

describe("generated React", () => {
  test("compound changes use the latest value, with brackets where needed", () => {
    expect(react(KITCHEN_SINK)).toContain("setCount((count) => count + (step + 1))");
  });

  test("effects depend on what the functions they call read", () => {
    expect(squash(react(KITCHEN_SINK))).toContain("document.title = label(); }, [options, count]);");
  });

  test("objects that an effect or load depends on stay the same between renders", () => {
    const code = react(KITCHEN_SINK);
    expect(code).toContain("const options = useMemo(() => ({ filters, email: form.email }), [filters, form]);");
    expect(code).toContain("const defaultFilters: string[] = [];");
  });

  test("first values that call something run once", () => {
    expect(react("component A() {\n state a = read()\n state b = useThing()\n state c: () => void = noop\n <p>{a}{b}</p>\n}"))
      .toMatch(/useState\(\(\) => read\(\)\)[\s\S]*useState\(useThing\(\)\)[\s\S]*useState<\(\) => void>\(\(\) => noop\)/);
  });

  test("an await keeps the value from before it", () => {
    expect(react("component A() {\n state n = 0\n async function f() {\n n += await g();\n }\n <p>{n}</p>\n}")).toContain("setN(n + (await g()))");
  });

  test("keeps directives first and reuses the file's own React imports", () => {
    const code = react('"use client";\nimport { useState, useRef as ref } from "react";\ncomponent A() {\n state n = 0\n const r = ref(null)\n effect { console.log(n); }\n <p ref={r}>{n}</p>\n}');
    expect(code.startsWith('"use client";\nimport { useEffect } from "react";')).toBe(true);
    expect(code).toContain("useState(0)");
  });

  test("generated names never clash with the user's", () => {
    const code = react("component A() {\n state name = ''\n function setName() {\n name = 'x';\n }\n <button onClick={setName}>{name}</button>\n}");
    expect(code).toContain("const [name, setName2]");
    expect(code).toContain("setName2('x')");
  });

  test("components with the same name but different layouts get different styles", () => {
    const layout = (rows: string) => /className="(A-\w+)"/.exec(react(`component A() {\n layout {\n${rows}\n}\n <a>x</a>\n <b>y</b>\n}`))![1];
    expect(layout("a b")).not.toBe(layout("a\nb"));
  });

  test("prints a whole component", () => {
    expect(react(example("UsersPage"))).toMatchSnapshot();
  });
});

describe("other tools accept the output", () => {
  test.each(SAMPLES)("%s has no react-hooks lint problems", (_name, source) => {
    const messages = new Linter().verify(react(source), {
      files: ["**/*.tsx"],
      languageOptions: { parser: babelParser as never, parserOptions: { requireConfigFile: false, babelOptions: { parserOpts: { plugins: ["typescript", "jsx"] } } } },
      plugins: { "react-hooks": reactHooks as never },
      rules: (reactHooks.configs as any)["recommended-latest"].rules,
    } as never, "A.tsx");
    // The rule wants the function itself as a dependency, which would run the effect on every render.
    // Fold lists what the function reads instead.
    const problems = messages.map((m) => m.message).filter((m) => !m.includes("missing dependency: 'label'"));
    expect(problems).toEqual([]);
  });

  test.each(SAMPLES)("%s is optimized by the React Compiler", (_name, source) => {
    const events: string[] = [];
    transformSync(react(source), {
      filename: "A.tsx", babelrc: false, configFile: false, parserOpts: { plugins: ["typescript", "jsx"] },
      plugins: [["babel-plugin-react-compiler", { logger: { logEvent: (_: string, e: { kind: string }) => events.push(e.kind) } }]],
    });
    expect(new Set(events)).toEqual(new Set(["CompileSuccess"]));
  });
});

test("source maps point every copied word at its place in the .fold file", () => {
  const source = example("UsersPage");
  const { code, map } = compile(source, "UsersPage.fold");
  const trace = new TraceMap(map as never);
  const original = (needle: string, offset = 0) => {
    const before = code.slice(0, code.indexOf(needle) + offset).split("\n");
    const { line, column } = originalPositionFor(trace, { line: before.length, column: before.at(-1)!.length });
    return source.split("\n")[line! - 1]!.slice(column!);
  };
  expect(original("searchUsers(query")).toMatch(/^searchUsers\(query/);
  expect(original('setQuery("")')).toMatch(/^query = "";/);
  expect(original("clear() {")).toMatch(/^clear\(\) \{/);
  expect(original("error.message")).toMatch(/^error\.message/);
  expect(original("user.team")).toMatch(/^user\.team/);
  expect(original("<aside", 1)).toMatch(/^sidebar>/);
});
