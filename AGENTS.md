# Impact Graph — focus-mode code impact visualization

Plan/source of truth: `docs/yfiles-clone-research-and-plan.md` (architecture §-refs) and
`docs/build-focus-graph.goal.md` (milestones M0–M5).

## Layout

pnpm monorepo: `packages/core` (host-agnostic: graphology model, ego/elkjs focus layout,
GraphSource abstraction, Neo4j source), `packages/web` (Vite + PixiJS renderer),
`packages/vscode` (extension shell wrapping the built web bundle).

## Running

- Web: `pnpm dev` → http://localhost:5173. Auto-connects to Neo4j at
  `bolt://localhost:7687` (neo4j/impactgraph); falls back to the in-memory fake graph.
  Force fallback with `?source=memory`; override with `?bolt=…&user=…&pass=…`.
- Neo4j: Docker container `impact-neo4j` (`docker start impact-neo4j` if stopped;
  created via `docker run -d --name impact-neo4j -p 7474:7474 -p 7687:7687 -e NEO4J_AUTH=neo4j/impactgraph neo4j:5`).
- Seed: `cd packages/core && pnpm exec tsx scripts/seed.mjs` (plain `node` fails: the
  `.js`-suffixed TS imports need tsx).
- Extension: `cd packages/vscode && pnpm build` then
  `code --new-window --extensionDevelopmentPath="$PWD/packages/vscode" "$PWD"`.
  Dev mode auto-opens the panel.
- Typecheck: `pnpm -r typecheck`.
- Ingest real C# repos: `cd packages/ingest && pnpm exec tsx src/cli.ts ingest ../../demo-repos/serilog/src/Serilog ../../demo-repos/serilog-sinks-file/src/Serilog.Sinks.File ../../demo-repos/mini-api ../../demo-repos/mini-client` (wipes + reloads Neo4j).
- Diff impact: `pnpm exec tsx src/cli.ts diff <repoPath> [baseRef]` — changed functions + blast radius.
  Caveat: function ids embed start lines; re-ingest after commits that shift lines.
- Resolution policy (packages/ingest/src/resolve.ts): name-only matching never crosses repo
  boundaries — cross-repo edges require a receiver-class match or the HTTP route rule;
  ubiquitous names (ToString/Add/…) require receiver match. Keep it that way: a missing
  edge is better than a wrong one.

## E2E verification pattern

No chromium-cli on this machine; use Playwright with the installed Edge:
`chromium.launch({ channel: 'msedge', headless: true })` (playwright is installed in
`/tmp/node_modules`, run scripts with `NODE_PATH=/tmp/node_modules`). The app exposes
`window.__impact` (nodeScreenPos/nodes/focused/sourceLabel) as the e2e harness — drive
clicks at real screen coords, don't call internals.

## Hard-won constraints

- Pixi v8 in a VSCode webview requires `import "pixi.js/unsafe-eval"` **before** any
  other pixi import (webview CSP forbids eval) — don't remove it from renderer.ts.
- graphology: multigraphs need `MultiDirectedGraph`; `DirectedGraph` + `multi: true` throws.
- ELK signed-layer axis is enforced with `elk.partitioning.*` (partition = BFS layer,
  shifted non-negative); Cypher path quantifier bounds cannot be parameters (validated
  interpolation in `neo4j/source.ts`).
- Repo colors are a validated CVD-safe categorical palette (`core/src/colors.ts`) —
  keep slot order, don't add hues; identity must never be color-alone (labels + legend).
