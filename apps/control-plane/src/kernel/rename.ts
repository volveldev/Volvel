import { sql } from "@volvel/db";
import { FOLDER_KIND, folderOfFilePath } from "@volvel/manifest";
import type { Trx } from "./audit.js";
import { nextRevision } from "./draft-revision.js";
import { conflict } from "./errors.js";

/**
 * What a workspace keeps under a resource's path, apart from the resource: a
 * connection's credential, a variable's value, a trigger's pause. A rename
 * carries each of these to the new path, in the same transaction, so that the
 * resource at its new path is the one it was.
 *
 * These are rewritten and not keyed by the resource's ID, because most of them
 * have to be there before the resource is: production refuses a deploy whose
 * connections are not bound yet. What is sealed in them (a credential, OAuth
 * tokens) is bound to the ID of its row, so a rename leaves it readable
 * (`execution/sealed.ts`). The workspace's default alert is rewritten below.
 *
 * `also` names the other columns of the table's key. When a row is already at
 * the new path, `clash` says which one stays:
 * - `none`: the table holds any number of rows for a path, so both stay, at the new path.
 * - `keep both`: the one at the new path is used, and the old one is left where
 *   it is and reported. It may hold a credential, and a rename destroys nothing.
 * - `drop old`: the old one goes. It is a cache or a short-lived note.
 */
interface PathState {
  table: string;
  column: string;
  also: string[];
  clash: "none" | "keep both" | "drop old";
  /** The key holds only for rows where this column is null: only two such rows clash. */
  whileNull?: string;
  /** What the row is, for the warning when both are kept. */
  what?: string;
}

export const PATH_STATE: PathState[] = [
  {
    table: "connection_binding",
    column: "path",
    also: [],
    clash: "keep both",
    what: "connection",
  },
  { table: "variable_value", column: "path", also: [], clash: "keep both", what: "value" },
  {
    table: "data_source_binding",
    column: "path",
    also: [],
    clash: "keep both",
    what: "data source",
  },
  {
    table: "connection_group_member",
    column: "group_path",
    also: ["key"],
    clash: "keep both",
    what: "connection group member",
  },
  { table: "trigger_pause", column: "path", also: ["node_id"], clash: "drop old" },
  { table: "webhook_refusal", column: "path", also: [], clash: "none" },
  { table: "health_check", column: "path", also: ["kind"], clash: "drop old" },
  { table: "connection_oauth_state", column: "path", also: [], clash: "drop old" },
  // An app has as many hostnames as it was given, each proved and in use: none is ever dropped.
  { table: "app_domain", column: "app_path", also: [], clash: "none" },
  // A change found in a data source that breaks an extract (decision 0026 §6) follows the extract.
  // One is open at a path. With one open at the new path, which was an earlier model's, the moved
  // one is dropped, and found again at the next read of the source's table. Those that are over stay.
  {
    table: "data_source_finding",
    column: "model_path",
    also: [],
    clash: "drop old",
    whileNull: "closed_at",
  },
  {
    table: "member_recent_item",
    column: "ref",
    also: ["member_id", "tenant_id", "kind"],
    clash: "drop old",
  },
];

/**
 * Columns that hold a path and are left as they are by a rename, each with why.
 * A test fails when a workspace table has a path column that is neither here
 * nor in `PATH_STATE`, so a new one cannot be forgotten.
 */
export const PATH_EXEMPT: Record<string, string> = {
  "resource.path": "the rename itself",
  "resource_version.path": "history: the path each version had",
  "resource_alias.path": "written by the rename: the path it had",
  "resource_draft.path": "carried by key, below",
  "resource_draft_history.path": "carried by key, below",
  "run.script_path": "history: the path it ran under. Runs are found by resource_id",
  "flow_run.flow_path": "history: the path it ran under. Flow runs are found by resource_id",
  "model_run.model_path": "history: the path it ran under. Model runs are found by resource_id",
  "pipeline_run.model_path":
    "history: the model asked for, by the path it had. Its model runs are found by resource_id",
  "model_freshness.model_path": "history: the path the model had when its table went stale",
  "model_run.table_path":
    "history: the path its derived table had when it ran. The table is found from the model's resource",
  "trigger_state.target_path":
    "a reference to the script or flow a trigger starts. The trigger's hook writes it from the trigger's body",
  "dashboard_widget_query.path":
    "the path as the dashboard wrote it, kept beside the key it named: a widget is followed by that key when the path no longer answers (phase 24 M1)",
};

