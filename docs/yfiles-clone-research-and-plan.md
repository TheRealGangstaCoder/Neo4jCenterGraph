# Building a Focus-Mode Code Impact Graph: How yFiles Works and How to Recreate It

**A research report and implementation plan**

- **Author:** Prepared for ashraf@moollan.net
- **Date:** 2026-07-04
- **Audience:** You (the builder) — technical, hands-on
- **Purpose:** Understand how yFiles works internally, decide what to reuse vs. build, and produce a concrete phased plan for a locally-run graph visualization that renders in both a **browser** and a **VSCode extension webview**, backed by a **Neo4j-style graph database**, with a signature **focus mode** (selected node centered, callers left / callees right).
- **Output format:** Markdown report + build plan (this document)

---

## 1. Executive Summary

yFiles is not one thing — it is three cleanly separated subsystems glued together: a **graph data model**, a **layout/analysis engine** that computes coordinates without ever drawing anything, and a **rendering engine** that draws the result using SVG, HTML Canvas, and WebGL2 simultaneously with viewport virtualization and level-of-detail switching.[^1][^2] The single most important architectural lesson for your clone is this separation of concerns: **layout is pure math over a graph and can run headless (even in Node.js); rendering is a swappable layer.**[^1]

You do **not** need to reimplement yFiles from scratch. The commercially hard parts — a mature Sugiyama-style hierarchical layout, orthogonal edge routing, and a batched WebGL renderer — already exist as high-quality open-source components (`elkjs`/ELK for layout, PixiJS or Sigma.js for WebGL rendering, `graphology` for the data model).[^3][^4][^5][^6] Your differentiated value is **not** in re-deriving these; it is in **(a)** the cross-repo code-impact data pipeline into Neo4j and **(b)** the **focus mode**, which is a novel product idea but a well-understood algorithm: it is a *layered (Sugiyama) layout applied to the ego-network of a selected node*, with upstream nodes forced to the left and downstream nodes forced to the right.[^7][^8]

**Recommended stack:** TypeScript + `graphology` (data model) + a thin custom scene/viewport layer over **PixiJS (WebGL2)** for rendering, **`elkjs`** for the layered "focus" layout, **Neo4j** as the graph store queried via directional variable-length Cypher paths, and **tree-sitter + SCIP/LSIF** for the cross-repo static-analysis ingestion. The same web bundle runs in the browser and inside a VSCode webview panel.[^9][^10]

**Effort estimate:** A credible MVP (focus mode, one language, Neo4j-backed, browser + VSCode) is roughly **8–12 weeks** for one focused engineer; a polished tool with multi-language ingestion, animations, and level-of-detail is a **4–6 month** effort. The build plan in §9 phases this.

---

## 2. Report Spec

| Field | Value |
|---|---|
| Audience | Solo builder / small team, strong technical background |
| Purpose | Decide build-vs-reuse; produce phased plan for a yFiles-like tool with focus mode |
| Scope | Rendering engine, layout engine, data model, focus-mode algorithm, code-graph ingestion, Neo4j integration, browser + VSCode delivery |
| Time range | Current tooling as of mid-2026 |
| Output | Markdown research report + build plan |
| Must-include | yFiles architecture, focus-mode design, Neo4j impact queries, VSCode webview constraints |
| Tone | Direct, technical, decision-oriented |

---

## 3. How yFiles Works (Architecture Deep Dive)

yFiles for HTML is the relevant product family (there are also WPF/.NET and JavaFX variants, but since you target the browser and a VSCode webview — both Chromium — the HTML SDK is the correct reference model).[^1][^2]

### 3.1 The three-layer architecture

```
┌─────────────────────────────────────────────────────────────┐
│  GRAPH MODEL           IGraph: nodes, edges, ports, labels,   │
│  (pure data)           groups, bends, arbitrary tags          │
├─────────────────────────────────────────────────────────────┤
│  LAYOUT + ANALYSIS     Hierarchical / Organic / Orthogonal /  │
│  (pure math, headless) Tree / Radial + edge routers +         │
│                        graph algorithms. NO rendering.        │
├─────────────────────────────────────────────────────────────┤
│  RENDERING             GraphModelManager → SVG + Canvas +     │
│  (swappable)           WebGL2, viewport virtualization, LOD   │
└─────────────────────────────────────────────────────────────┘
```

The critical property: **the layout engine operates independently of the rendering technology and can run without any rendering at all** — yFiles can run in a Node.js process purely to calculate layouts and run graph algorithms.[^1] This is what you should copy first.

### 3.2 The rendering engine

yFiles is unusual in supporting **SVG, WebGL 1, WebGL 2, and HTML5 Canvas at the same time in the same diagram**, and lets you combine them.[^1] The design rationale is a set of trade-offs you will face too:

