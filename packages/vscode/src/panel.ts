import { check, parse, preview, renderPreview } from "fold-lang";
import * as vscode from "vscode";

/** Rules about the shape of the file. While one is broken, the last good picture stays. */
const SHAPE_RULES = /^FOLD(?:001|002|009|010|011|012|019)$/;

const STYLE = `
body { padding: 8px 12px; color: var(--vscode-foreground); font: 12px var(--vscode-font-family); }
h2 { margin: 4px 0 6px; font-size: 12px; }
h2 small { font-weight: 400; opacity: .7; }
.grid { display: grid; gap: 6px; margin-bottom: 12px; }
.stack { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.area { all: unset; box-sizing: border-box; min-width: 0; padding: 6px 8px; cursor: pointer; background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border, #8885); border-radius: 4px; }
.area:hover, .area:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
.area.current { outline: 2px solid var(--vscode-focusBorder); }
.area b { display: block; margin-bottom: 4px; color: var(--vscode-textLink-foreground); }
.parts { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.parts span { padding: 1px 6px; border: 1px solid var(--vscode-panel-border, #8885); border-radius: 3px; }
.parts .heading, .parts .text, .parts .check { padding: 0; border: 0; }
.parts .heading { font-weight: 700; }
.parts .check::before { content: "\\2610 "; }
.parts .field { min-width: 70px; opacity: .75; }
.parts .button { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
#problem { margin-bottom: 6px; color: var(--vscode-errorForeground); }
#problem:empty { display: none; }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const picture = document.getElementById("picture");
const problem = document.getElementById("problem");
let cursor = -1;
function mark() {
  const areas = [...document.querySelectorAll(".area")].filter((a) => a.dataset.at !== "");
  const starts = areas.map((a) => Number(a.dataset.at)).filter((at) => at <= cursor);
  const current = starts.length ? Math.max(...starts) : null;
  for (const a of areas) a.classList.toggle("current", Number(a.dataset.at) === current);
}
addEventListener("message", ({ data }) => {
  if (data.html !== undefined) { picture.innerHTML = data.html; problem.textContent = data.problem; }
  if (data.cursor !== undefined) cursor = data.cursor;
  mark();
});
picture.addEventListener("click", (event) => {
  const area = event.target.closest(".area");
  if (area && area.dataset.at) vscode.postMessage(Number(area.dataset.at));
});
vscode.postMessage("ready");
`;

/** A picture of the layout above the code. Click an area to jump to its HTML. */
export class LayoutPanel {
  private panel: vscode.WebviewPanel | undefined;
  private document: vscode.TextDocument | undefined;
  private picture = "";
  private closedByUser = false;

  async openAutomatically(document: vscode.TextDocument): Promise<void> {
    if (this.panel || this.closedByUser || !vscode.workspace.getConfiguration("fold").get("showLayoutOnOpen")) return;
    if (!parse(document.getText()).components.length) return;
    await this.show(document);
  }

  async show(document: vscode.TextDocument): Promise<void> {
    this.follow(document);
    if (this.panel) return;
    // Rearranging the editors is only safe when there is nothing else open beside the file.
    const single = vscode.window.tabGroups.all.length === 1;
    this.panel = vscode.window.createWebviewPanel("fold.layout", "Layout", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: !single }, { enableScripts: true });
    const { webview } = this.panel;
    webview.onDidReceiveMessage((message: number | "ready") => (message === "ready" ? this.update() : this.jump(message)));
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.closedByUser = true;
    });
    webview.html = page();
    if (!single) return;
    await vscode.commands.executeCommand("vscode.setEditorLayout", { orientation: 1, groups: [{ size: 0.5 }, { size: 0.5 }] });
    await vscode.commands.executeCommand("workbench.action.moveActiveEditorGroupUp");
    await vscode.commands.executeCommand("vscode.setEditorLayout", { orientation: 1, groups: [{ size: 0.35 }, { size: 0.65 }] });
    await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Two });
  }

  follow(document: vscode.TextDocument): void {
    if (this.document !== document) this.picture = "";
    this.document = document;
    this.update();
  }

  documentChanged(document: vscode.TextDocument): void {
    if (document === this.document) this.update();
  }

  cursorMoved(editor: vscode.TextEditor): void {
    if (editor.document !== this.document) return;
    void this.panel?.webview.postMessage({ cursor: editor.document.offsetAt(editor.selection.active) });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private update(): void {
    if (!this.panel || !this.document) return;
    const source = this.document.getText();
    const broken = check(source).find((d) => d.severity === "error" && SHAPE_RULES.test(d.code));
    if (!broken || !this.picture) this.picture = renderPreview(preview(source, parse(source))) || "<p>This file has no component to draw.</p>";
    const problem = broken ? `Line ${this.document.positionAt(broken.start).line + 1}: ${broken.message}` : "";
    void this.panel.webview.postMessage({ html: this.picture, problem });
  }

  private async jump(offset: number): Promise<void> {
    const { document } = this;
    if (!document) return;
    const viewColumn = vscode.window.visibleTextEditors.find((e) => e.document === document)?.viewColumn;
    const editor = await vscode.window.showTextDocument(document, { viewColumn });
    const position = document.positionAt(offset);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  }
}

function page(): string {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>${STYLE}</style>
</head>
<body>
<div id="problem" role="status"></div>
<div id="picture"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}
