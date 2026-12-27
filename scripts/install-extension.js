// Installs the built extension into every editor it finds: VS Code, Cursor, Windsurf and VSCodium.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const vsix = path.resolve(import.meta.dirname, "../packages/vscode/fold-lang.vsix");
const EDITORS = [
  ["VS Code", "code", "Visual Studio Code"],
  ["Cursor", "cursor", "Cursor"],
  ["Windsurf", "windsurf", "Windsurf"],
  ["VSCodium", "codium", "VSCodium"],
];

let installed = 0;
for (const [name, command, app] of EDITORS) {
  // On a Mac the app contains the command, even when it is not on the PATH.
  const inside = `/Applications/${app}.app/Contents/Resources/app/bin/${command}`;
  const windows = process.platform === "win32";
  const result = spawnSync(existsSync(inside) ? inside : command, ["--install-extension", windows ? `"${vsix}"` : vsix, "--force"], { encoding: "utf8", shell: windows });
  if (result.error?.code === "ENOENT" || (windows && /not recognized/.test(result.stderr))) continue;
  if (result.status === 0) {
    installed++;
    console.log(`Installed in ${name}. Run "Developer: Reload Window" there.`);
  } else console.error(`${name} did not accept the extension:\n${result.stderr || result.stdout}`);
}
if (!installed) {
  console.log(`No editor was found. In your editor, run "Extensions: Install from VSIX..." and choose:\n${vsix}`);
  process.exitCode = 1;
}
