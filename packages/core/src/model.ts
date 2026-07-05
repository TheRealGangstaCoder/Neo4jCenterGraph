import { MultiDirectedGraph } from "graphology";

/** Attributes stored on every function node — mirrors the Neo4j schema (§7.2). */
export interface FunctionAttributes {
  /** Display name, e.g. "getUser" */
  name: string;
  /** Repository the function is defined in — drives node color */
  repo: string;
  filePath: string;
  line: number;
  language: string;
  /** Assigned by layout; world coordinates */
  x?: number;
  y?: number;
  /** PageRank over CALLS edges, normalized 0..1 — drives overview dot size */
  rank?: number;
}

/** Attributes on a CALLS edge. */
export interface CallAttributes {
  kind: "call" | "http" | "event" | "db";
  /** True when caller and callee live in different repos — the interesting edges */
  crossRepo: boolean;
}

/** The core in-memory model: a directed multigraph of Function -CALLS-> Function. */
export type CallGraph = MultiDirectedGraph<FunctionAttributes, CallAttributes>;

export function createCallGraph(): CallGraph {
  return new MultiDirectedGraph<FunctionAttributes, CallAttributes>({
    allowSelfLoops: true,
  });
}
