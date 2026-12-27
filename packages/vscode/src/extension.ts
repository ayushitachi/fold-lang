import { check, compile } from "fold-lang";
import * as babel from "prettier/plugins/babel";
import * as estree from "prettier/plugins/estree";
import { format } from "prettier/standalone";
import * as vscode from "vscode";
import { LayoutPanel } from "./panel";

const REACT_SCHEME = "fold-react";

export function activate(context: vscode.ExtensionContext): void {
  const problems = vscode.languages.createDiagnosticCollection("fold");
  const panel = new LayoutPanel();
  const react = new ReactView();
  const isFold = (document: vscode.TextDocument | undefined): document is vscode.TextDocument => document?.languageId === "fold";

  const report = (document: vscode.TextDocument) => {
    if (!isFold(document)) return;
    problems.set(document.uri, check(document.getText()).map((d) => {
      const range = new vscode.Range(document.positionAt(d.start), document.positionAt(d.end));
      const level = d.severity === "error" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const diagnostic = new vscode.Diagnostic(range, d.message, level);
      diagnostic.source = "fold";
      diagnostic.code = d.code;
      return diagnostic;
    }));
  };
  const activated = (editor: vscode.TextEditor | undefined) => {
    if (!isFold(editor?.document) || editor.document.uri.scheme === REACT_SCHEME) return;
    panel.follow(editor.document);
    void panel.openAutomatically(editor.document);
  };
  const command = (id: string, run: (document: vscode.TextDocument) => Promise<void>) =>
    vscode.commands.registerCommand(id, () => {
      const document = vscode.window.activeTextEditor?.document;
      return isFold(document) ? run(document) : undefined;
    });

  context.subscriptions.push(
    problems,
    panel,
    vscode.workspace.registerTextDocumentContentProvider(REACT_SCHEME, react),
    command("fold.showLayout", (document) => panel.show(document)),
    command("fold.showReact", (document) => react.show(document)),
    vscode.workspace.onDidOpenTextDocument(report),
    vscode.workspace.onDidCloseTextDocument((document) => problems.delete(document.uri)),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      report(document);
      panel.documentChanged(document);
      if (isFold(document)) react.changed(document);
    }),
    vscode.window.onDidChangeActiveTextEditor(activated),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => panel.cursorMoved(textEditor)),
  );
  vscode.workspace.textDocuments.forEach(report);
  activated(vscode.window.activeTextEditor);
}

/** Shows the React code of a .fold file beside it, and keeps it up to date. */
class ReactView implements vscode.TextDocumentContentProvider {
  private readonly changes = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changes.event;

  async show(document: vscode.TextDocument): Promise<void> {
    const view = await vscode.workspace.openTextDocument(viewOf(document));
    await vscode.window.showTextDocument(view, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: true });
  }

  changed(document: vscode.TextDocument): void {
    this.changes.fire(viewOf(document));
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri.query));
    const { code, diagnostics } = compile(document.getText());
    const errors = diagnostics.filter((d) => d.severity === "error");
    if (errors.length) {
      return errors.map((d) => `// Line ${document.positionAt(d.start).line + 1}: ${d.message}`).join("\n");
    }
    return format(code, { parser: "babel-ts", plugins: [babel, estree] });
  }
}

function viewOf(document: vscode.TextDocument): vscode.Uri {
  return vscode.Uri.from({ scheme: REACT_SCHEME, path: `${document.uri.path}.tsx`, query: document.uri.toString() });
}
