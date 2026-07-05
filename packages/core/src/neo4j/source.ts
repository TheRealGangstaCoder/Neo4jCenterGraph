import neo4j, { type Driver, type Record as Neo4jRecord } from "neo4j-driver";
import type { GraphSource, Subgraph, EgoResult } from "../source.js";
import { egoFromSubgraph } from "../source.js";
import type { FunctionAttributes } from "../model.js";

/**
 * GraphSource over Neo4j (§7.2 schema, §7.3 queries). The directional
 * variable-length CALLS traversal is the heart of focus mode: reversing the
 * arrow switches between callers (upstream) and callees (downstream).
 * Depth bounds are interpolated, not parameterized — Cypher does not allow
 * parameters in path quantifiers — so they are validated integers.
 */
export class Neo4jSource implements GraphSource {
  private driver: Driver;

  constructor(uri: string, user: string, password: string) {
    this.driver = neo4j.driver(uri, neo4j.auth.basic(user, password), {
      disableLosslessIntegers: true,
    });
  }

  async close(): Promise<void> {
    await this.driver.close();
  }

  async getAll(): Promise<Subgraph> {
    const session = this.driver.session({ defaultAccessMode: neo4j.session.READ });
    try {
      const result = await session.run(
        `MATCH (f:Function)
         OPTIONAL MATCH (f)-[c:CALLS]->(g:Function)
         RETURN f, c, g`,
      );
      return recordsToSubgraph(result.records);
    } finally {
      await session.close();
    }
  }

  async getEgo(focus: string, kUp: number, kDown: number): Promise<EgoResult> {
    const up = boundedDepth(kUp);
    const down = boundedDepth(kDown);
    const session = this.driver.session({ defaultAccessMode: neo4j.session.READ });
    try {
      // Two directional path queries in one round trip each; UNION keeps the
      // focus node present even when it has no edges at all.
      const result = await session.run(
        `MATCH (a:Function {id:$id})
         CALL {
           WITH a
           MATCH p = (a)<-[:CALLS*1..${up}]-(:Function)
           RETURN relationships(p) AS rels, nodes(p) AS ns
           UNION
           WITH a
           MATCH p = (a)-[:CALLS*1..${down}]->(:Function)
           RETURN relationships(p) AS rels, nodes(p) AS ns
         }
         RETURN rels, ns`,
        { id: focus },
      );

      const sub = pathsToSubgraph(result.records);
      if (sub.nodes.length === 0) {
        // isolated focus node — fetch it alone
        const solo = await session.run(`MATCH (f:Function {id:$id}) RETURN f`, { id: focus });
        for (const rec of solo.records) {
          const f = rec.get("f");
          sub.nodes.push({ id: f.properties.id, attrs: propsToAttrs(f.properties) });
        }
      }
      return { subgraph: sub, ego: egoFromSubgraph(sub, focus, kUp, kDown) };
    } finally {
      await session.close();
    }
  }

  async expand(node: string, direction: "up" | "down"): Promise<Subgraph> {
    const session = this.driver.session({ defaultAccessMode: neo4j.session.READ });
    try {
      const pattern =
        direction === "up"
          ? `(n:Function {id:$id})<-[c:CALLS]-(m:Function)`
          : `(n:Function {id:$id})-[c:CALLS]->(m:Function)`;
      const result = await session.run(`MATCH ${pattern} RETURN n AS f, c, m AS g`, { id: node });
      return recordsToSubgraph(result.records);
    } finally {
      await session.close();
    }
  }

  /** §7.3 blast radius: total transitive callers, unbounded but capped by LIMIT. */
  async blastRadius(id: string, cap = 100_000): Promise<number> {
    const session = this.driver.session({ defaultAccessMode: neo4j.session.READ });
    try {
      const result = await session.run(
        `MATCH (a:Function {id:$id})<-[:CALLS*]-(caller:Function)
         WITH DISTINCT caller LIMIT ${Math.floor(cap)}
         RETURN count(caller) AS n`,
        { id },
      );
      return result.records[0]?.get("n") ?? 0;
    } finally {
      await session.close();
    }
  }
}

function boundedDepth(k: number): number {
  return Math.max(1, Math.min(6, Math.floor(k)));
}

function propsToAttrs(props: Record<string, unknown>): FunctionAttributes {
  return {
    name: String(props.name),
    repo: String(props.repo),
    filePath: String(props.filePath),
    line: Number(props.line),
    language: String(props.language),
  };
}

type Neo4jNode = { properties: Record<string, unknown> };
type Neo4jRel = { properties: Record<string, unknown>; elementId: string };

function addNode(sub: Subgraph, seen: Set<string>, n: Neo4jNode): string {
  const id = String(n.properties.id);
  if (!seen.has(id)) {
    seen.add(id);
    sub.nodes.push({ id, attrs: propsToAttrs(n.properties) });
  }
  return id;
}

function addRel(sub: Subgraph, seen: Set<string>, rel: Neo4jRel, source: string, target: string): void {
  if (seen.has(rel.elementId)) return;
  seen.add(rel.elementId);
  sub.edges.push({
    id: rel.elementId,
    source,
    target,
    crossRepo: Boolean(rel.properties.crossRepo),
  });
}

function recordsToSubgraph(records: Neo4jRecord[]): Subgraph {
  const sub: Subgraph = { nodes: [], edges: [] };
  const seenNodes = new Set<string>();
  const seenEdges = new Set<string>();
  for (const rec of records) {
    const f = rec.get("f");
    const c = rec.get("c");
    const g = rec.get("g");
    const fid = addNode(sub, seenNodes, f);
    if (g && c) {
      const gid = addNode(sub, seenNodes, g);
      addRel(sub, seenEdges, c, fid, gid);
    }
  }
  return sub;
}

function pathsToSubgraph(records: Neo4jRecord[]): Subgraph {
  const sub: Subgraph = { nodes: [], edges: [] };
  const seenNodes = new Set<string>();
  const seenEdges = new Set<string>();
  for (const rec of records) {
    const ns: Neo4jNode[] = rec.get("ns");
    const rels: Array<Neo4jRel & { startNodeElementId: string; endNodeElementId: string }> = rec.get("rels");
    // nodes(p) and relationships(p) run in path order; map element ids to our ids
    const byElement = new Map<string, string>();
    for (const n of ns as Array<Neo4jNode & { elementId: string }>) {
      byElement.set(n.elementId, addNode(sub, seenNodes, n));
    }
    for (const rel of rels) {
      const source = byElement.get(rel.startNodeElementId);
      const target = byElement.get(rel.endNodeElementId);
      if (source && target) addRel(sub, seenEdges, rel, source, target);
    }
  }
  return sub;
}
