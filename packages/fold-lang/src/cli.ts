import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { format } from "prettier";
import { check, compile, formatDiagnostic } from "./index.ts";

const HELP = `foldc: write React with normal HTML and a few extra words

  foldc check [files or folders]   Report problems. Uses the current folder by default.
  foldc eject <file.fold>          Print the React code.
  foldc eject <file.fold> --write  Save it as a .tsx file next to the .fold file.
`;

async function find(target: string): Promise<string[]> {
  if ((await stat(target)).isFile()) return [target];
  const files: string[] = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...(await find(full)));
    else if (entry.name.endsWith(".fold")) files.push(full);
  }
  return files;
}

async function runCheck(targets: string[]): Promise<number> {
  const files = (await Promise.all((targets.length ? targets : ["."]).map(find))).flat().sort();
  let errors = 0;
  let warnings = 0;
  for (const file of files) {
    const source = await readFile(file, "utf8");
    for (const d of check(source)) {
      console.log(`${formatDiagnostic(source, path.relative(".", file), d)}\n`);
      if (d.severity === "error") errors++;
      else warnings++;
    }
  }
  console.log(`Checked ${plural(files.length, "file")}: ${plural(errors, "error")}, ${plural(warnings, "warning")}.`);
  return errors ? 1 : 0;
}

async function runEject(args: string[]): Promise<number> {
  const write = args.includes("--write");
  const [file] = args.filter((a) => !a.startsWith("--"));
  if (!file?.endsWith(".fold")) return usage("Name one .fold file to eject.");
  const source = await readFile(file, "utf8");
  const { code, diagnostics } = compile(source, path.basename(file));
  for (const d of diagnostics) console.error(`${formatDiagnostic(source, file, d)}\n`);
  if (diagnostics.some((d) => d.severity === "error")) return 1;
  const pretty = await format(code, { parser: "babel-ts" });
  if (!write) {
    process.stdout.write(pretty);
    return 0;
  }
  const target = file.replace(/\.fold$/, ".tsx");
  try {
    await writeFile(target, pretty, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    console.error(`${target} already exists, so nothing was written. Move it first.`);
    return 1;
  }
  console.log(`Wrote ${target}`);
  return 0;
}

function usage(message?: string): number {
  if (message) console.error(`${message}\n`);
  console.log(HELP);
  return message ? 1 : 0;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "check") process.exitCode = await runCheck(args);
  else if (command === "eject") process.exitCode = await runEject(args);
  else process.exitCode = usage(command && command !== "--help" && command !== "-h" ? `There is no command "${command}".` : undefined);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
