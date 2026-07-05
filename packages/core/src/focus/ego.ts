import type { CallGraph } from "../model.js";

export interface EgoNetwork {
  focus: string;
  /** node id → signed layer: negative = upstream (callers), positive = downstream (callees) */
  layers: Map<string, number>;
  /** edges within the ego-network, in true caller→callee direction */
  edges: Array<{ id: string; source: string; target: string; crossRepo: boolean }>;
  /** nodes reachable both upstream and downstream (recursion/cycles) — pinned to nearest side */
  recursive: Set<string>;
  /** per-frontier-node count of neighbors cut off by the depth limit ("+N more") */
  truncated: Map<string, { up: number; down: number }>;
}

/**
 * Extract the ego-network around a focus node: BFS along reversed CALLS edges
 * (callers, negative layers) and forward CALLS edges (callees, positive layers).
 * A node reachable both ways is pinned to the side where it's nearest
 * (tie → downstream) and flagged recursive (§6.4).
 */
export function extractEgoNetwork(
  graph: CallGraph,
  focus: string,
  kUp = 2,
  kDown = 2,
): EgoNetwork {
  const upDist = bfs(graph, focus, "in", kUp);
  const downDist = bfs(graph, focus, "out", kDown);

  const layers = new Map<string, number>([[focus, 0]]);
  const recursive = new Set<string>();

  for (const [node, d] of downDist) {
    if (node !== focus) layers.set(node, d);
  }
  for (const [node, d] of upDist) {
    if (node === focus) continue;
    const down = downDist.get(node);
    if (down !== undefined) {
      recursive.add(node);
      if (d < down) layers.set(node, -d); // nearer upstream wins; tie keeps downstream
    } else {
      layers.set(node, -d);
    }
  }

  // Keep only edges whose both endpoints are in the ego-network
  const edges: EgoNetwork["edges"] = [];
  const seen = new Set<string>();
  for (const node of layers.keys()) {
    graph.forEachOutEdge(node, (edge, attrs, source, target) => {
      if (layers.has(target) && !seen.has(edge)) {
        seen.add(edge);
        edges.push({ id: edge, source, target, crossRepo: attrs.crossRepo });
      }
    });
  }

  // Count what the depth limit cut off at each frontier node, per direction
  const truncated = new Map<string, { up: number; down: number }>();
  for (const [node, layer] of layers) {
    let up = 0;
    let down = 0;
    if (layer <= -kUp) {
      graph.forEachInNeighbor(node, (n) => {
        if (!layers.has(n)) up++;
      });
    }
    if (layer >= kDown) {
      graph.forEachOutNeighbor(node, (n) => {
        if (!layers.has(n)) down++;
      });
    }
    if (up > 0 || down > 0) truncated.set(node, { up, down });
  }

  return { focus, layers, edges, recursive, truncated };
}

/** BFS distances from start along in- or out-edges, bounded by maxDepth. */
function bfs(
  graph: CallGraph,
  start: string,
  direction: "in" | "out",
  maxDepth: number,
): Map<string, number> {
  const dist = new Map<string, number>([[start, 0]]);
  let frontier = [start];
  for (let d = 1; d <= maxDepth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const node of frontier) {
      const visit = (neighbor: string) => {
        if (!dist.has(neighbor)) {
          dist.set(neighbor, d);
          next.push(neighbor);
        }
      };
      if (direction === "in") graph.forEachInNeighbor(node, visit);
      else graph.forEachOutNeighbor(node, visit);
    }
    frontier = next;
  }
  return dist;
}
