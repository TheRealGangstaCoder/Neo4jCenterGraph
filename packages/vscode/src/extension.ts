import * as vscode from "vscode";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let panel: vscode.WebviewPanel | undefined;
let webviewReady = false;
let pendingFocus: string | undefined;
// activeTextEditor is undefined while the webview has focus — remember the last real one
let lastEditor: vscode.TextEditor | undefined;

export function activate(context: vscode.ExtensionContext): void {
  lastEditor = vscode.window.activeTextEditor;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e) lastEditor = e;
    }),
  );

  // in the extension development host, open the panel immediately for fast iteration
  if (context.extensionMode === vscode.ExtensionMode.Development) {
    openPanel(context);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("impactGraph.show", () => openPanel(context)),
    vscode.commands.registerCommand("impactGraph.showImpactOfCurrentFunction", () => {
      const name = wordUnderCursor();
      if (!name) {
        void vscode.window.showInformationMessage(
          "Impact Graph: put the cursor on a function name in an editor first.",
        );
        return;
      }
      openPanel(context);
      if (webviewReady) {
        void panel?.webview.postMessage({ type: "focusByName", name });
      } else {
        pendingFocus = name; // flushed when the webview reports ready
      }
    }),
  );
}

function wordUnderCursor(): string | undefined {
  const editor = vscode.window.activeTextEditor ?? lastEditor;
  if (!editor) return undefined;
  const range = editor.document.getWordRangeAtPosition(editor.selection.active);
  return range ? editor.document.getText(range) : undefined;
}

function openPanel(context: vscode.ExtensionContext): void {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    return;
  }

  panel = vscode.window.createWebviewPanel(
    "impactGraph",
    "Impact Graph",
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist", "web")],
    },
  );
  panel.onDidDispose(
    () => {
      panel = undefined;
      webviewReady = false;
    },
    null,
    context.subscriptions,
  );

  panel.webview.onDidReceiveMessage(
    async (msg) => {
      if (msg?.type === "ready") {
        webviewReady = true;
        if (pendingFocus) {
          void panel?.webview.postMessage({ type: "focusByName", name: pendingFocus });
          pendingFocus = undefined;
        }
        return;
      }
      if (msg?.type === "openFile" && typeof msg.filePath === "string") {
        await revealInEditor(msg.filePath, Number(msg.line) || 1);
      }
    },
    null,
    context.subscriptions,
  );

  panel.webview.html = buildHtml(context, panel.webview);
}

/** Open filePath at line — workspace-relative first, absolute as fallback. */
async function revealInEditor(filePath: string, line: number): Promise<void> {
  const roots = vscode.workspace.workspaceFolders ?? [];
  const candidates = [
    ...roots.map((r) => vscode.Uri.joinPath(r.uri, filePath)),
    vscode.Uri.file(filePath),
  ];
  for (const uri of candidates) {
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      const pos = new vscode.Position(Math.max(0, line - 1), 0);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      editor.selection = new vscode.Selection(pos, pos);
      return;
    } catch {
      // try the next candidate
    }
  }
  void vscode.window.showWarningMessage(`Impact Graph: could not open ${filePath}`);
}

/**
 * Serve the built web bundle inside the webview: take web/dist/index.html and
 * rewrite asset URLs through asWebviewUri (§8.1). Same bundle as the browser.
 */
function buildHtml(context: vscode.ExtensionContext, webview: vscode.Webview): string {
  const webRoot = vscode.Uri.joinPath(context.extensionUri, "dist", "web");
  const html = readFileSync(join(context.extensionUri.fsPath, "dist", "web", "index.html"), "utf8");
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `connect-src ws: wss: http: https:`, // bolt-over-websocket to Neo4j
  ].join("; ");

  return html
    .replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`,
    )
    .replace(/(src|href)="\/([^"]+)"/g, (_m, attr, path) => {
      const uri = webview.asWebviewUri(vscode.Uri.joinPath(webRoot, path));
      return `${attr}="${uri}"`;
    });
}

export function deactivate(): void {
  panel?.dispose();
}
