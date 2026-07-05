/**
 * Host bridge: when running inside a VSCode webview, `acquireVsCodeApi` exists
 * and messages flow both ways (§8.1). In a plain browser every call is a no-op,
 * so main.ts stays host-agnostic.
 */

interface VsCodeApi {
  postMessage(msg: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

export interface HostBridge {
  readonly isVsCode: boolean;
  /** Ask the host to open a source file at a line (Cmd/Ctrl-click on a node). */
  openFile(filePath: string, line: number): void;
  /** Host → app: focus the function with this name ("Show impact of current function"). */
  onFocusRequest(handler: (name: string) => void): void;
  /** Tell the host the app is booted — flushes any queued focus request. */
  ready(): void;
}

export function createHostBridge(): HostBridge {
  const vscode = window.acquireVsCodeApi?.();
  let focusHandler: ((name: string) => void) | null = null;

  if (vscode) {
    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (msg?.type === "focusByName" && typeof msg.name === "string") {
        focusHandler?.(msg.name);
      }
    });
    // theme integration: let VSCode's editor colors drive the page chrome
    document.body.classList.add("vscode-host");
  }

  return {
    isVsCode: Boolean(vscode),
    openFile(filePath, line) {
      vscode?.postMessage({ type: "openFile", filePath, line });
    },
    onFocusRequest(handler) {
      focusHandler = handler;
    },
    ready() {
      vscode?.postMessage({ type: "ready" });
    },
  };
}
