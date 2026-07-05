import pagerank from "graphology-metrics/centrality/pagerank";
import type { CallGraph } from "./model.js";

/**
 * PageRank over caller→callee edges: every call site "votes" for its callee,
 * so widely-depended-on utilities rank highest — the ones riskiest to touch
 * (§7.4). Stored normalized to 0..1 in each node's `rank` attribute.
 */
export function rankNodes(graph: CallGraph): void {
  if (graph.order === 0) return;
  const ranks = pagerank(graph, { getEdgeWeight: null });
  let max = 0;
  for (const v of Object.values(ranks)) max = Math.max(max, v);
  graph.updateEachNodeAttributes((_n, attrs) => ({
    ...attrs,
    rank: max > 0 ? ranks[_n] / max : 0,
  }));
}