/**
 * What a workspace keeps under a folder's path, not a resource's (decision 0031 §8): a pipeline's
 * pause, and the folders of models the assistant may run without asking. A deploy that moves every
 * resource out of a folder, as a folder's move does, carries each of these to the folder it moved
 * to, and the ones of every folder under it. A test fails when a column that holds a path is in
 * none of `PATH_STATE`, `FOLDER_STATE` and `PATH_EXEMPT`.
 */
export const FOLDER_STATE: {
  table: string;
  column: string;
  /** Only the rows whose column has this value: a pipeline's pause, not one of its models'. */
  only?: { column: string; value: string };
  what: string;
}[] = [
  {
    table: "trigger_pause",
    column: "path",
    only: { column: "node_id", value: "" },
    what: "a pipeline's pause",
  },
  {
    table: "assistant_unasked_folder",
    column: "path",
    what: "a folder of models the assistant may run without asking (#497)",
  },
];

/**
 * Carries what is kept by a folder's path to where the folder moved, for each folder that a
 * deploy's renames emptied: `inventory` to `stock` when `inventory/quote` became `stock/quote`
 * and nothing is left under `inventory/`. What is kept under a folder in it moves too
 * (`inventory/sub` to `stock/sub`). One already at the new path stays, and the old one goes.
 */
export async function moveFolderState(
  trx: Trx,
  workspaceId: string,
  renamed: readonly { from: string; to: string }[],
) {
  const moves = new Map<string, string>();
  for (const one of renamed) {
    const a = one.from.split("/");
    const b = one.to.split("/");
    // The folders the two paths are in, from the top, once the parts they end with alike are off.
    while (a.length > 1 && b.length > 1 && a.at(-1) === b.at(-1)) {
      a.pop();
      b.pop();
      moves.set(a.join("/"), b.join("/"));
    }
  }
  // The highest folder first: what is under it moves with it.
  const folders = [...moves].sort(([a], [b]) => a.split("/").length - b.split("/").length);
  const done = new Set<string>();
  for (const [from, to] of folders) {
    if ([...done].some((one) => from === one || from.startsWith(`${one}/`))) continue;
    if (from === to) continue;
    const left = await trx
      .selectFrom("resource")
      .select("path")
      .where("workspace_id", "=", workspaceId)
      .where(sql<string>`left(path, ${from.length + 1})`, "=", `${from}/`)
      .executeTakeFirst();
    if (left) continue;
    done.add(from);
    for (const state of FOLDER_STATE) {
      const table = sql.table(state.table);
      const column = sql.ref(state.column);
      const which = (alias: "t" | "x") =>
        state.only
          ? sql`and ${sql.ref(`${alias}.${state.only.column}`)} = ${state.only.value}`
          : sql``;
      const only = which("t");
      const moved = sql`(${to} || substr(t.${column}, ${from.length + 1}))`;
      const under = sql`(t.${column} = ${from} or left(t.${column}, ${from.length + 1}) = ${`${from}/`})`;
      // One already where it goes stays: the moved one goes.
      await sql`delete from ${table} t where t.workspace_id = ${workspaceId} and ${under} ${only}
        and exists (select 1 from ${table} x where x.workspace_id = t.workspace_id
          and x.${column} = ${moved} ${which("x")})`.execute(trx);
      await sql`update ${table} t set ${column} = ${moved}
        where t.workspace_id = ${workspaceId} and ${under} ${only}`.execute(trx);
    }
  }
}

/** A path no resource can have, for the middle of a swap. */
export const swapPath = (resourceId: string) => `~swap/${resourceId}`;
const isSwap = (path: string) => path.startsWith("~swap/");

/**
 * Carries everything kept under `from` to `to`. `data` is the transaction on
 * the tenant's tables, which may be another database. Returns what could not
 * be carried because the new path had its own, in words for whoever deploys.
 */
