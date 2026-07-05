// CSP-safe shader/uniform parsers — required inside the VSCode webview, which
// disallows unsafe-eval (§8.1 canvas gotcha). Must load before any pixi use.
import "pixi.js/unsafe-eval";
import { Application, Container, Graphics, Text, TextStyle, Ticker } from "pixi.js";
import { Viewport } from "pixi-viewport";
import { colorForRepo, type CallGraph } from "@impact/core";

export const NODE_WIDTH = 132;
export const NODE_HEIGHT = 36;
const SURFACE = 0x1a1a19;
const EDGE_COLOR = 0xc3c2b7;
const FOCUS_RING = 0xffffff;
const MORPH_MS = 400;
/** below this zoom, the overview drops labels and draws rank-sized dots (LOD) */
const LOD_THRESHOLD = 0.45;

interface EdgeSpec {
  id: string;
  source: string;
  target: string;
  crossRepo: boolean;
}

/**
 * Thin rendering layer: PixiJS scene graph + pixi-viewport world transform.
 * Owns node cards keyed by graph id and animates them between layouts; layout
 * itself is core's job. Edges render straight while morphing, then snap to
 * orthogonal ELK routes when the morph settles.
 */
export class GraphRenderer {
  private app = new Application();
  private viewport!: Viewport;
  private edgeLayer = new Graphics();
  private nodeLayer = new Container();
  private cards = new Map<string, Container>();
  private parts = new Map<string, { box: Graphics; label: Text; dot: Graphics }>();
  private lodDots = false;
  private edges: EdgeSpec[] = [];
  private routes = new Map<string, Array<{ x: number; y: number }>>();
  private focusNode: string | null = null;
  private morphElapsed = Infinity; // ≥ MORPH_MS means settled
  private targets = new Map<string, { x: number; y: number; from: { x: number; y: number } }>();
  private clickHandler: ((node: string, mod: boolean) => void) | null = null;
  private modDown = false;
  private chipHandler: ((node: string, direction: "up" | "down") => void) | null = null;
  private chipLayer = new Container();
  private graph!: CallGraph;

  async init(host: HTMLElement): Promise<void> {
    await this.app.init({
      background: SURFACE,
      resizeTo: host,
      antialias: true,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
    });
    host.appendChild(this.app.canvas);

    this.viewport = new Viewport({
      events: this.app.renderer.events,
      worldWidth: 4000,
      worldHeight: 4000,
    });
    this.viewport.drag().pinch().wheel().decelerate().clampZoom({ minScale: 0.02, maxScale: 4 });
    this.viewport.on("zoomed", () => this.updateLOD());
    this.app.stage.addChild(this.viewport);
    this.viewport.addChild(this.edgeLayer);
    this.viewport.addChild(this.nodeLayer);
    this.viewport.addChild(this.chipLayer);

    this.app.ticker.add((ticker) => this.tick(ticker));

    // Track Cmd/Ctrl ourselves: modifier state on pixi pointer events is
    // unreliable once pixi-viewport is in the event path (VSCode webview).
    window.addEventListener("keydown", (e) => {
      if (e.key === "Meta" || e.key === "Control") this.modDown = true;
    });
    window.addEventListener("keyup", (e) => {
      if (e.key === "Meta" || e.key === "Control") this.modDown = false;
    });
    window.addEventListener("blur", () => (this.modDown = false));
  }

  /** `mod` is true for Cmd/Ctrl-click (host action, e.g. open file in editor). */
  onNodeClick(handler: (node: string, mod: boolean) => void): void {
    this.clickHandler = handler;
  }

  onChipClick(handler: (node: string, direction: "up" | "down") => void): void {
    this.chipHandler = handler;
  }

  /** Create cards for nodes that don't have one yet (hidden until a morph shows them). */
  syncCards(graph: CallGraph): void {
    this.graph = graph;
    graph.forEachNode((node, attrs) => {
      if (this.cards.has(node)) return;
      const card = this.buildCard(node, attrs.name, attrs.repo, attrs.rank ?? 0);
      card.visible = false;
      card.alpha = 0;
      this.cards.set(node, card);
      this.nodeLayer.addChild(card);
    });
  }

