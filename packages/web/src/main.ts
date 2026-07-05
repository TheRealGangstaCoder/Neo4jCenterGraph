import {
  createCallGraph,
  generateFakeCallGraph,
  layoutFocus,
  colorForRepo,
  mergeIntoGraph,
  InMemorySource,
  Neo4jSource,
  rankNodes,
  type CallGraph,
  type GraphSource,
  type EgoNetwork,
} from "@impact/core";
import forceAtlas2 from "graphology-layout-forceatlas2";
import { circular } from "graphology-layout";
import { GraphRenderer, NODE_WIDTH, NODE_HEIGHT } from "./renderer.js";
import { createHostBridge } from "./host.js";

/**
 * Galaxy overview placement: circular seed + ForceAtlas2, so clusters and
 * cross-repo structure become visible (§ M5). Nodes that already have
 * coordinates keep them as the starting point; new ones get seeded.
 */
function placeGalaxy(graph: CallGraph, iterations = 300): void {
  const missing: string[] = [];
  graph.forEachNode((n, attrs) => {
    if (attrs.x === undefined || Number.isNaN(attrs.x)) missing.push(n);
  });
  if (missing.length === graph.order) {
    circular.assign(graph, { scale: 1200 });
  } else {
    for (const n of missing) {
      graph.setNodeAttribute(n, "x", (Math.random() - 0.5) * 400);
      graph.setNodeAttribute(n, "y", (Math.random() - 0.5) * 400);
    }
  }
  const settings = forceAtlas2.inferSettings(graph);
  forceAtlas2.assign(graph, { iterations, settings: { ...settings, scalingRatio: 40 } });
}

function buildLegend(graph: CallGraph): void {
  const legend = document.getElementById("legend")!;
  legend.querySelectorAll(".row").forEach((r) => r.remove());
  const repos = new Set<string>();
  graph.forEachNode((_n, attrs) => repos.add(attrs.repo));
  for (const repo of repos) {
    const row = document.createElement("div");
    row.className = "row";
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = colorForRepo(repo, "dark");
    row.append(swatch, document.createTextNode(repo));
    legend.appendChild(row);
  }
}

/** Pick Neo4j when reachable; fall back to the in-memory fake graph. */
async function chooseSource(): Promise<{ source: GraphSource; label: string }> {
  const params = new URLSearchParams(location.search);
  if (params.get("source") !== "memory") {
    const uri = params.get("bolt") ?? "bolt://localhost:7687";
    const user = params.get("user") ?? "neo4j";
    const pass = params.get("pass") ?? "impactgraph";
    try {
      const neo = new Neo4jSource(uri, user, pass);
      const all = await neo.getAll();
      if (all.nodes.length > 0) return { source: neo, label: `neo4j @ ${uri}` };
      await neo.close();
      console.warn("[impact] Neo4j reachable but empty — run scripts/seed.mjs; using in-memory");
    } catch (err) {
      console.warn("[impact] Neo4j unavailable, using in-memory fake graph:", err);
    }
  }
  return { source: new InMemorySource(generateFakeCallGraph(50)), label: "in-memory" };
}

interface FocusState {
  node: string;
  ego: EgoNetwork;
  /** nodes revealed past the depth limit via "+N more", with their signed layer */
  extras: Map<string, number>;
  expanded: Set<string>;
}

