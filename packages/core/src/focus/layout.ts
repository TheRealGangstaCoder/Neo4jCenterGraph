import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkNode } from "elkjs/lib/elk-api.js";
import type { EgoNetwork } from "./ego.js";

export interface FocusLayoutResult {
  /** node id → center position in world coords; focus node at (0,0) */
  positions: Map<string, { x: number; y: number }>;
  /** edge id → polyline points (world coords, source→target) for orthogonal routing */
  routes: Map<string, Array<{ x: number; y: number }>>;
}

const elk = new ELK();

/**
 * Layered (Sugiyama) layout of the ego-network via ELK, with the signed layer
 * axis enforced through ELK partitioning: each BFS layer becomes an ordered
 * partition, so callers always land left of the focus and callees right,
 * regardless of what a free layering would do (§6.3). The result is translated
 * so the focus node's center sits at the origin.
 */
export async function layoutFocus(
  ego: EgoNetwork,
  nodeWidth: number,
  nodeHeight: number,
): Promise<FocusLayoutResult> {
  const minLayer = Math.min(...ego.layers.values());

  const elkGraph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.partitioning.activate": "true",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.layered.spacing.nodeNodeBetweenLayers": "90",
      "elk.spacing.nodeNode": "28",
      "elk.layered.spacing.edgeNodeBetweenLayers": "24",
    },
    children: [...ego.layers.entries()].map(([id, layer]) => ({
      id,
      width: nodeWidth,
      height: nodeHeight,
      layoutOptions: {
        // partitions must be non-negative and are ordered along the direction
        "elk.partitioning.partition": String(layer - minLayer),
      },
    })),
    edges: ego.edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  };

  const laid = await elk.layout(elkGraph);

  // Translate so the focus node's center is the origin
  const focusChild = laid.children!.find((c) => c.id === ego.focus)!;
  const dx = focusChild.x! + nodeWidth / 2;
  const dy = focusChild.y! + nodeHeight / 2;

  const positions = new Map<string, { x: number; y: number }>();
  for (const child of laid.children!) {
    positions.set(child.id, {
      x: child.x! + nodeWidth / 2 - dx,
      y: child.y! + nodeHeight / 2 - dy,
    });
  }

  const routes = new Map<string, Array<{ x: number; y: number }>>();
  for (const edge of laid.edges ?? []) {
    const section = edge.sections?.[0];
    if (!section) continue;
    const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint];
    routes.set(
      edge.id,
      points.map((p) => ({ x: p.x - dx, y: p.y - dy })),
    );
  }

  return { positions, routes };
}
