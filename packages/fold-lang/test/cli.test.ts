import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

const cli = path.resolve(import.meta.dirname, "../bin/foldc.js");
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "fold-"));
  await writeFile(path.join(folder, "Good.fold"), "export component Good() {\n  <p>Hi</p>\n}\n");
});
afterAll(() => rm(folder, { recursive: true, force: true }));
const run = (...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) =>
    execFile("node", [cli, ...args], { cwd: folder }, (error, out, err) => resolve({ code: Number(error?.code ?? 0), out, err })));

test("check passes on good files", async () => {
  expect(await run("check")).toMatchObject({ code: 0, out: "Checked 1 file: 0 errors, 0 warnings.\n" });
});

test("eject writes a .tsx file and never overwrites one", async () => {
  expect((await run("eject", "Good.fold", "--write")).code).toBe(0);
  expect(await readFile(path.join(folder, "Good.tsx"), "utf8")).toBe("export function Good() {\n  return <p>Hi</p>;\n}\n");
  expect(await run("eject", "Good.fold", "--write")).toMatchObject({ code: 1, err: expect.stringContaining("already exists") });
});

test("check fails with the place of the mistake", async () => {
  await writeFile(path.join(folder, "Bad.fold"), "component Bad() {\n  stat n = 1\n  <p>Hi</p>\n}\n");
  const { code, out } = await run("check", "Bad.fold");
  expect(code).toBe(1);
  expect(out).toContain('Bad.fold:2:3 - error FOLD001: Fold does not know "stat" here.');
  expect(out).toContain("2 |   stat n = 1\n  |   ^^^^");
});

test("an unknown command explains the usage", async () => {
  expect(await run("nope")).toMatchObject({ code: 1, err: 'There is no command "nope".\n\n' });
});
