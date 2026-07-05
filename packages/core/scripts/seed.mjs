// Seed Neo4j with the deterministic fake multi-repo call graph (§7.2 schema).
// Usage: node scripts/seed.mjs [bolt-uri] [user] [password] [nodeCount]
import neo4j from "neo4j-driver";
import { generateFakeCallGraph } from "../src/fake-data.ts";

const uri = process.argv[2] ?? "bolt://localhost:7687";
const user = process.argv[3] ?? "neo4j";
const password = process.argv[4] ?? "impactgraph";
const nodeCount = Number(process.argv[5] ?? 60);

const driver = neo4j.driver(uri, neo4j.auth.basic(user, password));
const session = driver.session();

try {
  await session.run("CREATE CONSTRAINT fn_id IF NOT EXISTS FOR (f:Function) REQUIRE f.id IS UNIQUE");
  await session.run("CREATE CONSTRAINT repo_name IF NOT EXISTS FOR (r:Repo) REQUIRE r.name IS UNIQUE");
  await session.run("MATCH (n) DETACH DELETE n");

  const graph = generateFakeCallGraph(nodeCount);

  const nodes = [];
  graph.forEachNode((id, attrs) => nodes.push({ id, ...attrs }));
  await session.run(
    `UNWIND $nodes AS n
     MERGE (r:Repo {name: n.repo})
     CREATE (f:Function {id: n.id, name: n.name, repo: n.repo,
                         filePath: n.filePath, line: n.line, language: n.language})
     CREATE (f)-[:DEFINED_IN]->(r)`,
    { nodes },
  );

  const edges = [];
  graph.forEachEdge((_e, attrs, source, target) =>
    edges.push({ source, target, crossRepo: attrs.crossRepo }),
  );
  await session.run(
    `UNWIND $edges AS e
     MATCH (a:Function {id: e.source}), (b:Function {id: e.target})
     CREATE (a)-[:CALLS {crossRepo: e.crossRepo}]->(b)`,
    { edges },
  );

  const check = await session.run(
    "MATCH (f:Function) OPTIONAL MATCH ()-[c:CALLS]->() RETURN count(DISTINCT f) AS fns, count(DISTINCT c) AS calls",
  );
  const rec = check.records[0];
  console.log(`Seeded ${rec.get("fns")} functions, ${rec.get("calls")} CALLS edges at ${uri}`);
} finally {
  await session.close();
  await driver.close();
}
