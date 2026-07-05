// Bundle the extension host (CJS, vscode external) and copy the web bundle in.
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

await build({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode"],
  outfile: "dist/extension.cjs",
});

mkdirSync("dist/web", { recursive: true });
cpSync("../web/dist", "dist/web", { recursive: true });
console.log("built dist/extension.cjs + dist/web");
