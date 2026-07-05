# GOAL: Ship a focus-mode code-impact graph (yFiles-like)

## Objective
Build a locally-run graph visualization for **cross-repo code impact analysis** whose
signature feature is **focus mode**: selecting a function centers it, lays its callers out
to the **left** and its callees to the **right**, in layers by call distance, animated on
each selection. It runs in both a **browser app** and a **VSCode extension webview**, backed
by **Neo4j**.

## Source of truth
`docs/yfiles-clone-research-and-plan.md` governs every technical decision. Read it in full
first. If you deviate, state why.

## Definition of done
- A user can point the tool at ≥2 real repos, ingest them, and explore real cross-repo impact.
- Clicking any function recomputes and **animates** to callers-left / callees-right in <500ms
  for a bounded ego-network.
- Upstream (blast radius) and downstream both work, driven live from Neo4j.
- The same `core` runs unchanged in the browser app and inside VSCode, where clicking a node
  opens the file at its line.

## Guardrails (architecture is non-negotiable)
- Monorepo (pnpm): `packages/core` (host-agnostic: model, focus-layout, Neo4j client, render
  abstraction) + thin `packages/web` and `packages/vscode` shells.
- **Reuse below the waterline, build above it:** graphology (model), elkjs (`direction: RIGHT`,
  focus pinned center, orthogonal edges), PixiJS/SVG (render), tree-sitter→SCIP (ingestion),
  Neo4j (store, directional variable-length Cypher). **Do not** hand-roll Sugiyama, a WebGL
  renderer, or a graph data structure.
- Your two differentiators are the **focus-mode controller** and the **cross-repo boundary
  extraction** — invest there; treat everything else as glue.

## Milestones (each independently demoable — verify it runs, then check in before the next)
- **M0 Foundations** — monorepo scaffold, graphology model, pan/zoom canvas, 50 fake nodes.
- **M1 Focus mode MVP** *(the differentiator, build early)* — BFS ego-network, signed-layer
  elkjs layout, click-to-focus animated morph, orthogonal edges, repo-colored nodes.
- **M2 Neo4j** — schema §7.2, upstream/downstream/blast-radius Cypher §7.3, lazy "+N more"
  expansion with depth + direction filters.
- **M3 Ingestion** — tree-sitter for one language → CALLS edges → Neo4j; git-diff impact; one
  cross-boundary framework rule (e.g. HTTP client↔route).
- **M4 VSCode** — webview wrapping `core`, theme integration, `postMessage` bridge,
  node→open-file-at-line, "Show impact of current function" command.
- **M5 Overview + polish** — PixiJS "galaxy" mode with LOD, PageRank node sizing, SCIP, perf.

## Constraints (from §11)
Bound traversal depth (2–3 hops default); summarize high fan-in as "+N more" chips; handle
recursion/cycles explicitly; index `Function.id` and cache ego-networks; test WebGL in the
VSCode webview early with an SVG fallback; resist scope creep toward cloning all of yFiles.

## First action
Confirm toolchain (pnpm? Node version? Neo4j via Docker or existing? primary ingestion
language for M3), then scaffold the monorepo and deliver the **M0** demo.
