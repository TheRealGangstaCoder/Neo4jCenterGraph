---
name: "source-command-build-focus-graph"
description: "Build the focus-mode code-impact graph (yFiles-like) from the research plan"
---

# source-command-build-focus-graph

Use this skill when the user asks to run the migrated source command `build-focus-graph`.

## Command Template

# Goal: Build the focus-mode code-impact graph

You are building a locally-run, yFiles-like graph visualization for **cross-repo code
impact analysis**. The signature feature is **focus mode**: select a function and it
centers, with its callers laid out to the left and its callees to the right, in layers
by call distance. It must run in both a **browser app** and a **VSCode extension webview**,
backed by a **Neo4j** graph store.

## Source of truth

Read `docs/yfiles-clone-research-and-plan.md` in full before doing anything. It contains
the architecture rationale, the focus-mode algorithm (§6), the Neo4j schema and queries
(§7), the delivery model (§8), the phased roadmap (§9), and the build-vs-reuse decisions
(§10). **That document governs every technical decision here.** If you deviate from it,
say why.

## Non-negotiable architecture

- **Monorepo** (pnpm workspaces): `packages/core`, `packages/web`, `packages/vscode`.
- `core` is **framework- and host-agnostic**: data model, focus-layout controller, Neo4j
  query client, render abstraction. `web` and `vscode` are thin shells (see §8.2).
- **Reuse below the waterline, build above it** (§10):
  - Data model → **graphology**
  - Layered "focus" layout → **elkjs** (`direction: RIGHT`, focus node pinned center,
    upstream left / downstream right, orthogonal edge routing)
  - Rendering → thin layer over **PixiJS (WebGL2)** for the overview; SVG/Pixi is fine for
    focus mode (only ~20–200 nodes on screen)
  - Ingestion → **tree-sitter** first, **SCIP/LSIF** later
  - Store → **Neo4j**, queried with directional variable-length Cypher (§7.3)
- **The focus-mode controller and the cross-repo data model are the differentiators** —
  spend real care there; treat everything else as glue.

## How to work

Execute the roadmap in `docs/…§9` **phase by phase**. Each phase is independently demoable
and ends in a working demo — do not start the next phase until the current one runs.

- **Phase 0** — monorepo scaffold, graphology model, pan/zoom canvas, render 50 fake nodes.
- **Phase 1** — focus mode MVP: BFS ego-network, signed-layer elkjs layout, click-to-focus
  with animated morph, orthogonal edges, repo-colored nodes. *This is the differentiator —
  build it early and make it feel good.*
- **Phase 2** — Neo4j integration: schema (§7.2), directional upstream/downstream/blast-radius
  Cypher (§7.3), lazy "+N more" expansion with depth + direction filters.
- **Phase 3** — tree-sitter ingestion for one language → CALLS edges → Neo4j; git-diff impact;
  one cross-boundary framework rule (e.g. HTTP client↔route).
- **Phase 4** — VSCode extension: wrap `core` in a webview, theme integration, `postMessage`
  bridge, click-node-opens-file-at-line, "Show impact of current function" command.
- **Phase 5** — overview "galaxy" mode (PixiJS + LOD), PageRank node sizing, SCIP, perf.

At each phase:
1. State what you're about to build and the concrete demo that will prove it works.
2. Build it. Prefer the recommended libraries; do not hand-roll Sugiyama, a WebGL renderer,
   or a graph data structure (§10).
3. **Run it and verify the demo actually works** before declaring the phase done — drive the
   real behavior, don't just typecheck.
4. **Stop and check in with me** at each phase boundary before proceeding.

## Constraints & watch-outs (from §11)

- Bound traversal depth (default 2–3 hops); summarize high fan-in as "+N more" chips.
- Handle cycles/recursion explicitly (mutual caller/callee) — decide pin-nearest vs. duplicate.
- Test WebGL inside the VSCode webview early; keep an SVG fallback.
- Index `Function.id`; cache ego-networks; don't run unbounded `*` traversals.
- Resist scope creep toward "clone all of yFiles." Focus mode over ego-networks means the full
  hairball renderer is never on the critical path.

## Start now

Begin with **Phase 0**. First confirm the toolchain assumptions with me (pnpm available?
Node version? Neo4j to run via Docker or an existing instance? primary ingestion language for
Phase 3?), then scaffold the monorepo and deliver the Phase 0 demo.