  /** "+N more" chips beside frontier cards; cleared by the next morph/overview. */
  setChips(chips: Array<{ node: string; count: number; direction: "up" | "down" }>,
           positions: Map<string, { x: number; y: number }>): void {
    this.chipLayer.removeChildren().forEach((c) => c.destroy());
    for (const chip of chips) {
      const pos = positions.get(chip.node);
      if (!pos) continue;
      const pill = new Container();
      const label = new Text({
        text: chip.direction === "up" ? `+${chip.count} ◀` : `▶ +${chip.count}`,
        style: new TextStyle({ fontFamily: "system-ui, sans-serif", fontSize: 10, fill: 0xc3c2b7 }),
      });
      const w = label.width + 14;
      const h = 18;
      const bg = new Graphics().roundRect(0, 0, w, h, 9).fill(0x2c2c2a).stroke({ width: 1, color: 0x52514e });
      label.position.set(7, (h - label.height) / 2);
      pill.addChild(bg, label);
      const x = chip.direction === "up" ? pos.x - NODE_WIDTH / 2 - w - 8 : pos.x + NODE_WIDTH / 2 + 8;
      pill.position.set(x, pos.y - h / 2);
      pill.eventMode = "static";
      pill.cursor = "pointer";
      pill.on("pointertap", () => this.chipHandler?.(chip.node, chip.direction));
      this.chipLayer.addChild(pill);
    }
  }

  /** (Re)build cards for every node in the graph and place them at their x/y. */
  setGraph(graph: CallGraph): void {
    this.graph = graph;
    this.cards.forEach((c) => c.destroy());
    this.cards.clear();
    this.parts.clear();
    this.nodeLayer.removeChildren();

    graph.forEachNode((node, attrs) => {
      const card = this.buildCard(node, attrs.name, attrs.repo, attrs.rank ?? 0);
      card.position.set(attrs.x! - NODE_WIDTH / 2, attrs.y! - NODE_HEIGHT / 2);
      this.cards.set(node, card);
      this.nodeLayer.addChild(card);
    });

    this.edges = [];
    graph.forEachEdge((edge, attrs, source, target) => {
      this.edges.push({ id: edge, source, target, crossRepo: attrs.crossRepo });
    });
    this.routes.clear();
    this.morphElapsed = Infinity;
    this.drawEdges();
  }

  /**
   * Morph to a new layout. Only nodes in `positions` stay visible; others fade.
   * `routes` (ELK orthogonal polylines) apply once the morph settles.
   */
  morphTo(
    positions: Map<string, { x: number; y: number }>,
    routes: Map<string, Array<{ x: number; y: number }>>,
    edges: EdgeSpec[],
    focusNode: string | null,
  ): void {
    this.focusNode = focusNode;
    this.routes = routes;
    this.edges = edges;
    this.targets.clear();
    this.chipLayer.removeChildren().forEach((c) => c.destroy());

    for (const [node, card] of this.cards) {
      const target = positions.get(node);
      if (target) {
        card.visible = true;
        const from = positions.has(node) && card.alpha > 0.01
          ? { x: card.x + NODE_WIDTH / 2, y: card.y + NODE_HEIGHT / 2 }
          : target; // entering nodes appear in place and fade in
        this.targets.set(node, { ...target, from });
        this.redecorate(node);
      }
    }
    this.morphElapsed = 0;
    this.updateLOD();
  }

  /** Show every node at its graph x/y again (overview). */
  showOverview(): void {
    this.focusNode = null;
    this.routes.clear();
    this.targets.clear();
    this.chipLayer.removeChildren().forEach((c) => c.destroy());
    this.graph.forEachNode((node, attrs) => {
      const card = this.cards.get(node)!;
      card.visible = true;
      this.targets.set(node, {
        x: attrs.x!,
        y: attrs.y!,
        from: card.alpha > 0.01
          ? { x: card.x + NODE_WIDTH / 2, y: card.y + NODE_HEIGHT / 2 }
          : { x: attrs.x!, y: attrs.y! },
      });
      this.redecorate(node);
    });
    this.edges = [];
    this.graph.forEachEdge((edge, attrs, source, target) => {
      this.edges.push({ id: edge, source, target, crossRepo: attrs.crossRepo });
    });
    this.morphElapsed = 0;
    this.updateLOD();
  }

