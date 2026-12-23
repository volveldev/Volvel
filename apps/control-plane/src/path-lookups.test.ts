import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/**
 * A resource that was renamed answers at its old path for 90 days, but only
 * where the path is looked up through `resolveResource`. A query that finds a
 * resource by its exact path skips that, and nothing fails until someone
 * renames something.
 *
 * These are the places that read the `resource` table by exact path today,
 * with how many such queries each has. Each is one of: authoring, which names
 * what is there now; a path taken from the bundle a run is pinned to; or a
 * filter that already allows for former paths. The list may shrink. A new
 * query should go through `resolveResource` when its path comes from outside
 * (an address, a request's body, a tool's name); when it should not, add it
 * here, and say why in a comment beside the query.
 */
const ALLOWED: Record<string, number> = {
  "kernel/apps/front.ts": 1,
  // What is at the exact path a proposed draft would be saved at: a path taken is refused, never followed.
  "kernel/assistant/draft-tools.ts": 1,
  // What is at the exact path a data source or connection would be drafted and bound at (#379): a
  // path that holds another kind is refused, never followed.
  "kernel/assistant/binding-tools.ts": 1,
  // `deleteAt` (#780): what is deployed at the exact path a person deletes. Where nothing is, the
  // draft there is deleted, and a renamed resource keeps its own path: never followed.
  "kernel/authoring.ts": 3,
  // The connector declared at a binding's own path, to check the binding against it (#587); and
  // the pool declared there, to name it when a source only workers reach is refused (#593).
  "kernel/data/sources.ts": 2,
  // The table's definition by the name already followed through renames (moved from routes/data.ts).
  "kernel/data/enter.ts": 1,
  // The model of a derived table, at the table's own path, already followed through renames (#1182).
  "kernel/data/derived-facts.ts": 1,
  // The extract a finding names, as deployed now (#597): a rename carries the finding's path with
  // it (`PATH_STATE`), so a model no longer at the path has been removed, never renamed away.
  "kernel/data/source-versions.ts": 1,
  // The live resource at the exact path a draft is saved at, to compare the draft with it (moved
  // from routes/authoring.ts by #330; Phase 24 M2 had already made it the shared `fits` check).
  "kernel/drafts.ts": 1,
  // The connector of the data source a task reads, at the exact path its extract or read names,
  // as deployed now: the task reads the source bound at that path (#588).
  "kernel/execution/tasks.ts": 1,
  "kernel/execution/runs.ts": 1,
  // The model that builds a derived table, at the table's own path: the table's name, already
  // followed through renames by `tableDetail`, is its model's path (#409).
  "kernel/models.ts": 1,
  "kernel/execution/triggers.ts": 2,
  // The path of the change being compared: what is there now.
  "kernel/pages/standing.ts": 1,
  "kernel/resolve.ts": 1,
  "kernel/resources.ts": 4,
  "routes/apps.ts": 2,
  "routes/execution.ts": 1,
  "routes/flows.ts": 3,
  "routes/interfaces.ts": 1,
  // The list of runs of what has the path now; a former path finds the runs that recorded it (#1246).
  "routes/operations.ts": 1,
  "routes/search.ts": 1,
  // The connector declared at a binding's own path, for the list and the binding form (#587).
  "routes/sources.ts": 1,
  // The widget of this exact path that the repository defines now: a version it defines is not removed.
  "routes/widgets.ts": 1,
  "routes/worker.ts": 3,
  // A failure alert's connection as declared now; a create refused only where something is at the
  // path now; a delete of the resource at exactly this path, and the kind of what is at exactly
  // that path before it is deleted: removing a role or a binding needs that kind's own permission.
  "routes/workspaces.ts": 5,
};

const root = fileURLToPath(new URL("../src", import.meta.url));

function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

/** How many queries in a file read the resource table by an exact path. */
function lookups(text: string): number {
  const queries = text.matchAll(
    /selectFrom\("resource(?: as \w+)?"\)[\s\S]*?\.execute(?:TakeFirst(?:OrThrow)?)?\(/g,
  );
  return [...queries].filter((query) => /\.where\("(?:\w+\.)?path", "=",/.test(query[0])).length;
}

test("no new query finds a resource by its exact path without saying why", () => {
  const found: Record<string, number> = {};
  for (const file of sources(root)) {
    const count = lookups(readFileSync(file, "utf8"));
    if (count > 0) found[file.slice(root.length + 1).replaceAll("\\", "/")] = count;
  }
  const more = Object.entries(found)
    .filter(([file, count]) => count > (ALLOWED[file] ?? 0))
    .map(([file, count]) => `${file}: ${count}, where ${ALLOWED[file] ?? 0} are allowed`);
  expect(more, "use resolveResource, or add the query to ALLOWED with its reason").toEqual([]);
  // The list only shrinks: a file that lost a query has its number brought down with it.
  const fewer = Object.entries(ALLOWED)
    .filter(([file, count]) => (found[file] ?? 0) < count)
    .map(([file, count]) => `${file}: ${found[file] ?? 0}, where ALLOWED still says ${count}`);
  expect(fewer, "bring ALLOWED down to what is there").toEqual([]);
});