export async function renamePathState(
  trx: Trx,
  data: Trx,
  workspaceId: string,
  resource: { id: string; key: string; kind: string },
  from: string,
  to: string,
  /** The path the resource had before the swap began, when `from` is the middle of one. */
  was = from,
): Promise<string[]> {
  if (from === to) return [];
  const warnings: string[] = [];

  for (const state of PATH_STATE) {
    const table = sql.table(state.table);
    const column = sql.ref(state.column);
    const sameKey = sql.join(
      state.also.map((other) => sql`x.${sql.ref(other)} = t.${sql.ref(other)}`),
      sql` and `,
    );
    const open = state.whileNull ? sql.ref(state.whileNull) : undefined;
    const taken =
      state.clash === "none"
        ? sql`false`
        : sql`exists (
      select 1 from ${table} x
      where x.workspace_id = t.workspace_id and x.${column} = ${to}
      ${state.also.length > 0 ? sql`and ${sameKey}` : sql``}
      ${open ? sql`and x.${open} is null and t.${open} is null` : sql``}
    )`;
    if (state.clash === "drop old") {
      await sql`delete from ${table} t where t.workspace_id = ${workspaceId} and t.${column} = ${from} and ${taken}`.execute(
        trx,
      );
    }
    await sql`update ${table} t set ${column} = ${to} where t.workspace_id = ${workspaceId} and t.${column} = ${from} and not ${taken}`.execute(
      trx,
    );
    if (state.clash === "keep both" && !isSwap(to)) {
      const left = await sql<{
        n: string;
      }>`select count(*) as n from ${table} t where t.workspace_id = ${workspaceId} and t.${column} = ${from}`.execute(
        trx,
      );
      if (Number(left.rows[0]?.n ?? 0) > 0) {
        warnings.push(
          `${to} already had its own ${state.what} in this workspace, which is kept. The one ${was} had is still there under ${was}.`,
        );
      }
    }
  }

  // A folder's file names its folder (decision 0031): a pipeline renamed in the console moves its
  // file, and the folder's pause goes with it, as it did when the file was at the folder's path.
  // In the middle of a swap it is carried once, from where it was to where it goes.
  const folderFrom =
    resource.kind === FOLDER_KIND ? folderOfFilePath(isSwap(from) ? was : from) : undefined;
  const folderTo = resource.kind === FOLDER_KIND && !isSwap(to) ? folderOfFilePath(to) : undefined;
  if (folderFrom !== undefined && folderTo !== undefined && folderFrom !== folderTo) {
    const taken = await trx
      .selectFrom("trigger_pause")
      .select("path")
      .where("workspace_id", "=", workspaceId)
      .where("path", "=", folderTo)
      .where("node_id", "=", "")
      .executeTakeFirst();
    if (taken) {
      await trx
        .deleteFrom("trigger_pause")
        .where("workspace_id", "=", workspaceId)
        .where("path", "=", folderFrom)
        .where("node_id", "=", "")
        .execute();
    } else {
      await trx
        .updateTable("trigger_pause")
        .set({ path: folderTo })
        .where("workspace_id", "=", workspaceId)
        .where("path", "=", folderFrom)
        .where("node_id", "=", "")
        .execute();
    }
  }

  // The workspace's default alert names a script and a connection by path.
  const workspace = await trx
    .selectFrom("workspace")
    .select("failure_alert")
    .where("id", "=", workspaceId)
    .executeTakeFirst();
  const alert = workspace?.failure_alert;
  if (alert && (alert.notify === from || alert.script === from)) {
    await trx
      .updateTable("workspace")
      .set({
        failure_alert: JSON.stringify({
          ...alert,
          ...(alert.notify === from ? { notify: to } : {}),
          ...(alert.script === from ? { script: to } : {}),
        }),
      })
      .where("id", "=", workspaceId)
      .execute();
  }

  // A draft is of one resource: it follows it. A draft of something else at the new path is in the way.
  const blocking = await trx
    .selectFrom("resource_draft")
    .select("key")
    .where("workspace_id", "=", workspaceId)
    .where("path", "=", to)
    .where("key", "<>", resource.key)
    .executeTakeFirst();
  if (blocking && !isSwap(to)) {
    throw conflict(
      `There is a draft at ${to} in the console, of another resource. Deploy or delete that draft, then rename.`,
    );
  }
  await trx
    .updateTable("resource_draft")
    .set({ path: to, revision: nextRevision(workspaceId) })
    .where("workspace_id", "=", workspaceId)
    .where("key", "=", resource.key)
    .where("path", "=", from)
    .execute();
  await trx
    .updateTable("resource_draft_history")
    .set({ path: to })
    .where("workspace_id", "=", workspaceId)
    .where("key", "=", resource.key)
    .where("path", "=", from)
    .execute();

  if (resource.kind === "table") {
    // The table keeps its rows and takes the new name. The name it had is remembered, as when
    // a table says what it was renamed from.
    await data
      .updateTable("data_table")
      .set({
        name: to,
        ...(isSwap(to)
          ? {}
          : {
              previous_names: sql<
                string[]
              >`array_append(array_remove(array_remove(previous_names, ${to}), ${was}), ${was})`,
            }),
      })
      .where("workspace_id", "=", workspaceId)
      .where("name", "=", from)
      .where("resource_id", "=", resource.id)
      .execute();
    await sql`
      update data_column c set reference_table = ${to}
      from data_table t
      where c.table_id = t.id and t.workspace_id = ${workspaceId} and c.reference_table = ${from}
    `.execute(data);
  }
  return warnings;
}
