"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/extension.ts
var extension_exports = {};
__export(extension_exports, {
  activate: () => activate,
  deactivate: () => deactivate
});
module.exports = __toCommonJS(extension_exports);
var vscode = __toESM(require("vscode"));
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var panel;
var webviewReady = false;
var pendingFocus;
var lastEditor;
function activate(context) {
  lastEditor = vscode.window.activeTextEditor;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e) lastEditor = e;
    })
  );
  if (context.extensionMode === vscode.ExtensionMode.Development) {
    openPanel(context);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("impactGraph.show", () => openPanel(context)),
    vscode.commands.registerCommand("impactGraph.showImpactOfCurrentFunction", () => {
      const name = wordUnderCursor();
      if (!name) {
        void vscode.window.showInformationMessage(
          "Impact Graph: put the cursor on a function name in an editor first."
        );
        return;
      }
      openPanel(context);
      if (webviewReady) {
        void panel?.webview.postMessage({ type: "focusByName", name });
      } else {
        pendingFocus = name;
      }
    })
  );
}
function wordUnderCursor() {
  const editor = vscode.window.activeTextEditor ?? lastEditor;
  if (!editor) return void 0;
  const range = editor.document.getWordRangeAtPosition(editor.selection.active);
  return range ? editor.document.getText(range) : void 0;
}
function openPanel(context) {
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
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist", "web")]
    }
  );
  panel.onDidDispose(
    () => {
      panel = void 0;
      webviewReady = false;
    },
    null,
    context.subscriptions
  );
  panel.webview.onDidReceiveMessage(
    async (msg) => {
      if (msg?.type === "ready") {
        webviewReady = true;
        if (pendingFocus) {
          void panel?.webview.postMessage({ type: "focusByName", name: pendingFocus });
          pendingFocus = void 0;
        }
        return;
      }
      if (msg?.type === "openFile" && typeof msg.filePath === "string") {
        await revealInEditor(msg.filePath, Number(msg.line) || 1);
      }
    },
    null,
    context.subscriptions
  );
  panel.webview.html = buildHtml(context, panel.webview);
}
async function revealInEditor(filePath, line) {
  const roots = vscode.workspace.workspaceFolders ?? [];
  const candidates = [
    ...roots.map((r) => vscode.Uri.joinPath(r.uri, filePath)),
    vscode.Uri.file(filePath)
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
    }
  }
  void vscode.window.showWarningMessage(`Impact Graph: could not open ${filePath}`);
}
function buildHtml(context, webview) {
  const webRoot = vscode.Uri.joinPath(context.extensionUri, "dist", "web");
  const html = (0, import_node_fs.readFileSync)((0, import_node_path.join)(context.extensionUri.fsPath, "dist", "web", "index.html"), "utf8");
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `connect-src ws: wss: http: https:`
    // bolt-over-websocket to Neo4j
  ].join("; ");
  return html.replace(
    "<head>",
    `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`
  ).replace(/(src|href)="\/([^"]+)"/g, (_m, attr, path) => {
    const uri = webview.asWebviewUri(vscode.Uri.joinPath(webRoot, path));
    return `${attr}="${uri}"`;
  });
}
function deactivate() {
  panel?.dispose();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  deactivate
});