  centerOn(x: number, y: number, scale = 1): void {
    this.viewport.animate({ position: { x, y }, scale, time: MORPH_MS, ease: "easeInOutCubic" });
  }

  /** Screen-space center of a node's card, or null if hidden (e2e harness). */
  nodeScreenPos(node: string): { x: number; y: number } | null {
    const card = this.cards.get(node);
    if (!card?.visible) return null;
    const p = this.viewport.toScreen(card.x + NODE_WIDTH / 2, card.y + NODE_HEIGHT / 2);
    return { x: p.x, y: p.y };
  }

  fit(): void {
    const bounds = this.nodeLayer.getLocalBounds();
    this.viewport.moveCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    const scale = Math.min(
      this.app.screen.width / (bounds.width + 160),
      this.app.screen.height / (bounds.height + 160),
      1,
    );
    this.viewport.setZoom(scale, true);
    this.updateLOD();
  }

  private tick(ticker: Ticker): void {
    if (this.morphElapsed >= MORPH_MS) return;
    this.morphElapsed = Math.min(this.morphElapsed + ticker.deltaMS, MORPH_MS);
    const t = easeInOutCubic(this.morphElapsed / MORPH_MS);

    for (const [node, card] of this.cards) {
      const target = this.targets.get(node);
      if (target) {
        const x = target.from.x + (target.x - target.from.x) * t;
        const y = target.from.y + (target.y - target.from.y) * t;
        card.position.set(x - NODE_WIDTH / 2, y - NODE_HEIGHT / 2);
        card.alpha = Math.min(1, card.alpha + ticker.deltaMS / 200);
      } else if (card.visible) {
        card.alpha -= ticker.deltaMS / 200; // leaving: fade out
        if (card.alpha <= 0) {
          card.visible = false;
          card.alpha = 0;
        }
      }
    }
    this.drawEdges();
  }

  private drawEdges(): void {
    const g = this.edgeLayer;
    g.clear();
    const settled = this.morphElapsed >= MORPH_MS;

    for (const edge of this.edges) {
      const src = this.cards.get(edge.source);
      const dst = this.cards.get(edge.target);
      if (!src?.visible || !dst?.visible) continue;

      const alpha = Math.min(src.alpha, dst.alpha) * (edge.crossRepo ? 0.85 : 0.45);
      const width = edge.crossRepo ? 2 : 1.5;
      const route = settled ? this.routes.get(edge.id) : undefined;

      if (route && route.length >= 2) {
        g.moveTo(route[0].x, route[0].y);
        for (let i = 1; i < route.length; i++) g.lineTo(route[i].x, route[i].y);
        g.stroke({ width, color: EDGE_COLOR, alpha });
        this.drawArrowhead(route[route.length - 2], route[route.length - 1], alpha);
      } else if (this.lodDots) {
        // dot LOD: hairline center-to-center, no arrowheads (they'd be noise)
        g.moveTo(src.x + NODE_WIDTH / 2, src.y + NODE_HEIGHT / 2)
          .lineTo(dst.x + NODE_WIDTH / 2, dst.y + NODE_HEIGHT / 2)
          .stroke({ width: 1, color: EDGE_COLOR, alpha: alpha * 0.5 });
      } else {
        const a = { x: src.x + NODE_WIDTH / 2, y: src.y + NODE_HEIGHT / 2 };
        const b = { x: dst.x + NODE_WIDTH / 2, y: dst.y + NODE_HEIGHT / 2 };
        const trimmed = trimToBox(a, b);
        g.moveTo(trimmed.a.x, trimmed.a.y).lineTo(trimmed.b.x, trimmed.b.y);
        g.stroke({ width, color: EDGE_COLOR, alpha });
        this.drawArrowhead(trimmed.a, trimmed.b, alpha);
      }
    }
  }