async function main(): Promise<void> {
  const { source, label } = await chooseSource();
  const cache = createCallGraph();
  mergeIntoGraph(cache, await source.getAll());
  rankNodes(cache);
  placeGalaxy(cache);

  const renderer = new GraphRenderer();
  await renderer.init(document.getElementById("app")!);
  renderer.setGraph(cache);
  renderer.fit();
  buildLegend(cache);

  const hint = document.getElementById("hint")!;
  const kUpSel = document.getElementById("k-up") as HTMLSelectElement;
  const kDownSel = document.getElementById("k-down") as HTMLSelectElement;
  let focus: FocusState | null = null;
  let seq = 0;

  /** Layers + edges of the current focus view, extras included. */
  function egoView(state: FocusState): EgoNetwork {
    const layers = new Map(state.ego.layers);
    for (const [node, layer] of state.extras) {
      if (!layers.has(node)) layers.set(node, layer);
    }
    const edges: EgoNetwork["edges"] = [];
    const seen = new Set<string>();
    for (const node of layers.keys()) {
      cache.forEachOutEdge(node, (edge, attrs, src, dst) => {
        if (layers.has(dst) && !seen.has(edge)) {
          seen.add(edge);
          edges.push({ id: edge, source: src, target: dst, crossRepo: attrs.crossRepo });
        }
      });
    }
    const truncated = new Map(state.ego.truncated);
    for (const node of state.expanded) truncated.delete(node);
    return { ...state.ego, layers, edges, truncated };
  }

  async function showFocus(state: FocusState, mySeq: number): Promise<void> {
    const view = egoView(state);
    const layout = await layoutFocus(view, NODE_WIDTH, NODE_HEIGHT);
    if (mySeq !== seq) return;
    renderer.syncCards(cache);
    renderer.morphTo(layout.positions, layout.routes, view.edges, state.node);
    const chips: Array<{ node: string; count: number; direction: "up" | "down" }> = [];
    for (const [node, t] of view.truncated) {
      if (t.up > 0) chips.push({ node, count: t.up, direction: "up" });
      if (t.down > 0) chips.push({ node, count: t.down, direction: "down" });
    }
    renderer.setChips(chips, layout.positions);
    renderer.centerOn(0, 0, 1);

    const name = cache.getNodeAttribute(state.node, "name");
    const up = [...view.layers.values()].filter((l) => l < 0).length;
    const down = [...view.layers.values()].filter((l) => l > 0).length;
    let blast = "";
    if (source instanceof Neo4jSource) {
      const n = await source.blastRadius(state.node);
      if (mySeq === seq) blast = ` · blast radius ${n}`;
    }
    hint.textContent = `${name} — ${up} callers ← · → ${down} callees${blast} · Esc for overview`;
    console.log(`[impact] focus ${name}: ${up} up, ${down} down, ${view.edges.length} edges`);
  }

  async function focusOn(node: string): Promise<void> {
    const mySeq = ++seq;
    const kUp = Number(kUpSel.value);
    const kDown = Number(kDownSel.value);
    const result = await source.getEgo(node, kUp, kDown);
    if (mySeq !== seq) return;
    mergeIntoGraph(cache, result.subgraph);
    focus = { node, ego: result.ego, extras: new Map(), expanded: new Set() };
    await showFocus(focus, mySeq);
  }

  const host = createHostBridge();

  renderer.onNodeClick((node, mod) => {
    if (mod && host.isVsCode) {
      host.openFile(cache.getNodeAttribute(node, "filePath"), cache.getNodeAttribute(node, "line"));
      return;
    }
    void focusOn(node);
  });

  host.onFocusRequest((name) => {
    const match = cache.findNode((_id, attrs) => attrs.name === name);
    if (match) void focusOn(match);
    else hint.textContent = `No function named "${name}" in the graph`;
  });

  renderer.onChipClick(async (node, direction) => {
    if (!focus) return;
    const mySeq = ++seq;
    const sub = await source.expand(node, direction);
    if (mySeq !== seq || !focus) return;
    mergeIntoGraph(cache, sub);
    const base = focus.ego.layers.get(node) ?? focus.extras.get(node)!;
    const layer = direction === "up" ? base - 1 : base + 1;
    for (const { id } of sub.nodes) {
      if (id !== node && !focus.ego.layers.has(id) && !focus.extras.has(id)) {
        focus.extras.set(id, layer);
      }
    }
    focus.expanded.add(node);
    await showFocus(focus, mySeq);
  });

  const refocus = () => {
    if (focus) void focusOn(focus.node);
  };
  kUpSel.addEventListener("change", refocus);
  kDownSel.addEventListener("change", refocus);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && focus) {
      focus = null;
      seq++;
      rankNodes(cache);
      placeGalaxy(cache, 50); // cheap settle pass for any newly fetched nodes
      renderer.syncCards(cache);
      renderer.showOverview();
      renderer.fit();
      hint.textContent = "Click a function to focus — callers left, callees right";
    }
  });

  host.ready();
  document.getElementById("source-label")!.textContent = label;
  console.log(`[impact] M2 demo: ${cache.order} nodes, ${cache.size} edges, source: ${label}`);

  // e2e harness: lets headless tests drive focus and locate nodes on screen
  (window as unknown as Record<string, unknown>).__impact = {
    nodeScreenPos: (id: string) => renderer.nodeScreenPos(id),
    nodes: () => cache.nodes(),
    focused: () => focus?.node ?? null,
    sourceLabel: label,
  };
}

main();
