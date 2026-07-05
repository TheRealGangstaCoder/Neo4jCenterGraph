import neo4j from "neo4j-driver";
import { execFileSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { extractRepo, type Extraction } from "./extract.js";
import { resolveCalls } from "./resolve.js";

const BOLT = process.env.IMPACT_BOLT ?? "bolt://localhost:7687";
const USER = process.env.IMPACT_USER ?? "neo4j";
const PASS = process.env.IMPACT_PASS ?? "impactgraph";

const [, , command, ...args] = process.argv;

if (command === "ingest") await ingest(args);
else if (command === "diff") await diffImpact(args[0], args[1] ?? "HEAD~1");
else {
  console.error("usage: cli.ts ingest <repoPath...> | cli.ts diff <repoPath> [baseRef]");
  process.exit(1);
}

/** Parse every repo, resolve cross-corpus calls, replace the Neo4j graph. */
async function ingest(repoPaths: string[]): Promise<void> {
  if (repoPaths.length === 0) throw new Error("ingest: give at least one repo path");
  const projectRoot = resolve(".", "../..");

  const corpus: Extraction = { functions: [], calls: [] };
  for (const path of repoPaths) {
    const root = resolve(path);
    const name = basename(root);
    const ex = await extractRepo(root, name, projectRoot);
    console.log(`${name}: ${ex.functions.length} functions, ${ex.calls.length} call sites`);
    corpus.functions.push(...ex.functions);
    corpus.calls.push(...ex.calls);
  }

  const edges = resolveCalls(corpus);
  const cross = edges.filter((e) => e.crossRepo).length;
  const http = edges.filter((e) => e.kind === "http").length;
  console.log(`resolved ${edges.length} CALLS edges (${cross} cross-repo, ${http} http-boundary)`);

  const driver = neo4j.driver(BOLT, neo4j.auth.basic(USER, PASS));
  const session = driver.session();
  try {
    await session.run("CREATE CONSTRAINT fn_id IF NOT EXISTS FOR (f:Function) REQUIRE f.id IS UNIQUE");
    await session.run("MATCH (n) DETACH DELETE n");
    await session.run(
      `UNWIND $fns AS n
       MERGE (r:Repo {name: n.repo})
       CREATE (f:Function {id: n.id, name: n.name, repo: n.repo, className: n.className,
                           filePath: n.filePath, line: n.line, endLine: n.endLine,
                           language: 'csharp'})
       CREATE (f)-[:DEFINED_IN]->(r)`,
      { fns: corpus.functions },
    );
    await session.run(
      `UNWIND $edges AS e
       MATCH (a:Function {id: e.source}), (b:Function {id: e.target})
       CREATE (a)-[:CALLS {crossRepo: e.crossRepo, kind: e.kind}]->(b)`,
      { edges },
    );
    console.log(`loaded into ${BOLT}`);
  } finally {
    await session.close();
    await driver.close();
  }
}

/** Functions changed between baseRef and HEAD, with their blast radius. */
async function diffImpact(repoPath: string, baseRef: string): Promise<void> {
  if (!repoPath) throw new Error("diff: give a repo path");
  const root = resolve(repoPath);
  const repoName = basename(root);
  const projectRoot = resolve(".", "../..");

  // changed line ranges per file, from unified-0 hunks
  const diff = execFileSync("git", ["diff", "--unified=0", baseRef, "HEAD", "--", "*.cs"], {
    cwd: root,
    encoding: "utf8",
  });
  const changed = new Map<string, Array<[number, number]>>();
  let file = "";
  for (const line of diff.split("\n")) {
    const f = line.match(/^\+\+\+ b\/(.+)$/);
    if (f) file = f[1];
    const h = line.match(/^@@ .* \+(\d+)(?:,(\d+))? @@/);
    if (h && file) {
      const start = Number(h[1]);
      const count = h[2] === undefined ? 1 : Number(h[2]);
      if (count > 0) {
        const list = changed.get(file) ?? [];
        list.push([start, start + count - 1]);
        changed.set(file, list);
      }
    }
  }
  if (changed.size === 0) {
    console.log(`no .cs changes in ${repoName} ${baseRef}..HEAD`);
    return;
  }

  const ex = await extractRepo(root, repoName, projectRoot);
  const touched = ex.functions.filter((fn) => {
    const repoRel = fn.filePath.replace(/^.*?demo-repos\/[^/]+\//, "");
    const ranges = changed.get(repoRel);
    return ranges?.some(([a, b]) => a <= fn.endLine && fn.line <= b);
  });

  console.log(`${touched.length} changed function(s) in ${repoName} ${baseRef}..HEAD:\n`);
  const driver = neo4j.driver(BOLT, neo4j.auth.basic(USER, PASS), { disableLosslessIntegers: true });
  const session = driver.session();
  try {
    for (const fn of touched) {
      const res = await session.run(
        `MATCH (a:Function {id:$id})
         OPTIONAL MATCH (a)<-[:CALLS*]-(caller:Function)
         WITH a, collect(DISTINCT caller) AS callers
         RETURN size(callers) AS blast,
                size([c IN callers WHERE c.repo <> a.repo]) AS crossRepo`,
        { id: fn.id },
      );
      const rec = res.records[0];
      const blast = rec?.get("blast") ?? "?";
      const cross = rec?.get("crossRepo") ?? "?";
      console.log(
        `  ${fn.className}.${fn.name}  (${fn.filePath}:${fn.line})\n` +
        `    blast radius: ${blast} caller(s), ${cross} in other repos`,
      );
    }
  } finally {
    await session.close();
    await driver.close();
  }
}
