import type { CallGraph, FunctionAttributes } from "./model.js";
import { createCallGraph } from "./model.js";
import { extractEgoNetwork, type EgoNetwork } from "./focus/ego.js";

/** A subgraph payload: nodes with attributes plus caller→callee edges. */
export interface Subgraph {
  nodes: Array<{ id: string; attrs: FunctionAttributes }>;
  edges: Array<{ id: string; source: string; target: string; crossRepo: boolean }>;
}

export interface EgoResult {
  subgraph: Subgraph;
  ego: EgoNetwork;
}

/**
 * Where graph data comes from. The in-memory implementation backs M0/M1 demos
 * and tests; the Neo4j implementation (neo4j/source.ts) is the real thing.
 * The UI only ever talks to this interface.
 */
export interface GraphSource {
  /** Entire graph — only for small datasets / the overview. */
  getAll(): Promise<Subgraph>;
  /** Ego-network around a focus node, depth-bounded both ways. */
  getEgo(focus: string, kUp: number, kDown: number): Promise<EgoResult>;
  /** One extra hop from a frontier node (the "+N more" expansion). */
  expand(node: string, direction: "up" | "down"): Promise<Subgraph>;
}

/** Build a renderable CallGraph from a subgraph payload (idempotent merge). */
export function mergeIntoGraph(graph: CallGraph, sub: Subgraph): void {
  for (const { id, attrs } of sub.nodes) {
    if (!graph.hasNode(id)) graph.addNode(id, { ...attrs });
  }
  for (const e of sub.edges) {
    if (!graph.hasEdge(e.id) && graph.hasNode(e.source) && graph.hasNode(e.target)) {
      graph.addEdgeWithKey(e.id, e.source, e.target, { kind: "call", crossRepo: e.crossRepo });
    }
  }
}

export class InMemorySource implements GraphSource {
  constructor(private graph: CallGraph) {}

  async getAll(): Promise<Subgraph> {
    const nodes: Subgraph["nodes"] = [];
    const edges: Subgraph["edges"] = [];
    this.graph.forEachNode((id, attrs) => nodes.push({ id, attrs: { ...attrs } }));
    this.graph.forEachEdge((id, attrs, source, target) =>
      edges.push({ id, source, target, crossRepo: attrs.crossRepo }),
    );
    return { nodes, edges };
  }

  async getEgo(focus: string, kUp: number, kDown: number): Promise<EgoResult> {
    const ego = extractEgoNetwork(this.graph, focus, kUp, kDown);
    const nodes: Subgraph["nodes"] = [];
    for (const id of ego.layers.keys()) {
      nodes.push({ id, attrs: { ...this.graph.getNodeAttributes(id) } });
    }
    return { subgraph: { nodes, edges: ego.edges }, ego };
  }

  async expand(node: string, direction: "up" | "down"): Promise<Subgraph> {
    const nodes: Subgraph["nodes"] = [];
    const edges: Subgraph["edges"] = [];
    const visit = (neighbor: string) => {
      nodes.push({ id: neighbor, attrs: { ...this.graph.getNodeAttributes(neighbor) } });
    };
    if (direction === "up") this.graph.forEachInNeighbor(node, visit);
    else this.graph.forEachOutNeighbor(node, visit);
    const ids = new Set([node, ...nodes.map((n) => n.id)]);
    for (const id of ids) {
      this.graph.forEachOutEdge(id, (edge, attrs, source, target) => {
        if (ids.has(source) && ids.has(target)) {
          edges.push({ id: edge, source, target, crossRepo: attrs.crossRepo });
        }
      });
    }
    return { nodes, edges };
  }
}

/** Rebuild an EgoNetwork client-side from an accumulated graph (after expand). */
export function egoFromSubgraph(sub: Subgraph, focus: string, kUp: number, kDown: number): EgoNetwork {
  const graph = createCallGraph();
  mergeIntoGraph(graph, sub);
  return extractEgoNetwork(graph, focus, kUp, kDown);
}
