import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { react } from "./run.ts";
import { example, KITCHEN_SINK, SAMPLES } from "./samples.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
let folder: string;
beforeAll(async () => {
  await mkdir(path.join(repo, ".fold-test"), { recursive: true });
  folder = await mkdtemp(path.join(repo, ".fold-test/"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** Writes a small project, runs TypeScript on it and returns its errors. */
async function tsc(name: string, files: Record<string, string>): Promise<string[]> {
  const project = path.join(folder, name);
  await mkdir(path.join(project, "node_modules"), { recursive: true });
  await symlink(path.join(repo, "packages/fold-lang"), path.join(project, "node_modules/fold-lang"));
  await cp(path.join(repo, "examples/vite-app/src/api.ts"), path.join(project, "api.ts"));
  await cp(path.join(repo, "examples/vite-app/tsconfig.json"), path.join(project, "tsconfig.json"));
  await writeFile(path.join(project, "local.json"), JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { types: [] }, include: ["."] }));
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(project, file), text);
  const output = await new Promise<string>((resolve) =>
    execFile(path.join(repo, "node_modules/.bin/tsc"), ["-p", "local.json", "--runExternalCode", "--pretty", "false"], { cwd: project }, (_e, out, err) => resolve(out + err)),
  );
  return output.split("\n").filter((line) => /error/.test(line));
}

test("correct files have no type errors", async () => {
  const files = Object.fromEntries(SAMPLES.map(([name, source]) => [`${name}.fold`, source]));
  expect(await tsc("valid", files)).toEqual([]);
});

test("the generated React has no type errors", async () => {
  const files = Object.fromEntries(SAMPLES.map(([name, source]) => [`${name}.tsx`, react(source).replaceAll('.fold"', '"')]));
  expect(await tsc("generated", files)).toEqual([]);
});

test("type errors point at the line and column in the .fold file", async () => {
  const wrong = example("UsersPage").replace("user.team", "user.taem").replace('query = "";\n', "query = 5;\n").replace("onClick={clear}", "onClick={claer}");
  const errors = await tsc("wrong", {
    "Users.fold": wrong,
    "Sink.fold": KITCHEN_SINK.replace("bind={form.email}", "bind={form.emial}"),
    "Attr.fold": 'export component Attr() {\n  layout {\n    side\n  }\n  <side classNam="x">Hi</side>\n}\n',
    "use.tsx": 'import { Attr } from "./Attr.fold";\nimport { UsersPage } from "./Users.fold";\nexport const a = <><Attr /><UsersPage title={5} /></>;\n',
  });
  const place = (text: string, needle: string) => {
    const before = text.slice(0, text.indexOf(needle)).split("\n");
    return `(${before.length},${before.at(-1)!.length + 1})`;
  };
  const at = errors.map((e) => e.slice(0, e.indexOf(":"))).sort();
  expect(at).toEqual([
    "Attr.fold(5,9)",
    `Sink.fold${place(KITCHEN_SINK, "email} />")}`,
    `Users.fold${place(wrong, "query = 5")}`,
    `Users.fold${place(wrong, "clear()")}`, // Unused, because the button names it wrongly.
    `Users.fold${place(wrong, "claer")}`,
    `Users.fold${place(wrong, "taem")}`,
    "use.tsx(3,39)",
  ].sort());
});

test("stores are typed across files", async () => {
  const errors = await tsc("stores", {
    "cart.fold": example("cart") + "export const helper = { items: 1 };\n",
    "A.fold": 'import { cart, helper } from "./cart.fold";\nexport component A() {\n  use cart\n  use helper\n  function f() {\n    cart.items = "x";\n    cart.total = 1;\n    cart.add(1);\n  }\n  <p onClick={f}>{cart.itms}</p>\n}\n',
  });
  expect(errors.map((e) => e.slice(0, e.indexOf(":"))).sort()).toEqual(["A.fold(10,24)", "A.fold(4,7)", "A.fold(6,5)", "A.fold(7,10)", "A.fold(8,14)"]);
});

test("Fold's own errors show up in TypeScript too", async () => {
  const errors = await tsc("rules", { "A.fold": "export component A() {\n  state n = 0\n  function f() {\n    n = 1;\n    console.log(n);\n  }\n  <p onClick={f}>Hi</p>\n}\n" });
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatch(/^A\.fold\(5,17\): .*still has its old value/);
});
