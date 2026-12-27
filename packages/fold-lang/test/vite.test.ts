import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { afterAll, beforeAll, expect, test } from "vitest";
import { build, createLogger, createServer, type Rolldown } from "vite";
import fold from "../src/vite.ts";
import { wait } from "./run.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
let root: string;
beforeAll(async () => {
  await mkdir(path.join(repo, ".fold-test"), { recursive: true });
  root = await mkdtemp(path.join(repo, ".fold-test/"));
  await writeFile(path.join(root, "A.fold"), 'import "./B.fold";\nexport component A() {\n  state n = 1\n  <button onClick={() => n++}>{n}</button>\n}\n');
  await writeFile(path.join(root, "B.fold"), "export component B() {\n  <p>Hi</p>\n}\n");
});
afterAll(() => rm(root, { recursive: true, force: true }));
const config = () => ({ root, configFile: false as const, logLevel: "silent" as const, plugins: [fold(), react()] });

test("builds, with source maps that name the .fold file", async () => {
  const result = (await build({ ...config(), build: { write: false, sourcemap: true, lib: { entry: "/A.fold", formats: ["es"], fileName: "a" }, rolldownOptions: { external: /^react/ } } })) as Rolldown.RolldownOutput[];
  const chunk = result[0]!.output[0];
  expect(chunk.code).toMatch(/=\s*\w+\(1\)/);
  expect(chunk.map!.sources.some((s) => s.endsWith("A.fold"))).toBe(true);
});

test("a build error names the file, the line and the rule", async () => {
  await writeFile(path.join(root, "Bad.fold"), "export component Bad() {\n  stat n = 1\n  <p>Hi</p>\n}\n");
  await expect(build({ ...config(), build: { write: false, lib: { entry: "/Bad.fold", formats: ["es"] } } })).rejects.toThrow(/Bad\.fold:2:3 - error FOLD001/);
});

test("the dev server hot reloads a .fold file and keeps React state", async () => {
  const server = await createServer({ ...config(), server: { middlewareMode: true, ws: false } });
  try {
    const first = await server.transformRequest("/A.fold.tsx");
    expect(first!.code).toContain("$RefreshReg$");
    expect(first!.code).toContain("/B.fold.tsx");
    const sent: any[] = [];
    const { hot } = server.environments.client;
    const send = hot.send.bind(hot);
    hot.send = ((payload: any) => (sent.push(payload), send(payload))) as typeof hot.send;
    const file = path.join(root, "A.fold");
    await writeFile(file, (await readFile(file, "utf8")).replace("state n = 1", "state n = 2"));
    for (let i = 0; i < 40 && !sent.length; i++) await wait(100);
    expect(sent[0]).toMatchObject({ type: "update", updates: [{ path: "/A.fold.tsx" }] });
    expect((await server.transformRequest("/A.fold.tsx"))!.code).toContain("useState(2)");
  } finally {
    await server.close();
  }
});

test("the dev server finds the packages that .fold files import before it starts", async () => {
  await writeFile(path.join(root, "index.html"), '<script type="module" src="/A.fold"></script>');
  const messages: string[] = [];
  const customLogger = { ...createLogger("silent"), warn: (m: string) => messages.push(m), error: (m: string) => messages.push(m) };
  const server = await createServer({ ...config(), customLogger, cacheDir: path.join(root, ".vite"), server: { port: 0, ws: false } });
  try {
    await server.listen();
    const optimizer = server.environments.client.depsOptimizer!;
    await optimizer.scanProcessing;
    expect(messages).toEqual([]);
    const found = { ...optimizer.metadata.discovered, ...optimizer.metadata.optimized };
    expect(Object.keys(found)).toContain("react");
  } finally {
    await server.close();
  }
});