  private drawArrowhead(from: { x: number; y: number }, to: { x: number; y: number }, alpha: number): void {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const size = 7;
    this.edgeLayer
      .moveTo(to.x, to.y)
      .lineTo(to.x - size * Math.cos(angle - 0.45), to.y - size * Math.sin(angle - 0.45))
      .lineTo(to.x - size * Math.cos(angle + 0.45), to.y - size * Math.sin(angle + 0.45))
      .closePath()
      .fill({ color: EDGE_COLOR, alpha });
  }

  private buildCard(node: string, name: string, repo: string, rank = 0): Container {
    const card = new Container();
    card.cullable = true;
    const color = Number(colorForRepo(repo, "dark").replace("#", "0x"));

    const box = new Graphics();
    card.addChild(box);
    this.paintBox(box, color, false);

    // LOD dot: shown instead of the card at overview zoom; radius encodes PageRank
    const dot = new Graphics().circle(0, 0, 4 + 14 * rank).fill(color);
    dot.position.set(NODE_WIDTH / 2, NODE_HEIGHT / 2);
    dot.visible = false;
    card.addChild(dot);

    const label = new Text({
      text: name,
      style: new TextStyle({
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: 12,
        fill: 0xffffff,
      }),
    });
    label.position.set(12, (NODE_HEIGHT - label.height) / 2);
    if (label.width > NODE_WIDTH - 18) {
      const mask = new Graphics().rect(6, 0, NODE_WIDTH - 18, NODE_HEIGHT).fill(0xffffff);
      card.addChild(mask);
      label.mask = mask;
    }
    card.addChild(label);

    card.eventMode = "static";
    card.cursor = "pointer";
    // mod: Cmd/Ctrl-click or double-click — both mean "act in the host editor"
    card.on("pointertap", (e) =>
      this.clickHandler?.(node, e.detail >= 2 || this.modDown || e.metaKey || e.ctrlKey),
    );
    this.parts.set(node, { box, label, dot });
    return card;
  }

  /** Overview far-out: rank-sized dots, no labels. Focus mode: always cards. */
  private updateLOD(): void {
    const wantDots = this.focusNode === null && this.viewport.scale.x < LOD_THRESHOLD;
    if (wantDots === this.lodDots) return;
    this.lodDots = wantDots;
    for (const { box, label, dot } of this.parts.values()) {
      box.visible = !wantDots;
      label.visible = !wantDots;
      dot.visible = wantDots;
    }
    this.drawEdges();
  }

  /** Repaint a node's box to reflect focus state. */
  private redecorate(node: string): void {
    const part = this.parts.get(node);
    if (!part) return;
    const color = Number(colorForRepo(this.graph.getNodeAttribute(node, "repo"), "dark").replace("#", "0x"));
    this.paintBox(part.box, color, node === this.focusNode);
  }

  private paintBox(box: Graphics, color: number, focused: boolean): void {
    box.clear();
    if (focused) {
      box.roundRect(-4, -4, NODE_WIDTH + 8, NODE_HEIGHT + 8, 11).stroke({ width: 2, color: FOCUS_RING, alpha: 0.9 });
    }
    box.roundRect(0, 0, NODE_WIDTH, NODE_HEIGHT, 8).fill(SURFACE).stroke({ width: 2, color });
    box.roundRect(0, 0, 5, NODE_HEIGHT, 2).fill(color);
  }
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Trim a center-to-center segment to start/end at node card boundaries. */
function trimToBox(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const trim = (p: { x: number; y: number }, sign: number) => {
    const tx = Math.abs(dx / len) > 1e-6 ? NODE_WIDTH / 2 / Math.abs(dx / len) : Infinity;
    const ty = Math.abs(dy / len) > 1e-6 ? NODE_HEIGHT / 2 / Math.abs(dy / len) : Infinity;
    const t = Math.min(tx, ty, len / 2);
    return { x: p.x + (sign * t * dx) / len, y: p.y + (sign * t * dy) / len };
  };
  return { a: trim(a, 1), b: trim(b, -1) };
}
