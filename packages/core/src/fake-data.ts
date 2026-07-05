import { createCallGraph, type CallGraph } from "./model.js";

/**
 * Deterministic fake multi-repo call graph for M0/M1 demos.
 * Shaped like a real system: entry points fan out through services into shared
 * utilities, so focus mode has meaningful upstream/downstream structure.
 */
export function generateFakeCallGraph(nodeCount = 50, seed = 42): CallGraph {
  const graph = createCallGraph();
  const rand = mulberry32(seed);

  const repos = ["web-app", "api-gateway", "billing-svc", "shared-lib"];
  const verbs = ["get", "create", "update", "delete", "validate", "fetch", "render", "parse", "sync", "handle"];
  const nouns = ["User", "Order", "Invoice", "Session", "Cart", "Payment", "Token", "Config", "Event", "Report"];

  for (let i = 0; i < nodeCount; i++) {
    // Distribute across repos; skew shared-lib toward the tail so it collects fan-in
    const repo = repos[Math.min(Math.floor((i / nodeCount) * repos.length), repos.length - 1)];
    const name = `${verbs[Math.floor(rand() * verbs.length)]}${nouns[Math.floor(rand() * nouns.length)]}${i}`;
    graph.addNode(`fn-${i}`, {
      name,
      repo,
      filePath: `src/${repo}/${name}.ts`,
      line: 1 + Math.floor(rand() * 400),
      language: "typescript",
    });
  }

  // Edges flow mostly "forward" (lower index calls higher index) so the graph
  // is roughly layered like real call graphs; a few back-edges add cycles.
  const nodes = graph.nodes();
  for (let i = 0; i < nodeCount; i++) {
    const fanOut = 1 + Math.floor(rand() * 3);
    for (let j = 0; j < fanOut; j++) {
      const span = 1 + Math.floor(rand() * (nodeCount / 4));
      const target = rand() < 0.06 ? Math.max(0, i - span) : Math.min(nodeCount - 1, i + span);
      if (target === i) continue;
      const source = nodes[i];
      const dest = nodes[target];
      const crossRepo = graph.getNodeAttribute(source, "repo") !== graph.getNodeAttribute(dest, "repo");
      graph.addEdge(source, dest, { kind: "call", crossRepo });
    }
  }

  return graph;
}

/** Small deterministic PRNG so demos are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