- **SVG + CSS** — high-fidelity visuals, animations, transitions, precise interaction/hit-testing. Best for detailed views and applications that need exact user interaction.[^1]
- **WebGL/WebGL2** — GPU-batched rendering of many similar items; needed for "hairball" graphs (yWorks cites **from ~1,000 nodes upward, often only for substantially larger graphs**). The downside: a limited style set and **no label styles**, because text rendering in WebGL is very expensive.[^1]

Rendering is coordinated by a **`GraphModelManager`** abstraction; there is an alternative **`WebGL2GraphModelManager`** that renders and animates nodes/edges/labels on the GPU for very large graphs at high frame rates, and can switch **fast and mostly seamlessly** between WebGL and SVG modes.[^1][^11] Two techniques make this scale:

1. **Viewport virtualization** — visualizations are removed when an item leaves the viewport and re-created when it re-enters.[^1]
2. **Level-of-detail (LOD)** — at intermediate/overview zoom levels, items are drawn with simpler styles and **without labels**; decorator classes let you assign a different style per rendering mode.[^1] The public "Large Graphs" and "Rendering Optimizations" demos showcase automatic WebGL↔SVG switching by zoom level.[^1]

In **yFiles v3**, SVG and WebGL modes were unified so they can use the **same styles**, making mode-switching effortless.[^12]

### 3.3 The layout & analysis engine

yFiles ships a comprehensive catalog of automatic layouts, each optimizing different criteria.[^13][^14] The ones relevant to a call/impact graph:

| Layout | What it does | Relevance to you |
|---|---|---|
| **Hierarchical** (layered/Sugiyama) | Distributes nodes into layers so most edges point one direction; orders within layers to minimize crossings; edges routed orthogonal, polyline, or octilinear. Explicitly cited for **call-graph visualization**.[^13][^15] | **This is your focus-mode layout.** The whole thing. |
| **Organic** (force-directed) | Physics model: nodes repel, edges act as springs; reveals clusters/symmetry.[^13] | Good for the "everything" overview mode / whole-repo galaxy view. |
| **Orthogonal** | Grid-aligned, minimal crossings/bends; great for class hierarchies and flows.[^13][^16] | Optional alternate view. |
| **Tree / Radial tree** | Pure hierarchies; handle large graphs well.[^1] | Good for pure dependency trees. |
| **Edge routing (post-process)** | Orthogonal/octilinear/curved/bus routing applied as a **post-processing stage** on top of any layout.[^14] | Copy this idea: layout places nodes, a separate router draws edges. |

**Key insight:** yFiles treats edge routing as a **separable post-processing stage** — you can place nodes with one algorithm and route edges with another.[^14] This modularity is worth mirroring.

The layered/hierarchical layout is the classic **Sugiyama method** (1981), a 4–5 phase pipeline you will effectively be reusing via ELK:[^17]

