import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "vite";
import { compile, formatDiagnostic, positionAt } from "./index.ts";

/**
 * Lets a Vite app import .fold files. Each one is served as `Name.fold.tsx`, so the React plugin,
 * hot reload and the React Compiler treat it like any other component. Put it before `react()`.
 */
export default function fold(): Plugin {
  let root = process.cwd();
  return {
    name: "fold",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    async resolveId(id, importer) {
      const [file = "", query] = id.split("?");
      if (!/\.fold(?:\.tsx)?$/.test(file)) return null;
      const target = file.replace(/\.tsx$/, "");
      const resolved = await this.resolve(target, importer, { skipSelf: true });
      const found = resolved && !resolved.external ? resolved.id : path.isAbsolute(target) ? await existing(target, root) : null;
      return found ? `${found.split("?")[0]}.tsx${query ? `?${query}` : ""}` : null;
    },
    async load(id) {
      const file = sourceFile(id);
      if (!file) return null;
      this.addWatchFile(file);
      const source = await readFile(file, "utf8");
      const { code, map, diagnostics } = compile(source, path.basename(file));
      const name = path.relative(root, file);
      for (const d of diagnostics) if (d.severity === "warning") this.warn(formatDiagnostic(source, name, d));
      const [first] = diagnostics.filter((d) => d.severity === "error");
      if (first) {
        const { line, column } = positionAt(source, first.start);
        this.error({
          message: diagnostics.filter((d) => d.severity === "error").map((d) => formatDiagnostic(source, name, d)).join("\n\n"),
          id: file, loc: { file, line: line + 1, column },
        });
      }
      return { code, map: map as never };
    },
    hotUpdate({ file, modules }) {
      if (!file.endsWith(".fold")) return;
      const served = this.environment.moduleGraph.getModulesByFile(`${file}.tsx`);
      return [...new Set([...modules, ...(served ?? [])])];
    },
  };
}

function sourceFile(id: string): string | null {
  const [file = ""] = id.split("?");
  return file.endsWith(".fold.tsx") ? file.slice(0, -4) : null;
}

/** A dev server URL such as /src/App.fold is relative to the project root. */
async function existing(file: string, root: string): Promise<string | null> {
  for (const candidate of [file, path.join(root, file)]) {
    try {
      await readFile(candidate);
      return candidate;
    } catch {
      // Try the next place.
    }
  }
  return null;
}
