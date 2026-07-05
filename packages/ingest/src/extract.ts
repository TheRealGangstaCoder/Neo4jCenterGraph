import { Parser, Language, Query, type Node } from "web-tree-sitter";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";

export interface FunctionEntry {
  id: string;
  name: string;
  className: string;
  repo: string;
  /** relative to the project root so VSCode can open it workspace-relative */
  filePath: string;
  line: number;
  endLine: number;
  paramCount: number;
  /** ASP.NET route attribute, if this is a controller action */
  httpRoute?: { verb: string; path: string };
}

export interface CallEntry {
  callerId: string;
  calleeName: string;
  /** receiver text for Obj.Method(...) calls; helps disambiguation */
  receiver?: string;
  argCount: number;
  /** HTTP client call: verb + path literal (cross-boundary candidate) */
  http?: { verb: string; path: string };
}

export interface Extraction {
  functions: FunctionEntry[];
  calls: CallEntry[];
}

const HTTP_ATTRS: Record<string, string> = {
  HttpGet: "GET", HttpPost: "POST", HttpPut: "PUT", HttpDelete: "DELETE", HttpPatch: "PATCH",
};
const HTTP_CLIENT_METHODS: Record<string, string> = {
  GetAsync: "GET", GetStringAsync: "GET", GetFromJsonAsync: "GET",
  PostAsync: "POST", PostAsJsonAsync: "POST",
  PutAsync: "PUT", PutAsJsonAsync: "PUT",
  DeleteAsync: "DELETE", PatchAsync: "PATCH",
};

let language: Language | null = null;

async function csharp(): Promise<Language> {
  if (!language) {
    await Parser.init();
    const require = createRequire(import.meta.url);
    const wasm = require.resolve("tree-sitter-wasms/out/tree-sitter-c_sharp.wasm");
    language = await Language.load(wasm);
  }
  return language;
}

/** Extract functions + raw call sites from every .cs file under repoRoot. */
export async function extractRepo(repoRoot: string, repoName: string, projectRoot: string): Promise<Extraction> {
  const lang = await csharp();
  const parser = new Parser();
  parser.setLanguage(lang);

  const methodQuery = new Query(
    lang,
    `[
       (method_declaration name: (identifier) @name) @method
       (constructor_declaration name: (identifier) @name) @method
       (local_function_statement name: (identifier) @name) @method
     ]`,
  );
  const callQuery = new Query(
    lang,
    `[
       (invocation_expression function: (identifier) @callee) @call
       (invocation_expression function: (member_access_expression name: (identifier) @callee)) @call
     ]`,
  );

  const functions: FunctionEntry[] = [];
  const calls: CallEntry[] = [];

  for (const file of walk(repoRoot)) {
    const source = readFileSync(file, "utf8");
    const tree = parser.parse(source);
    if (!tree) continue;
    const filePath = relative(projectRoot, file);

    // methods in this file, ordered; used to attribute call sites to callers
    const methods: Array<{ entry: FunctionEntry; node: Node }> = [];
    for (const match of methodQuery.matches(tree.rootNode)) {
      const node = match.captures.find((c) => c.name === "method")!.node;
      const nameNode = match.captures.find((c) => c.name === "name")!.node;
      const className = enclosingTypeName(node);
      const paramCount = countParams(node);
      const entry: FunctionEntry = {
        id: `${repoName}:${filePath}:${nameNode.text}:${node.startPosition.row + 1}`,
        name: nameNode.text,
        className,
        repo: repoName,
        filePath,
        line: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
        paramCount,
        httpRoute: httpRouteOf(node),
      };
      functions.push(entry);
      methods.push({ entry, node });
    }

    for (const match of callQuery.matches(tree.rootNode)) {
      const callNode = match.captures.find((c) => c.name === "call")!.node;
      const calleeNode = match.captures.find((c) => c.name === "callee")!.node;
      const caller = innermostContaining(methods, callNode);
      if (!caller) continue; // top-level statements, field initializers

      const fn = callNode.childForFieldName("function");
      const receiver =
        fn?.type === "member_access_expression"
          ? fn.childForFieldName("expression")?.text
          : undefined;
      const argCount = callNode.childForFieldName("arguments")?.namedChildCount ?? 0;

      calls.push({
        callerId: caller.id,
        calleeName: calleeNode.text,
        receiver,
        argCount,
        http: httpClientCall(calleeNode.text, callNode),
      });
    }
    tree.delete();
  }

  return { functions, calls };
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || name === "bin" || name === "obj" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (name.endsWith(".cs")) yield full;
  }
}

function enclosingTypeName(node: Node): string {
  for (let n = node.parent; n; n = n.parent) {
    if (
      n.type === "class_declaration" ||
      n.type === "struct_declaration" ||
      n.type === "record_declaration" ||
      n.type === "interface_declaration"
    ) {
      return n.childForFieldName("name")?.text ?? "";
    }
  }
  return "";
}

function countParams(methodNode: Node): number {
  return methodNode.childForFieldName("parameters")?.namedChildCount ?? 0;
}

/** innermost method whose span contains the call site (handles local functions) */
function innermostContaining(
  methods: Array<{ entry: FunctionEntry; node: Node }>,
  call: Node,
): FunctionEntry | null {
  let best: { entry: FunctionEntry; node: Node } | null = null;
  for (const m of methods) {
    if (m.node.startIndex <= call.startIndex && call.endIndex <= m.node.endIndex) {
      if (!best || m.node.startIndex >= best.node.startIndex) best = m;
    }
  }
  return best?.entry ?? null;
}

/** [HttpGet("route")] / [Route("...")] on the method → controller action */
function httpRouteOf(methodNode: Node): { verb: string; path: string } | undefined {
  for (const child of methodNode.namedChildren) {
    if (child?.type !== "attribute_list") continue;
    for (const attr of child.namedChildren) {
      if (attr?.type !== "attribute") continue;
      const attrName = attr.childForFieldName("name")?.text ?? "";
      const verb = HTTP_ATTRS[attrName];
      if (!verb) continue;
      const literal = firstStringLiteral(attr);
      return { verb, path: normalizeRoute(literal ?? "") };
    }
  }
  return undefined;
}

/** client.GetAsync("/path") and friends → HTTP boundary candidate */
function httpClientCall(calleeName: string, callNode: Node): { verb: string; path: string } | undefined {
  const verb = HTTP_CLIENT_METHODS[calleeName];
  if (!verb) return undefined;
  const args = callNode.childForFieldName("arguments");
  const literal = args ? firstStringLiteral(args) : null;
  if (literal === null) return undefined;
  return { verb, path: normalizeRoute(literal) };
}

function firstStringLiteral(node: Node): string | null {
  if (node.type === "string_literal") {
    return node.text.replace(/^\$?"/, "").replace(/"$/, "");
  }
  if (node.type === "interpolated_string_expression") {
    // $"api/users/{id}" → api/users/{id}; normalizeRoute collapses {…} later
    return node.text.replace(/^\$@?"/, "").replace(/"$/, "");
  }
  for (const child of node.namedChildren) {
    if (!child) continue;
    const found = firstStringLiteral(child);
    if (found !== null) return found;
  }
  return null;
}

/** normalize "api/users/{id}" vs "/api/users/{userId}" to a comparable key */
function normalizeRoute(path: string): string {
  return path
    .toLowerCase()
    .replace(/^\//, "")
    .replace(/\{[^}]*\}/g, "{}")
    .replace(/\/$/, "");
}