1. **Cycle removal** — reverse a minimal set of edges to make the graph acyclic (minimum feedback arc set; Eades' greedy heuristic). Call graphs *have* cycles (recursion, mutual calls), so this matters.[^17]
2. **Layer assignment** — assign nodes to ordered layers; insert **dummy nodes** to break long edges spanning layers (longest-path or network-simplex).[^17]
3. **Crossing minimization** — order nodes within each layer to reduce crossings (NP-hard; median/barycenter heuristic).[^17]
4. **Coordinate assignment** — final x-coordinates, aligning to reduce bends.[^17]
5. **Edge routing** — draw edges (straight/orthogonal/spline); restore reversed edges.[^17]

This is exactly what **ELK Layered** implements, "based on the ideas originally introduced by Sugiyama et al.," with straight/orthogonal/spline routing and port support.[^3][^18] Graphviz `dot` and `dagre` implement the same framework.[^17]

### 3.4 Interaction model

yFiles provides selection, hit-testing, editing, viewport navigation (pan/zoom/fit), and animated layout transitions. For your purposes the important primitives are: **hit-testing** (which node/edge is under the cursor — cheap in SVG, requires a spatial index in WebGL), **viewport transforms** (world↔screen coordinates), and **animated layout morphing** (smoothly interpolating node positions between two layouts, which is what makes focus mode feel good).

---

## 4. What You Actually Need to Recreate the Base Functionality

Decomposed into buildable components, with a build-vs-reuse recommendation for each:

| # | Component | What it must do | Recommendation |
|---|---|---|---|
| 1 | **Graph data model** | Directed multigraph; nodes/edges with arbitrary attributes; fast neighbor lookup; mutation events | **Reuse `graphology`** — typed attributes, events, standard algorithms.[^6] |
| 2 | **Layout engine** | Layered/hierarchical layout with directional constraints; force layout for overview | **Reuse `elkjs`** (layered) + optionally a force layout (d3-force / graphology-layout-forceatlas2).[^3][^4] |
| 3 | **Edge router** | Orthogonal/polyline routing as a post-step | ELK does this inline; custom orthogonal router later if needed.[^14][^18] |
| 4 | **Rendering engine** | Draw thousands of nodes/edges at 60fps; pan/zoom; LOD; labels | **Build a thin layer over PixiJS (WebGL2)**, or use **Sigma.js** if you want batteries-included WebGL.[^5][^9] |
| 5 | **Viewport + scene graph** | World↔screen transforms, culling, spatial index for hit-testing | PixiJS scene graph + `pixi-viewport` + quadtree/AABB culling.[^9] |
| 6 | **Interaction layer** | Select, hover, click-to-focus, expand/collapse, drag | Custom (this is where your UX lives). |
| 7 | **Focus-mode controller** | Compute ego-network, bidirectional layered layout, animate | **Build — this is your differentiator (§6).** |
| 8 | **Data pipeline** | Repos → static analysis → call graph → Neo4j | **Reuse tree-sitter + SCIP/LSIF; custom glue (§7).** |
| 9 | **Query layer** | Directional variable-length Cypher for upstream/downstream | **Build thin Neo4j client (§7.3).** |
| 10 | **Delivery shells** | Browser app + VSCode webview | Same web bundle, two hosts (§8). |

The columns marked "build" are ~20% of the work and 100% of your differentiation. Everything else is glue over mature libraries.

---

## 5. Rendering Engine: How to Build the yFiles-Like Renderer

This is the part people underestimate. Here is the concrete anatomy, mapped from yFiles' techniques[^1] to open-source building blocks.[^9]

### 5.1 Choose the rendering substrate

| Option | Scale ceiling | Trade-off | Verdict for you |
|---|---|---|---|
| **SVG (DOM)** | ~1–3k elements | Easy hit-testing, CSS styling, crisp; slow past a few thousand nodes | Good enough for **focus mode alone** (you only ever show ~20–200 nodes at once). |
| **Canvas 2D** | ~3–5k nodes before FPS drops[^5] | Manual hit-testing; single thread competes for CPU[^5] | Middle ground; Cytoscape.js sits here.[^5] |
| **WebGL/WebGL2 (PixiJS/Sigma)** | ~100k–500k nodes[^5] | GPU batching; text is expensive; harder custom styles[^1][^5] | Needed for the **"everything" overview** mode. |

**Recommendation:** Build focus mode on **SVG or PixiJS**, and use **PixiJS/WebGL for the overview**. Because focus mode intentionally shows a *small* ego-network (yWorks' own guidance: "start with a focused view showing only **20–50 relevant nodes**"),[^7] you can afford SVG's fidelity there and reserve WebGL for whole-graph "galaxy" views.

### 5.2 The building blocks (PixiJS path)

PixiJS gives you a **WebGL2 renderer with a scene graph**, three coordinate systems (local/global/screen), and — critically — **built-in viewport culling** (`cullable = true`, `cullArea`) in v8.[^9] Combine with:

- **`pixi-viewport`** for pan/zoom/inertia and a world transform.[^9]
- **Spatial index (quadtree + AABB bounding boxes)** for fast culling **and** hit-testing — you cannot rely on DOM hit-testing in WebGL, so you query the quadtree with the cursor's world coordinates.[^9]
- **Draw-call batching** — the CPU is the bottleneck (each draw call is CPU-initiated), so batch similar nodes/edges; watch the WebGL **vertex limit** and chunk geometry for very large graphs.[^9]
- **Bitmap caching** (`cacheAsBitmap`) for static subgraphs, used judiciously (memory cost).[^9]

### 5.3 Level-of-detail (copy yFiles' trick)

Implement the same LOD switch yFiles uses:[^1] at low zoom, draw nodes as plain colored dots **without labels** (labels are the expensive part); at high zoom, draw full node cards with labels, ports, and rounded styling. Drive the switch off the viewport zoom factor. In focus mode this is less critical (few nodes), but essential for the overview.

### 5.4 Rendering architecture sketch

```
graphology (data) ──▶ RenderState (visible node/edge set from spatial index + viewport)
                            │
                    ┌───────┴────────┐
              ZOOM < t│                │ZOOM ≥ t
             (overview)│                │(detail)
        WebGL dots,    │                │  SVG/Pixi cards,
        no labels      │                │  labels, ports
                            │
                    Viewport transform (world↔screen), culling, hit-test quadtree
```

---

## 6. The Focus Mode (Your Differentiator) — Detailed Design

This is the feature yFiles does not give you out of the box, and it is the reason to build rather than buy a finished tool. Good news: it is a **well-understood algorithm**, not open research. It is a **layered layout over an ego-network with a directional constraint**.[^7][^8][^17]

### 6.1 The concept

When the user selects **function A**:

- **A is centered.**
- **Upstream** (callers of A, transitively) flows **left**, in layers by call distance.
- **Downstream** (callees of A, transitively) flows **right**, in layers by call distance.

```
   callers of callers        callers          A          callees        callees of callees
   ┌────┐                    ┌────┐         ┌─────┐       ┌────┐                    ┌────┐
   │ G  │────┐               │ B  │────────▶│     │──────▶│ D  │──────┐             │ F  │
   └────┘    ├──▶┌────┐      └────┘         │  A  │       └────┘      ├──▶┌────┐    └────┘
   ┌────┐    │   │ C  │───────────────────▶ │     │──────▶┌────┐      │   │ H  │
   │ ...│────┘   └────┘      ┌────┐         └─────┘       │ E  │──────┘   └────┘
   └────┘                    │... │────────────▲          └────┘
                             └────┘                                     
        ◀────────── UPSTREAM (callers) ──────  ●  ────── DOWNSTREAM (callees) ──────────▶
         layer -3   layer -2   layer -1      layer 0     layer +1   layer +2   layer +3
```

This is exactly the Sugiyama layered layout,[^17] with two twists: (1) the **focus node is pinned to layer 0**, and (2) layer index is **signed** — negative = upstream/left, positive = downstream/right.

### 6.2 The algorithm

```
FocusLayout(focusNode, graph, kUp, kDown):
  1. EGO-NETWORK EXTRACTION
     upstream   = BFS along reversed CALLS edges from focusNode, up to depth kUp
     downstream = BFS along CALLS edges from focusNode,          up to depth kDown
     assign signed layer L(n):
        L(focusNode) = 0
        L(n) = -distance   for upstream nodes   (callers → left)
        L(n) = +distance   for downstream nodes (callees → right)
     (a node reachable both ways: keep min |distance|, or duplicate — see 6.4)

  2. LAYER ASSIGNMENT
     x_layer(n) = L(n) * layerSpacing      // pins A at x=0, left negative, right positive

  3. WITHIN-LAYER ORDERING (crossing minimization)
     for each layer, order nodes to minimize edge crossings vs. adjacent layers
     (median/barycenter heuristic — or delegate the whole thing to ELK, see 6.3)

  4. COORDINATE ASSIGNMENT
     y(n) = position within layer, centered; A centered vertically at y=0

  5. EDGE ROUTING
     orthogonal or curved; edges from a reversed (upstream) BFS keep their true
     CALLS direction (arrowhead points toward the caller→callee flow)

  6. ANIMATE
     morph node positions from previous layout to new layout (ease 300–500ms)
```

### 6.3 The pragmatic implementation: delegate to ELK

You do **not** need to hand-write Sugiyama. Feed the ego-network to **`elkjs`** with:

- `elk.direction = "RIGHT"` (left-to-right layered flow).
- For upstream nodes, feed edges in their natural `caller → callee` direction so they naturally land to the **left** of A; for downstream, `A → callee` lands to the **right**. Because ELK lays a DAG out by dependency depth, callers automatically end up in earlier layers (left) and callees in later layers (right) **when A is the pivot**.[^3][^18]
- Enforce A's centrality either with ELK layer constraints or by translating the whole result so A sits at the origin.
- Turn on ELK's orthogonal routing for clean right-angle edges.[^18]

This gives you production-grade cycle removal, crossing minimization, and routing "for free," transpiled from the Java ELK.[^3][^4] Keep the option to swap in `dagre` (lighter) or a custom layered layout later.

### 6.4 Design decisions to make (call these out in the UI)

1. **Depth limits (`kUp`, `kDown`)** — call graphs explode. Default to 2–3 hops each way and let the user "expand" further on demand ("search, show context, expand on demand" — the canonical DOI pattern).[^8] yWorks' own guidance: start with 20–50 nodes.[^7]
2. **Cycles / recursion** — a node that is both upstream and downstream (mutual recursion) needs a rule: pin to nearest side, or **duplicate** the node with a visual "recursion" marker. ELK's cycle-removal handles the layout; the *product* decision is how to show it.[^17]
3. **High fan-in/out nodes** — a common utility called by 500 functions makes a wall. Borrow from GraphVista/FACETS: **filter neighbor expansion by direction, edge attribute, or node attribute, and show an estimated result count before expanding**; summarize the rest as a "+493 more" chip.[^8]
4. **Cross-repo edges** — color/badge edges that cross a repository boundary; this is the whole point of your tool. Node color = repo; edge style = intra- vs. inter-repo call.
5. **Impact weighting** — optionally size or color nodes by blast radius (transitive caller count) or PageRank to surface the risky ones (see §7.4).[^10]
6. **Smooth transitions** — animate layout morphs; the animated-radial-exploration literature shows smooth transitions are the main thing that makes focus-switching feel coherent.[^8]

### 6.5 Why this beats yFiles for your use case

yFiles renders "everything" and expects *you* to configure a layout. Your tool inverts the default: **the graph is implicitly infinite (a whole company's code), and you only ever materialize the ego-network around the current focus.** That means you (a) never draw the hairball, (b) get instant, meaningful layouts, and (c) map "select a node" directly onto "recompute upstream/downstream." This is a genuinely better model for *code impact analysis* specifically, and it aligns with the DOI/focus+context research consensus.[^8]

---

## 7. The Data Pipeline: Repos → Call Graph → Neo4j → Visualization

Your visualization is only as good as the graph behind it. This is where most of the *real* engineering risk lives (more than the renderer).

### 7.1 Extracting the cross-repo call graph

Two complementary techniques, and you likely need both:[^19]

- **tree-sitter** — fast, incremental parsing across dozens of languages; extracts in-language structure (functions, calls, variables). But on its own it **cannot resolve cross-boundary/cross-repo edges** (API endpoints, DB tables, event topics look different per framework and language).[^19]
- **SCIP / LSIF** — Sourcegraph's Source Code Intelligence Protocol (SCIP, successor to Microsoft/GitHub's LSIF) is a language-agnostic **semantic index** that resolves a reference to its definition by unique symbol ID — exact, no text matching, and designed for **cross-repository navigation**.[^19] The catch: LSIF/SCIP indexers often need the project's real build/dev environment, which complicates a "single binary for all repos" dream.[^19]

**Existing tools to study or reuse:**
- **`srctx`** — extracts definition/reference graphs at function level using tree-sitter + LSIF/SCIP, integrated with Git, expressly for **understanding the impact of commits**.[^19]
- **`tree-sitter-analyzer` (TSA)** — 13-language call-graph indexing with **blast-radius, risk assessment, and transitively-affected-tests** commands; emphasizes cross-language correctness (avoiding name-only mis-wiring).[^19]
- **Codebase-Memory** — tree-sitter knowledge graphs across many repos via MCP, with call-graph traversal and impact analysis.[^19]
- Real-world writeup: unifying **46 repositories into one knowledge graph** with static analysis — worth reading for the cross-boundary gotchas.[^19]

**Recommendation:** Start with tree-sitter for intra-language call edges (fastest path to a demo), then layer SCIP indexing for precise cross-repo resolution. Model cross-boundary edges (HTTP route ↔ client call, publisher ↔ subscriber) as explicit typed relationships you extract with per-framework rules — this is the hard, valuable part.[^19]

### 7.2 The Neo4j schema

The community-standard model:[^20]

```cypher
// Nodes
(:Function {id, name, filePath, line, repo, language, signature, source})
(:Repo     {name})
// Relationships
(:Function)-[:CALLS]->(:Function)        // the core edge
(:Function)-[:DEFINED_IN]->(:Repo)
(:Function)-[:CROSSES {kind:'http'|'event'|'db'}]->(:Function)  // cross-boundary
```

Storing rich metadata (name, file, line, signature, even full source) on each node pays off: a query can return everything needed to render a node card without a separate file read.[^20]

### 7.3 The upstream/downstream queries (the heart of focus mode)

Direction of traversal along `CALLS` is the entire trick — reverse the arrow to switch between callers and callees:[^20]

```cypher
// DOWNSTREAM — what A calls, to depth k (callees / right side)
MATCH path = (a:Function {id:$id})-[:CALLS*1..$k]->(callee:Function)
RETURN path;

// UPSTREAM — who calls A, to depth k (callers / left side, the impact surface)
MATCH path = (a:Function {id:$id})<-[:CALLS*1..$k]-(caller:Function)
RETURN path;

// BLAST RADIUS — total transitive callers (how risky is changing A?)
MATCH (a:Function {id:$id})<-[:CALLS*]-(caller:Function)
RETURN count(DISTINCT caller) AS impactedFunctions;

// CROSS-REPO IMPACT — which OTHER repos break if A changes?
MATCH (a:Function {id:$id})<-[:CALLS*]-(caller:Function)-[:DEFINED_IN]->(r:Repo)
WHERE r.name <> a.repo
RETURN r.name, count(DISTINCT caller) AS impactedFns ORDER BY impactedFns DESC;
```

Variable-length paths (`*`) do the transitive walk in a single round trip; upstream returns the **impact surface** ("if you change this, everything upstream may break").[^20] This maps 1:1 onto focus mode: **left query = upstream, right query = downstream.**

### 7.4 Ranking what matters

Use Neo4j GDS **PageRank** (or simple transitive caller count) to identify bottleneck/critical functions — the ones whose change ripples farthest — and drive node size/color from it.[^20] This turns your viz from "pretty" into "tells me what's dangerous to touch."

---

## 8. Delivery: One Bundle, Two Hosts (Browser + VSCode)

Because a VSCode webview is a **sandboxed Chromium iframe**, the *same* web bundle can render in both the browser and the extension — this is why your "browser + VSCode plugin" answer is convenient rather than double work.[^21]

### 8.1 VSCode webview specifics

- Create the panel with `vscode.window.createWebviewPanel` and set `webview.html`; that HTML loads your graph app.[^21]
- **Theme integration matters** — read VSCode CSS variables so dark/light themes match the editor (extensions like CodeVisualizer emphasize this).[^21]
- **Message passing** — the webview and extension host communicate via `postMessage`; use this so clicking a node in the graph can `revealInEditor(file, line)` and jump the user to the actual code. This is the killer VSCode feature yFiles-in-a-browser can't offer.
- **Canvas/WebGL gotcha** — there are documented VSCode webview quirks with canvas rendering; test WebGL early and keep an SVG fallback.[^21]
- **Reference implementation:** **Code Canvas** (VSCode extension) does almost exactly your architecture — scans workspace, builds an import/dependency graph, renders in a webview with **React Flow + ELK layout**, supports **focus/expand**, opens files from the canvas, and **falls back to a simple layout if ELK fails**.[^21] Study it closely; it validates the whole stack.

### 8.2 Architecture for reuse

```
┌── packages/core ──────────────┐   framework-agnostic:
│  graphology model             │   data model, focus-layout controller,
│  focus-layout (elkjs)         │   Neo4j query client, render abstraction
│  neo4j client                 │
│  renderer (pixi/svg)          │
└───────────────┬───────────────┘
                │ imported by
     ┌──────────┴───────────┐
┌────┴─────┐          ┌──────┴──────────┐
│ web app  │          │ vscode extension│
│ (Vite)   │          │ (webview host)  │
└──────────┘          └─────────────────┘
```

Keep everything host-agnostic in a `core` package; the browser app and the VSCode extension are thin shells that provide data access (direct Neo4j in browser via a small API; via extension host messaging in VSCode) and host integration (file-open in VSCode).

---

## 9. Phased Implementation Roadmap

Each phase is independently demoable. Estimates assume one focused engineer.

### Phase 0 — Foundations (week 1)
- Monorepo (pnpm workspaces): `core`, `web`, `vscode`.
- `graphology` data model; load a small hand-built JSON call graph.
- Bare canvas/SVG with pan/zoom (`pixi-viewport`).
- **Demo:** render 50 fake nodes, drag/zoom.

### Phase 1 — Focus mode MVP (weeks 2–4) ← *the differentiator, build it early*
- Ego-network extraction (BFS up/down) over the in-memory graph.
- Signed-layer layout via **`elkjs`** (`direction: RIGHT`), A pinned center, upstream left / downstream right.
- Click a node → recompute → **animated morph** to new layout.
- Orthogonal edge routing; arrowheads; repo-colored nodes.
- **Demo:** click any function; callers slide left, callees slide right, smoothly.

### Phase 2 — Neo4j integration (weeks 4–6)
- Neo4j schema (§7.2); load a real-but-small multi-repo dataset.
- Directional variable-length Cypher for upstream/downstream/blast-radius (§7.3).
- Lazy expansion: "+N more callers" chips; depth controls; direction/attribute filters with estimated counts before expand.[^8]
- **Demo:** focus mode driven live from Neo4j across ≥2 repos, showing cross-repo edges.

### Phase 3 — Static-analysis ingestion (weeks 6–9)
- tree-sitter extractor for **one** language (pick your primary, e.g. TS or Python) → `CALLS` edges → Neo4j.
- Git integration so you can diff a commit and highlight changed functions + their blast radius.[^19]
- Cross-boundary edges for one framework (e.g. HTTP client↔route) as a proof of the cross-repo thesis.[^19]
- **Demo:** point at real repos, ingest, explore real impact.

### Phase 4 — VSCode extension (weeks 9–11)
- Wrap `core` in a webview panel; theme integration; `postMessage` bridge.[^21]
- Click node → open file at line in the editor.
- Command: "Show impact of current function" from the active editor.
- **Demo:** the whole thing living inside VSCode.

### Phase 5 — Overview mode + scale + polish (weeks 11+)
- WebGL "galaxy" overview (PixiJS) with LOD label-dropping,[^1] mini-map, search.
- PageRank-driven node sizing (risk surfacing).[^20]
- SCIP indexing for precise cross-repo resolution; more languages.[^19]
- Performance: quadtree hit-testing, culling, geometry chunking for large overviews.[^9]

---

## 10. Build vs. Reuse — The Honest Recommendation

| You might be tempted to build… | Reality | Do this instead |
|---|---|---|
| Your own layered layout | Sugiyama is 4 NP-hard-ish phases; getting crossings/routing good is months.[^17] | Use **`elkjs`**.[^3] |
| Your own WebGL renderer from raw GL | Batching, culling, text, vertex limits — a project in itself.[^9] | Use **PixiJS** (or **Sigma.js** for turnkey WebGL).[^5][^9] |
| Your own graph data structure | Solved problem. | Use **`graphology`**.[^6] |
| Your own multi-language parser | Enormous. | Use **tree-sitter** + **SCIP/LSIF**.[^19] |
| **Focus-mode controller** | Nobody sells this the way you want it. | **Build it — §6.** |
| **Cross-repo boundary extraction** | Framework-specific, no turnkey solution.[^19] | **Build it — §7.1.** |

The strategic point: **your moat is the focus-mode UX and the cross-repo impact data model, not the graph-drawing plumbing.** Reuse everything below the waterline; spend your creativity above it.

---

## 11. Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Call-graph accuracy (dynamic dispatch, reflection, cross-language mis-wiring) | Wrong impact = lost trust | Start with SCIP semantic resolution where possible; show confidence; validate against known changes.[^19] |
| Hairball nodes (high fan-in utilities) | Focus view unreadable | Depth limits + summarized "+N more" + direction/attribute filters.[^8] |
| Cross-boundary edges hard to extract | Core value prop weakened | Framework-by-framework rules; start with the 1–2 frameworks you actually use.[^19] |
| WebGL text cost / VSCode webview quirks | Poor overview labels; canvas bugs | Drop labels at low zoom (LOD); SVG fallback in webview; test early.[^1][^21] |
| Scope creep toward "cloning all of yFiles" | Never ship | Focus mode over ego-networks means you never need the full "everything" renderer to be great first. |
| Neo4j perf on deep `*` traversals | Slow expansion | Bound depth; index `Function.id`; cache ego-networks; use GDS for heavy analytics.[^20] |

---

## 12. Conclusion

yFiles' genius is architectural separation — model, headless layout, swappable multi-technology rendering — not any single unreproducible algorithm.[^1] Every heavy component it contains has a credible open-source equivalent (**ELK** for layered layout, **PixiJS/Sigma** for WebGL, **graphology** for the model, **tree-sitter/SCIP** for ingestion).[^3][^5][^6][^19] That means "cloning yFiles" for your purpose is not a multi-year rendering-engine project; it is an **integration project plus one genuinely novel feature**.

That feature — **focus mode** — is an ego-network extraction feeding a **layered layout with a signed, direction-pinned layer axis** (upstream left, downstream right, focus centered), animated on every selection.[^7][^8][^17] Backed by Neo4j's directional variable-length path queries, it maps *perfectly* onto the code-impact question you actually want to answer: *"If I change this function, what upstream breaks and what downstream does it touch — across every repo?"*[^20]

Build the plumbing from libraries. Build the focus mode and the cross-repo data model yourself. Ship Phase 1 in a month.

---

## References

[^1]: yWorks. "WebGL Rendering — Advanced Concepts," "WebGL2 Rendering," "Rendering Optimizations demo," yFiles for HTML Documentation. https://docs.yworks.com/yfiles-html/dguide/advanced/webgl.html , https://docs.yworks.com/yfiles-html/dguide/advanced/webgl2.html , https://live.yworks.com/demos/view/rendering-optimizations/
[^2]: yWorks. "yFiles for HTML — Professional Network Visualization SDK." https://www.yfiles.com/the-yfiles-sdk/web/yfiles-for-html
[^3]: Kieler. "elkjs — ELK's layout algorithms for JavaScript." https://github.com/kieler/elkjs , https://www.npmjs.com/package/elkjs
[^4]: Domrös, S. et al. "The Eclipse Layout Kernel," arXiv:2311.00533. https://arxiv.org/abs/2311.00533 ; Eclipse Foundation, "ELK Layered." https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html
[^5]: PkgPulse. "Cytoscape.js vs vis-network vs Sigma.js 2026: Graph Visualization Decision Guide." https://www.pkgpulse.com/guides/cytoscape-vs-vis-network-vs-sigma-graph-visualization-2026 ; Weber, S. "The Best Libraries and Methods to Render Large Network Graphs on the Web." https://weber-stephen.medium.com/the-best-libraries-and-methods-to-render-large-network-graphs-on-the-web-d122ece2f4dc
[^6]: graphology — a robust and multipurpose Graph object for JavaScript (used by Sigma.js as its data layer). https://www.pkgpulse.com/guides/cytoscape-vs-vis-network-vs-sigma-graph-visualization-2026
[^7]: yWorks. "Guide to Creating Knowledge Graph Visualizations." https://www.yfiles.com/resources/how-to/guide-to-visualizing-knowledge-graphs
[^8]: Argo Lite (arXiv:2008.11844) https://arxiv.org/pdf/2008.11844 ; GraphVista (arXiv:1506.00394) https://arxiv.org/pdf/1506.00394 ; "Animated Exploration of Graphs with Radial Layout" (InfoVis 2001) https://bebop.berkeley.edu/papers/infovis01.htm ; "Supporting large graph exploration with degree-of-interest."
[^9]: PixiJS. "Scene Graph," "Performance Tips," "Architecture" guides; `@pixi-essentials/cull`, `pixi-viewport`. https://pixijs.com/8.x/guides/concepts/scene-graph , https://pixijs.com/8.x/guides/concepts/performance-tips , https://pixijs.com/8.x/guides/concepts/architecture
[^10]: tree-sitter-analyzer (blast radius, risk, affected tests). https://github.com/aimasteracc/tree-sitter-analyzer
[^11]: yWorks. "WebGL2GraphModelManager Class," yFiles for HTML API. https://docs.yworks.com/yfiles-html/api/WebGL2GraphModelManager.html
[^12]: yWorks. "yFiles for HTML Version 3 — The Next Generation Graph Visualization SDK." https://www.yfiles.com/the-yfiles-sdk/web/yfiles-for-html/version-3
[^13]: yWorks. "yFiles Features: Automatic Layouts." https://www.yfiles.com/the-yfiles-sdk/features/automatic-layouts
[^14]: yWorks. "Summary of Layout and Routing Styles," yFiles for HTML Documentation. https://docs.yworks.com/yfiles-html/dguide/layout/layout-summary.html
[^15]: yWorks. "Hierarchical Layout," yFiles for HTML Documentation & "About Hierarchical Layout." https://docs.yworks.com/yfiles-html/dguide/layout/hierarchical_layout.html , https://www.yfiles.com/the-yfiles-sdk/features/automatic-layouts/hierarchical-layout
[^16]: yWorks. "About Orthogonal Layout." https://www.yfiles.com/the-yfiles-sdk/features/automatic-layouts/orthogonal-layout
[^17]: "Layered graph drawing" (Sugiyama method) — Grokipedia; Disy Blog "The Sugiyama Method"; "An Efficient Implementation of Sugiyama's Algorithm." https://blog.disy.net/sugiyama-method/ ; https://grokipedia.com/page/Layered_graph_drawing
[^18]: Eclipse Foundation. "ELK Layered." https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html
[^19]: Sourcegraph, "Cross-repository code navigation" (SCIP/LSIF) https://sourcegraph.com/blog/cross-repository-code-navigation ; `srctx` https://github.com/williamfzc/srctx ; tree-sitter-analyzer https://github.com/aimasteracc/tree-sitter-analyzer ; "Building One Knowledge Graph Across 46 Repositories With Static Analysis" https://dev.to/ryantsuji/building-one-knowledge-graph-across-46-repositories-with-static-analysis-part-1-egm ; Codebase-Memory (arXiv:2603.27277).
[^20]: Neo4j. "Network Dependency Graph" GraphGist https://neo4j.com/graphgists/network-dependency-graph/ ; "Neo4j Code Graph: How Graph-Based Code Intelligence Changes What AI Agents Can Do" (Dotzlaw) https://www.dotzlaw.com/insights/copilot-03/ ; neo4j-graph-examples/network-management https://github.com/neo4j-graph-examples/network-management
[^21]: VSCode. "Webview API." https://code.visualstudio.com/api/extension-guides/webview ; Code Canvas (React Flow + ELK VSCode extension) https://github.com/waLLxAck/code-canvas ; CodeVisualizer https://github.com/DucPhamNgoc08/CodeVisualizer

---

*Note on method: This report synthesizes vendor documentation, open-source library docs, and academic/industry sources gathered via web research. Format compliance and factual claims — especially performance numbers and library capabilities — should be validated against your own target hardware and current library versions before committing architectural decisions, per the benchmarking caveat in [^5].*
