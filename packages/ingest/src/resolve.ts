import type { Extraction, FunctionEntry } from "./extract.js";

export interface ResolvedEdge {
  source: string;
  target: string;
  kind: "call" | "http";
  crossRepo: boolean;
}

/**
 * Resolve call sites to function entries across the whole corpus.
 * Naive name resolution with mis-wiring guards (tree-sitter alone cannot do
 * semantic resolution — SCIP upgrades this in M5):
 *   1. receiver text matches a known class → resolve within that class
 *   2. unique name+arity match in the corpus → link
 *   3. unique name match in the caller's own class → link
 *   4. ambiguous → skip (better a missing edge than a wrong one)
 * HTTP boundary: client verb+path ↔ controller action attribute route.
 */
/** Framework-ubiquitous names: arity match is meaningless, receiver match only. */
const UBIQUITOUS = new Set([
  "ToString", "Equals", "GetHashCode", "Dispose", "DisposeAsync", "Flush", "FlushAsync",
  "Close", "Write", "WriteLine", "Read", "GetEnumerator", "CompareTo", "Clone", "Emit",
  "Add", "Remove", "Clear", "Contains", "Insert", "Append", "TryGetValue", "TryAdd",
  "Push", "Pop", "Peek", "Invoke",
]);

export function resolveCalls(corpus: Extraction): ResolvedEdge[] {
  const byName = new Map<string, FunctionEntry[]>();
  const byId = new Map<string, FunctionEntry>();
  const routes = new Map<string, FunctionEntry[]>();

  for (const fn of corpus.functions) {
    byId.set(fn.id, fn);
    push(byName, fn.name, fn);
    if (fn.httpRoute) push(routes, `${fn.httpRoute.verb} ${fn.httpRoute.path}`, fn);
  }

  const edges: ResolvedEdge[] = [];
  const seen = new Set<string>();

  for (const call of corpus.calls) {
    const caller = byId.get(call.callerId);
    if (!caller) continue;

    // HTTP boundary edge (cross-repo by construction when repos differ)
    if (call.http) {
      const actions = routes.get(`${call.http.verb} ${call.http.path}`) ?? [];
      if (actions.length === 1) {
        addEdge(edges, seen, caller, actions[0], "http");
        continue;
      }
    }

    const candidates = byName.get(call.calleeName) ?? [];
    if (candidates.length === 0) continue; // external / framework call

    let target: FunctionEntry | undefined;
    if (call.receiver) {
      const inClass = candidates.filter((c) => c.className === call.receiver);
      if (inClass.length === 1) target = inClass[0];
    }
    if (!target && UBIQUITOUS.has(call.calleeName)) continue; // receiver match or nothing
    // Name-only resolution is same-repo only: a cross-repo edge needs a typed
    // receiver or the http rule — anything looser mis-wires constantly.
    if (!target) {
      const sameRepo = candidates.filter((c) => c.repo === caller.repo);
      const byArity = sameRepo.filter((c) => c.paramCount === call.argCount);
      if (byArity.length === 1) target = byArity[0];
      else if (sameRepo.length === 1) target = sameRepo[0];
      else {
        const own = sameRepo.filter((c) => c.className === caller.className);
        if (own.length === 1) target = own[0];
      }
    }
    if (!target || target.id === caller.id) continue;

    addEdge(edges, seen, caller, target, "call");
  }

  return edges;
}

function push<K>(map: Map<K, FunctionEntry[]>, key: K, fn: FunctionEntry): void {
  const list = map.get(key);
  if (list) list.push(fn);
  else map.set(key, [fn]);
}

function addEdge(
  edges: ResolvedEdge[],
  seen: Set<string>,
  from: FunctionEntry,
  to: FunctionEntry,
  kind: "call" | "http",
): void {
  const key = `${from.id}→${to.id}:${kind}`;
  if (seen.has(key)) return;
  seen.add(key);
  edges.push({ source: from.id, target: to.id, kind, crossRepo: from.repo !== to.repo });
}
