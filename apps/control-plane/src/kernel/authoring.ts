import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { ComposeError, composeBundle, SOURCE_KINDS, type UnsignedBundle } from "@volvel/compose";
import { newId, sql } from "@volvel/db";
import {
  asFolderFile,
  type Bundle,
  type BundleManifest,
  CORE_PREFIX,
  carriesCode,
  checkTable,
  DOC_KIND,
  type EnumValue,
  entryFor,
  enumValues,
  type FlowBody,
  folderPathProblem,
  jsonSchemaProblem,
  keyOf,
  movedFile,
  PLATFORM_EVENTS,
  rewriteReferences,
  type TableBody,
  type TableColumn,
  tableRowSchema,
  withFieldOrder,
  withRepositorySource,
} from "@volvel/manifest";
import { CORE_NODES } from "@volvel/nodes";
import { CORE_RANGE, SDK_VERSION } from "@volvel/sdk";
import { renameTables } from "@volvel/sql";
import { type Audit, type Db, mutate, type Principal, type Trx } from "./audit.js";
import {
  dashboardsNaming,
  type PageBody,
  queryPathsOf,
  renamedQuery,
} from "./dashboard-queries.js";
import { nextRevision } from "./draft-revision.js";
import { badRequest, conflict, HttpError, notFound } from "./errors.js";
import {
  dropPrepared,
  loadUpgradedBundle,
  type PreparedBundle,
  prepareBundle,
  recordBundle,
  storeBundle,
} from "./execution/bundles.js";
import { deployBundle, dropDrafts } from "./execution/deploy.js";
import type { ScriptBody } from "./execution/runs.js";
import { keepMarks } from "./execution/standing.js";
import { onTaskEnded, queueTask } from "./execution/tasks.js";
import { folderMoveOf } from "./folder-move.js";
import { isAccessKind } from "./grant-limits.js";
import type { WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { keyForNew, sourceWithKey } from "./keys.js";
import { INSTANCE_ROLES } from "./kinds.js";
import { keepsRepository, withoutMark } from "./repository-draft.js";
import { holdWorkspace, lockNewKeys, lockWorkspace } from "./workspace-lock.js";

/**
 * Resources written in the console.
 *
 * A save is a draft, kept beside the workspace and changing nothing that
 * runs. Deploying composes the drafts with the workspace's bundle into a new
 * bundle and activates it through the same deploy the CLI uses. So what a
 * workspace runs is always one bundle, and rolling back, promoting, cloning
 * and exporting need to know nothing about drafts.
 */

/** The SDK that console-written code is compiled against: the control plane's own. */
const sdkEntry = fileURLToPath(import.meta.resolve("@volvel/sdk"));

/**
 * Whether a manifest carries source, and so needs the permission to write code: a script, a
 * connector or a trigger source always, and a model when it is a code model (decision 0017),
 * which its body says. Without the body, only the kinds that always carry it.
 */
export const isCodeKind = (kind: string, body?: unknown) =>
  SOURCE_KINDS.includes(kind) || (body !== undefined && carriesCode(kind, body));

export interface DraftInput {
  path: string;
  kind: string;
  schemaVersion: number;
  body: Record<string, unknown>;
  /** A draft that removes the resource when deployed. */
  deleted?: boolean | undefined;
  /** The revision the draft was at when it was opened. A save from an older one is refused. */
  revision?: number | undefined;
  /**
   * The path the resource is to have once this is deployed, when that is not the path it
   * has: a rename. The draft is then at that path, and the resource keeps its key.
   */
  moveTo?: string | undefined;
  /** What people read. Null takes it away. Left as it is when not given. */
  title?: string | null | undefined;
  /**
   * With a rename of a query: also draft the console's dashboards that name its path, with the
   * new one. Left to a caller who may write any resource, since it drafts resources beyond the query.
   */
  renameDashboards?: boolean | undefined;
  /** A create: refused, as `path_taken`, when the path holds a draft or a deployed resource. */
  create?: boolean | undefined;
  /**
   * For the platform's own writes that replace a draft on purpose, and keep what it held in the
   * history: restoring an earlier version, and the dashboards a query rename drafts. Never given
   * by a route's caller.
   */
  replace?: boolean | undefined;
  /**
   * This save is all that its transaction does. Of a draft that is there already, it then takes
   * the draft alone and not the workspace, so nobody who types waits for a deploy.
   */
  alone?: boolean | undefined;
  /**
   * The key it had, for a draft that comes back from its history. Read when nothing has it now:
   * a new resource gets it back when it is still free.
   */
  hadKey?: string | undefined;
}

export const PRODUCTION_REFUSAL =
  "Resources are edited in a dev workspace and reach production by promotion.";

/** Drafts are for dev workspaces: production changes by deploy and promotion only. */
export async function devWorkspace(db: Db | Trx, workspace: WorkspaceRef) {
  const row = await db
    .selectFrom("workspace")
    .select(["type", "active_bundle_id"])
    .where("id", "=", workspace.id)
    .executeTakeFirstOrThrow();
  if (row.type !== "dev") {
    throw new HttpError(409, "production_workspace", PRODUCTION_REFUSAL);
  }
  return row;
}

/**
 * The guard for a direct write to a resource (`PUT` and `DELETE` on a path). A production
 * workspace changes by a deploy or a promotion, which write through the kernel and not through
 * this. A code-managed resource is kept in the repository, so no one writes or deletes it
 * directly, nor makes one. A console-managed one may be written directly by a person whose role
 * may promote to the workspace (`mayDeploy`, from `promotion:write`). The same rule as
 * `devWorkspace`, so they answer alike.
 */
export async function refuseDirectProductionWrite(
  db: Db | Trx,
  workspace: WorkspaceRef,
  write: {
    mayDeploy: () => Promise<boolean>;
    /** The paths the write touches: where it puts the resource, and where it moves it from. */
    paths: string[];
    /** The ownership the write gives. None for a delete. */
    ownership?: "code" | "ui" | undefined;
  },
) {
  const row = await db
    .selectFrom("workspace")
    .select("type")
    .where("id", "=", workspace.id)
    .executeTakeFirstOrThrow();
  if (row.type === "dev") return;
  const held = await db
    .selectFrom("resource")
    .select("ownership")
    .where("workspace_id", "=", workspace.id)
    .where("path", "in", write.paths)
    .execute();
  if (write.ownership === "code" || held.some((one) => one.ownership === "code")) {
    throw new HttpError(
      409,
      "production_workspace",
      "A code-managed resource is kept in the repository and changes in production by a deploy.",
    );
  }
  if (!(await write.mayDeploy()))
    throw new HttpError(409, "production_workspace", PRODUCTION_REFUSAL);
}

/** The bundle a workspace is running, or nothing for a workspace never deployed to. */
export async function activeBundle(kernel: Kernel, db: Db | Trx, workspaceId: string) {
  const row = await db
    .selectFrom("workspace")
    .innerJoin("bundle", "bundle.id", "workspace.active_bundle_id")
    .select(["bundle.id", "bundle.storage_key", "bundle.version"])
    .where("workspace.id", "=", workspaceId)
    .executeTakeFirst();
  return row ? { ...row, content: await loadUpgradedBundle(kernel, row) } : undefined;
}

/**
 * What the workspace is running, code-managed and console-managed, with its saved drafts laid
 * over it by key: the definitions a script written there may name. A draft that deletes a
 * resource takes it out. Only what the type declarations are written from is read.
 */
export async function namedResources(
  kernel: Kernel,
  db: Db | Trx,
  workspaceId: string,
): Promise<{ kind: string; path: string; body: Record<string, unknown> }[]> {
  return (await stateOfResources(kernel, db, workspaceId)).map(({ kind, path, body }) => ({
    kind,
    path,
    body,
  }));
}

/**
 * `namedResources`, each with where it stands: `deployed` when the bundle the workspace runs
 * holds it, `draft` when a saved draft is laid over it or makes it. The draft's body wins.
 */
export async function stateOfResources(
  kernel: Kernel,
  db: Db | Trx,
  workspaceId: string,
): Promise<
  {
    kind: string;
    path: string;
    body: Record<string, unknown>;
    draft: boolean;
    deployed: boolean;
  }[]
> {
  const active = await activeBundle(kernel, db, workspaceId);
  const byKey = new Map<
    string,
    {
      kind: string;
      path: string;
      body: Record<string, unknown>;
      draft: boolean;
      deployed: boolean;
    }
  >();
  for (const manifest of active?.content.manifests ?? []) {
    byKey.set(keyOf(manifest), {
      kind: manifest.kind,
      path: manifest.path,
      body: manifest.body,
      draft: false,
      deployed: true,
    });
  }
  const drafts = await db
    .selectFrom("resource_draft")
    .select(["key", "kind", "path", "body", "deleted"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  for (const draft of drafts) {
    if (draft.deleted) byKey.delete(draft.key);
    else {
      byKey.set(draft.key, {
        kind: draft.kind,
        path: draft.path,
        body: draft.body as Record<string, unknown>,
        draft: true,
        deployed: byKey.get(draft.key)?.deployed ?? false,
      });
    }
  }
  return [...byKey.values()];
}

/** The parts of the flow contracts a caller may be refused one by one. */
export const CONTRACT_PARTS = [
  "events",
  "flows",
  "tables",
  "connections",
  "groups",
  "roles",
] as const;
export type ContractPart = (typeof CONTRACT_PARTS)[number];

const OBJECT_SCHEMA = { type: "object" } as const;
const schemaOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : { ...OBJECT_SCHEMA };

/**
 * What the flow editor offers from the workspace, in one read: its scripts with their input and
 * output, its events, flows and tables, the core nodes it could add, the connections it names, and
 * the groups and roles an approval may name. Deployed and drafts together, as `namedResources`
 * lays them, so a script someone is writing can be picked at once. Schemas and names only: no
 * run data, and for a connection no configuration or credential.
 *
 * `allowed` says which parts the caller may see. A part the caller may not see is empty and is
 * listed in `withheld`, so the editor can say so rather than show an empty workspace.
 */
export async function flowContracts(
  kernel: Kernel,
  db: Db | Trx,
  workspaceId: string,
  allowed: Readonly<Record<ContractPart, boolean>> = {
    events: true,
    flows: true,
    tables: true,
    connections: true,
    groups: true,
    roles: true,
  },
) {
  const resources = await stateOfResources(kernel, db, workspaceId);
  const byPath = (kind: string) =>
    resources.filter((one) => one.kind === kind).sort((a, b) => a.path.localeCompare(b.path));
  const state = (one: { draft: boolean; deployed: boolean }) => ({
    draft: one.draft,
    deployed: one.deployed,
  });
  const textOf = (body: Record<string, unknown>) =>
    typeof body.description === "string" ? body.description : "";

  const scripts = byPath("script").map((one) => {
    const body = one.body as Partial<ScriptBody> & {
      node?: { label: string; icon?: string; category?: string; takes?: string[] };
    };
    const uses = body.uses;
    return {
      path: one.path,
      description: textOf(one.body),
      input: schemaOf(body.input),
      output: schemaOf(body.output),
      node: body.node
        ? {
            label: body.node.label,
            ...(body.node.icon ? { icon: body.node.icon } : {}),
            ...(body.node.category ? { category: body.node.category } : {}),
            ...(body.node.takes ? { takes: [...body.node.takes] } : {}),
          }
        : null,
      uses: {
        connections: uses?.connections ?? [],
        connectionGroups: uses?.connectionGroups ?? [],
        secrets: uses?.secrets ?? [],
        variables: uses?.variables ?? [],
        events: uses?.events ?? [],
        tables: uses?.tables ?? [],
        sources: uses?.sources ?? [],
      },
      ...state(one),
    };
  });
  const present = new Set(scripts.map((one) => one.path));
  const coreNodes = CORE_NODES.filter((one) => !present.has(one.path)).map((one) => ({
    path: one.path,
    description: one.description,
    input: one.input,
    output: one.output,
    node: { label: one.label, icon: one.icon, category: "Core", takes: [...one.takes] },
  }));

  const events = allowed.events
    ? [
        ...byPath("event").map((one) => ({
          name: one.path,
          description: textOf(one.body),
          payload: schemaOf((one.body as { payload?: unknown }).payload),
          source: "workspace" as const,
          ...state(one),
        })),
        ...PLATFORM_EVENTS.map((one) => ({
          name: one.name,
          description: one.description,
          payload: one.schema,
          source: "platform" as const,
          draft: false,
          deployed: true,
        })),
      ]
    : [];

  const flows = allowed.flows
    ? byPath("flow").map((one) => {
        const body = one.body as unknown as FlowBody;
        const triggers = Object.values(body.nodes ?? {}).flatMap((node) =>
          node.type === "trigger" ? [node.trigger] : [],
        );
        const manual = triggers.find((trigger) => trigger.type === "manual");
        return {
          path: one.path,
          description: textOf(one.body),
          starts: triggers.map((trigger) => trigger.type),
          input: manual?.type === "manual" ? (manual.input ?? null) : null,
          output: body.output ?? null,
          ...state(one),
        };
      })
    : [];

  const tables = allowed.tables
    ? byPath("table").map((one) => {
        const columns = ((one.body as { columns?: Record<string, TableColumn> }).columns ??
          {}) as Record<string, TableColumn>;
        return {
          path: one.path,
          description: textOf(one.body),
          columns: Object.entries(columns).map(([name, column]) => ({
            name,
            type: column.type,
            required: column.required === true,
            description: column.description ?? "",
            ...(column.values
              ? { values: enumValues(column.values).map((value: EnumValue) => value.value) }
              : {}),
            ...(column.references ? { references: column.references } : {}),
          })),
          row: tableRowSchema(columns),
          ...state(one),
        };
      })
    : [];

  const connections = allowed.connections
    ? byPath("connection").map((one) => ({
        path: one.path,
        connector: String((one.body as { connector?: unknown }).connector ?? ""),
        description: textOf(one.body),
        ...state(one),
      }))
    : [];

  const owner = await db
    .selectFrom("workspace")
    .select("tenant_id")
    .where("id", "=", workspaceId)
    .executeTakeFirstOrThrow();
  const groups = allowed.groups
    ? await db
        .selectFrom("principal_group")
        .select(["key", "name"])
        .where("tenant_id", "=", owner.tenant_id)
        .orderBy("name")
        .execute()
    : [];
  const roleRows = allowed.roles
    ? await db
        .selectFrom("role")
        .select("name")
        .where((eb) => eb.or([eb("tenant_id", "=", owner.tenant_id), eb("tenant_id", "is", null)]))
        .where((eb) =>
          eb.or([eb("workspace_id", "is", null), eb("workspace_id", "=", workspaceId)]),
        )
        .where("name", "not in", [...INSTANCE_ROLES])
        .orderBy("name")
        .execute()
    : [];
  const roles = [...new Set(roleRows.map((one) => one.name))].map((name) => ({ name }));

  return {
    scripts,
    coreNodes,
    events,
    flows,
    tables,
    groups,
    roles,
    connections,
    withheld: CONTRACT_PARTS.filter((part) => !allowed[part]),
  };
}

/**
 * What a workspace runs, as one text that is another after every deploy and every write of a
 * resource. What was made from what a workspace runs still holds while this is the same.
 */
export async function whatRuns(db: Db | Trx, workspaceId: string): Promise<string> {
  const { rows } = await sql<{ stamp: string }>`
    select concat(w.active_bundle_id, ' ', (
      select md5(string_agg(r.id || ' ' || r.version, ',' order by r.id))
      from resource r where r.workspace_id = w.id
    )) as stamp
    from workspace w where w.id = ${workspaceId}
  `.execute(db);
  return rows[0]?.stamp ?? "";
}

/** The workspace runs something else than what a bundle was made from: it has to be made again. */
export class RunsAnother extends Error {
  constructor() {
    super("The workspace was deployed to while a bundle was made from what it ran.");
  }
}

/** How often a bundle is made with the workspace free, before it is made with the workspace held. */
const MADE_FREE = 3;

/**
 * Makes something from what the workspace runs, and takes the workspace for the deploy of it. It
 * is made before the workspace is taken, because it is slow (code is compiled, the object store is
 * written) and others write there meanwhile. Once the workspace is taken, what it runs is compared
 * with what it ran: after another deploy it is made again, so that no deploy undoes another
 * (#1076). After a few times it is made with the workspace held, so that it ends.
 *
 * `make` changes nothing in the database but what a savepoint takes back. `still` says whether
 * what it read beside what runs, such as the drafts, still holds. `drop` removes what a try that
 * is given up left outside the database.
 */
async function onWhatRuns<T>(
  trx: Trx,
  workspaceId: string,
  make: () => Promise<T>,
  {
    still = async () => true,
    drop,
  }: { still?: (made: T) => Promise<boolean>; drop: (made: T) => Promise<void> },
): Promise<T> {
  for (let tried = 1; tried <= MADE_FREE; tried += 1) {
    await sql`savepoint made_free`.execute(trx);
    const ran = await whatRuns(trx, workspaceId);
    try {
      const made = await make();
      await lockWorkspace(trx, workspaceId);
      if ((await whatRuns(trx, workspaceId)) === ran && (await still(made))) return made;
      await drop(made);
    } catch (error) {
      // Read halfway through another deploy, it may be wrong for that alone.
      if (!(error instanceof HttpError)) throw error;
      if ((await whatRuns(trx, workspaceId)) === ran) throw error;
    }
    // Lets the workspace go again, with everything else taken since.
    await sql`rollback to savepoint made_free`.execute(trx);
  }
  await lockWorkspace(trx, workspaceId);
  return await make();
}

/** A base for a workspace with no bundle yet: no resources and no code. */
const emptyBase = (): UnsignedBundle => ({
  formatVersion: 1,
  sdkVersion: SDK_VERSION,
  core: CORE_RANGE,
  manifests: [],
  code: "",
});

/** The refusal of a create at a path that holds something, in the editor's words. */
export function pathTaken(path: string, kind: string): HttpError {
  return new HttpError(
    409,
    "path_taken",
    `${path} is the path of ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind.replaceAll("_", " ")}. Choose another path, or open that one.`,
  );
}

/**
 * A draft's body as it is saved, checked as `saveDraft` checks it: the kind's schema, a flow or a
 * page held with only unfinished steps, and a table as its deploy checks it. Throws the editor's
 * refusal. The assistant's draft tools check a body with this before proposing it (#266).
 */
export function checkedDraftBody(
  kernel: Kernel,
  workspace: WorkspaceRef,
  input: Pick<DraftInput, "kind" | "schemaVersion" | "body" | "deleted" | "path">,
  key: string,
): Record<string, unknown> {
  const path = input.path;
  // A folder's file is at `<folder>/folder`, and no other kind's path ends there (decision 0031).
  const placed = folderPathProblem(input.kind, path);
  if (placed && !input.deleted) {
    throw badRequest("The manifest is not valid.", [{ path: "/path", message: placed }]);
  }
  // Code is named in the bundle by the key, so that a rename leaves it as it is.
  const body = isCodeKind(input.kind, input.body)
    ? { ...input.body, entry: entryFor(input.kind, key) }
    : input.body;
  if (!input.deleted) {
    if (isCodeKind(input.kind, input.body) && !body.source) {
      throw badRequest("The manifest is not valid.", [
        { path: "/body/source", message: "is required for a resource written in the console" },
      ]);
    }
    const validation = kernel.kinds.validateManifest({
      kind: input.kind,
      schemaVersion: input.schemaVersion,
      path,
      workspace: workspace.slug,
      ownership: "ui",
      body,
    });
    // A page is built a step at a time: a draft holds an action that has no steps yet, as it holds
    // other unfinished things. The checks of the page say it, and publishing refuses it.
    // So does a step whose script, flow, page or table is not chosen yet: its field is empty.
    const unfinished = (issue: { path: string; message: string }) =>
      (/\/steps$/.test(issue.path) && issue.message === "must NOT have fewer than 1 items") ||
      (/\/steps\/\d+\/[^/]+$/.test(issue.path) && issue.message === "is empty: it needs a value");
    // A flow is built a step at a time as well: one step with a field not yet chosen (the script
    // it runs, the event it waits for) is held in the draft, and a deploy refuses it. What is
    // refused here is a body that is not a flow at all, or a fault outside its steps.
    const unfinishedFlow = (issue: { path: string }) =>
      /^\/(body\/)?nodes\/[^/]+(\/|$)/.test(issue.path);
    if (
      !validation.ok &&
      !(
        ((input.kind === "interface" || input.kind === "dashboard") &&
          validation.issues.every(unfinished)) ||
        (input.kind === "flow" && isFlowShaped(body) && validation.issues.every(unfinishedFlow))
      )
    ) {
      throw badRequest("The manifest is not valid.", validation.issues);
    }
    // A table is checked as its deploy checks it, so a column that could never be made is said
    // where it was typed. What depends on the other tables (a reference, a row rule's path) is
    // checked when it is deployed, with every draft in place.
    if (input.kind === "table") {
      const issues = checkTable(body as unknown as TableBody);
      if (issues.length > 0) throw badRequest("The table's definition is not valid.", issues);
    }
  }

  return body;
}

/**
 * Takes the draft at a path when it is at this revision still, and says whether it was. Where it is
 * not, nothing stays taken: a draft that this waited for, and that another save changed meanwhile,
 * is no answer to the query and is locked by it all the same. Kept, that lock would stop a deploy
 * that removes the draft, while the save waits for that deploy.
 */
async function heldAt(trx: Trx, workspaceId: string, path: string, revision: number) {
  await sql`savepoint vx_draft`.execute(trx);
  const draft = await trx
    .selectFrom("resource_draft")
    .select("key")
    .where("workspace_id", "=", workspaceId)
    .where("path", "=", path)
    .where("revision", "=", revision)
    .forUpdate()
    .executeTakeFirst();
  if (!draft) await sql`rollback to savepoint vx_draft`.execute(trx);
  await sql`release savepoint vx_draft`.execute(trx);
  return draft !== undefined;
}

export async function saveDraft(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  input: DraftInput,
) {
  const free =
    input.alone &&
    input.revision !== undefined &&
    !input.deleted &&
    (input.moveTo ?? input.path) === input.path &&
    (await heldAt(trx, workspace.id, input.path, input.revision));
  // A deploy that runs removes the draft at the revision it deploys, which this is no more. One
  // that has removed it already was waited for above, and this save is refused below.
  if (!free) await holdWorkspace(trx, workspace.id);
  await devWorkspace(trx, workspace);
  // A draft that kept its resource the repository's (a folder's move), saved again from an editor,
  // is the console's change: it takes the resource over, as any other draft of it does.
  input = { ...input, body: withoutMark(input.body) };
  if (input.path.startsWith(CORE_PREFIX)) {
    throw badRequest("The manifest is not valid.", [
      {
        path: "/path",
        message: `paths under ${CORE_PREFIX} are kept for Volvel's own nodes. Choose another path`,
      },
    ]);
  }
  const there = async () => ({
    resource: await trx
      .selectFrom("resource")
      .select(["kind", "ownership", "key"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", input.path)
      .executeTakeFirst(),
    existing: await trx
      .selectFrom("resource_draft")
      .selectAll()
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", input.path)
      .forUpdate()
      .executeTakeFirst(),
  });
  let { resource, existing } = await there();
  if (!resource && !existing) {
    // Something new. What was made at this path while this waited is what the draft is of.
    await lockNewKeys(trx, workspace.id);
    ({ resource, existing } = await there());
  }
  // A create never overwrites: the path must hold neither a draft nor a deployed resource.
  if (input.create && (existing || resource)) {
    throw pathTaken(input.path, existing?.kind ?? resource?.kind ?? input.kind);
  }
  // The draft is of the resource at its path, or of a new one. A new one takes the path as its
  // key, unless that is the key of a resource that was renamed away from it (#1078).
  const key =
    existing?.key ??
    resource?.key ??
    (await keyForNew(trx, workspace.id, input.path, input.hadKey));
  // A rename: the draft moves to the path the resource is to have. Nothing else may be there.
  const path = input.moveTo ?? input.path;
  if (path !== input.path) {
    if (path.startsWith(CORE_PREFIX)) {
      throw badRequest("The manifest is not valid.", [
        {
          path: "/path",
          message: `paths under ${CORE_PREFIX} are kept for Volvel's own nodes`,
        },
      ]);
    }
    const there =
      (await trx
        .selectFrom("resource")
        .select(["kind", "key"])
        .where("workspace_id", "=", workspace.id)
        .where("path", "=", path)
        .executeTakeFirst()) ??
      (await trx
        .selectFrom("resource_draft")
        .select(["kind", "key"])
        .where("workspace_id", "=", workspace.id)
        .where("path", "=", path)
        .executeTakeFirst());
    if (there && there.key !== key) {
      throw new HttpError(
        409,
        "path_taken",
        `${path} is the path of ${/^[aeiou]/.test(there.kind) ? "an" : "a"} ${there.kind.replaceAll("_", " ")}. Choose another, or rename that one first.`,
      );
    }
  }
  if (input.kind === DOC_KIND && !input.deleted && typeof input.body.source === "string") {
    const source = await sourceWithKey(trx, workspace.id, input.body.source, { key, path });
    input = { ...input, body: { ...input.body, source } };
  }
  const body = checkedDraftBody(kernel, workspace, { ...input, path }, key);

  if (resource && resource.kind !== input.kind) {
    throw conflict(`${input.path} is a ${resource.kind}. A resource cannot change kind.`);
  }
  // Nothing is deployed at this path. A draft here is of a new resource, or of one that a rename
  // moves here (#780): there is nothing here to delete, only the draft. `deleteAt` deletes it.
  if (input.deleted && !resource) {
    if (!existing) throw notFound(`The resource at ${input.path}`);
    const was = await deployedPathOf(trx, workspace.id, existing.key);
    throw conflict(
      was
        ? `${input.path} is only a draft: it renames ${was}. Delete the draft, and ${was} stays as it is deployed.`
        : `${input.path} was never deployed: it is only a draft. Delete the draft instead.`,
    );
  }
  // A draft of this resource is at another path: it renames it. That is its draft. A second
  // draft of the same resource here would be refused by the database (one draft per key).
  if (resource && !existing) {
    const moved = await trx
      .selectFrom("resource_draft")
      .select("path")
      .where("workspace_id", "=", workspace.id)
      .where("key", "=", resource.key)
      .executeTakeFirst();
    if (moved) {
      throw conflict(
        `A draft renames ${input.path} to ${moved.path}. Change the draft at ${moved.path}, or delete that draft first.`,
      );
    }
  }
  if (input.deleted && resource?.ownership === "code") {
    throw conflict(
      `${input.path} is managed in the repository. Remove it there, or take it over first.`,
    );
  }

  // A draft is shared by everyone who may write the workspace. Whoever saves says which draft
  // they were looking at (its revision), or that they make a new one (`create`, or a first draft
  // over a deployed resource, which has none yet). A save that says nothing over a draft someone
  // has made since, or one that names a draft that is gone, is a conflict, never an overwrite.
  if (existing && input.revision === undefined && !input.replace) {
    throw new HttpError(
      409,
      "draft_changed",
      input.kind === "doc"
        ? "Someone else saved this page after you opened it. Reload it, then make your change again."
        : "Someone else saved this draft after you opened it. Reload it, then make your change again.",
    );
  }
  if (existing && input.revision !== undefined && input.revision !== existing.revision) {
    throw new HttpError(
      409,
      "draft_changed",
      "Someone else saved this draft after you opened it. Reload it, then make your change again.",
    );
  }
  if (!existing && input.revision !== undefined) {
    throw new HttpError(
      409,
      "draft_changed",
      "This draft was discarded or deployed after you opened it. Reload it, then make your change again.",
    );
  }
  const values = {
    kind: input.kind,
    schema_version: input.schemaVersion,
    path,
    // No title is kept as "", apart from a draft that does not speak of the title at all.
    ...(input.title !== undefined ? { title: input.title ?? "" } : {}),
    body: JSON.stringify(body),
    deleted: input.deleted === true,
    updated_by_type: principal.type,
    updated_by_id: principal.id,
    updated_at: new Date(),
  };
  // What this save replaces is kept, so that no earlier text is lost.
  if (existing) await keepInHistory(trx, existing, "replaced");
  const row = existing
    ? await trx
        .updateTable("resource_draft")
        .set({
          ...values,
          revision: path === input.path ? sql`revision + 1` : nextRevision(workspace.id),
        })
        .where("workspace_id", "=", workspace.id)
        .where("path", "=", input.path)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await trx
        .insertInto("resource_draft")
        .values({
          tenant_id: workspace.tenantId,
          workspace_id: workspace.id,
          key,
          revision: nextRevision(workspace.id),
          ...values,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
  await audit({
    action: "resource.draft_saved",
    targetType: "resource",
    targetId: input.path,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    // The source is not copied into the audit log: the draft and then the bundle hold it.
    details: {
      kind: input.kind,
      revision: row.revision,
      deleted: row.deleted,
      ...(path !== input.path ? { renamedFrom: input.path } : {}),
    },
  });
  // A query renamed: the dashboards made in the console that name its path are drafted with the
  // new one, in this same transaction. A dashboard from the repository is changed there.
  if (input.renameDashboards && input.kind === "query" && !input.deleted && path !== input.path) {
    for (const dashboard of await dashboardsNaming(trx, workspace.id, input.path)) {
      if (dashboard.ownership === "code") continue;
      await saveDraft(kernel, trx, audit, workspace, principal, {
        replace: true,
        path: dashboard.path,
        kind: dashboard.kind,
        schemaVersion: dashboard.schemaVersion,
        body: renamedQuery(dashboard.kind, dashboard.body, input.path, path) as unknown as Record<
          string,
          unknown
        >,
      });
    }
  }
  return { draft: row, takesOver: resource?.ownership === "code" };
}

/** Where the resource of a key is deployed, if it is. */
async function deployedPathOf(trx: Trx, workspaceId: string, key: string) {
  const row = await trx
    .selectFrom("resource")
    .select("path")
    .where("workspace_id", "=", workspaceId)
    .where("key", "=", key)
    .executeTakeFirst();
  return row?.path;
}

/**
 * Deleting what is at a path, as a person sees it there (#780). Where a resource is deployed at
 * the path, a draft that deletes it is saved. Where nothing is deployed at the path, what is
 * there is only a draft: of a new resource, or of one that a rename moves there. That draft is
 * deleted, and kept in its history. A renamed resource keeps the path it is deployed at, as it
 * is deployed there. A folder deleted in one step (a pipeline, a folder of pages) gives each of
 * its resources here.
 */
export async function deleteAt(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  input: DraftInput,
): Promise<{ deleted: "resource" | "draft"; path: string }> {
  await holdWorkspace(trx, workspace.id);
  const here = await trx
    .selectFrom("resource")
    .select("id")
    .where("workspace_id", "=", workspace.id)
    .where("path", "=", input.path)
    .executeTakeFirst();
  if (!here) {
    const draft = await trx
      .selectFrom("resource_draft")
      .select("path")
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", input.path)
      .executeTakeFirst();
    if (draft) {
      await discardDraft(trx, audit, workspace, input.path, { revision: input.revision });
      return { deleted: "draft", path: input.path };
    }
    // Its draft went with another deleted in this same step (a rename of a folder is deleted
    // whole): it is in the history, kept at this transaction's time.
    const gone = await trx
      .selectFrom("resource_draft_history")
      .select("id")
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", input.path)
      .where("reason", "=", "set_aside")
      .where("kept_at", "=", sql<Date>`now()`)
      .executeTakeFirst();
    if (gone) return { deleted: "draft", path: input.path };
  }
  const saved = await saveDraft(kernel, trx, audit, workspace, principal, {
    ...input,
    deleted: true,
  });
  return { deleted: "resource", path: saved.draft.path };
}

/** A body that is a flow's graph: steps by name, and the edges between them. */
function isFlowShaped(body: Record<string, unknown>) {
  const nodes = body.nodes;
  return (
    typeof nodes === "object" &&
    nodes !== null &&
    !Array.isArray(nodes) &&
    Array.isArray(body.edges)
  );
}

/** How many earlier versions are kept of one draft. */
const DRAFT_HISTORY_KEPT = 30;

type DraftRow = {
  tenant_id: string;
  workspace_id: string;
  key: string;
  path: string;
  kind: string;
  schema_version: number;
  body: Record<string, unknown>;
  deleted: boolean;
  revision: number;
  updated_by_type: string;
  updated_by_id: string | null;
  updated_at: Date;
};

/** Keeps a draft as it stands in its history, and lets the oldest go beyond the limit. */
export async function keepInHistory(trx: Trx, draft: DraftRow, reason: "replaced" | "set_aside") {
  await trx
    .insertInto("resource_draft_history")
    .values({
      id: newId(),
      tenant_id: draft.tenant_id,
      workspace_id: draft.workspace_id,
      key: draft.key,
      path: draft.path,
      kind: draft.kind,
      schema_version: draft.schema_version,
      body: JSON.stringify(draft.body),
      deleted: draft.deleted,
      revision: draft.revision,
      reason,
      saved_by_type: draft.updated_by_type,
      saved_by_id: draft.updated_by_id,
      saved_at: draft.updated_at,
    })
    .execute();
  await sql`
    delete from resource_draft_history where id in (
      select id from resource_draft_history
      where workspace_id = ${draft.workspace_id} and key = ${draft.key}
      order by kept_at desc, revision desc offset ${DRAFT_HISTORY_KEPT}
    )
  `.execute(trx);
}

/**
 * Sets a draft aside: it stops being a draft, and is kept whole in its history. With `revision`,
 * only the draft at that revision: one saved since is refused (`changed`, or the editor's
 * `draft_changed` words). The revision is read under the workspace's hold, so the locks are taken
 * in the order every draft write takes them (#381: read before it, they deadlocked with a save).
 */
export async function discardDraft(
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  path: string,
  options: { revision?: number | undefined; changed?: (() => Error) | undefined } = {},
) {
  await holdWorkspace(trx, workspace.id);
  if (options.revision !== undefined) {
    const now = await trx
      .selectFrom("resource_draft")
      .select("revision")
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .forUpdate()
      .executeTakeFirst();
    if (!now || now.revision !== options.revision) {
      throw (
        options.changed?.() ??
        new HttpError(
          409,
          "draft_changed",
          "Someone else saved this draft after you opened it. Reload it, then make your change again.",
        )
      );
    }
  }
  const removed = await setAside(trx, audit, workspace, path);
  // A draft of a folder's move: the move's other drafts go with it, so no half of it is left.
  await setAsideMove(trx, audit, workspace, removed);
  // The draft that renamed a query drafted the console's dashboards that name it. They are
  // set aside with it: a dashboard naming the new path whose deployed one names the old path
  // is one the rename drafted, and is not left naming a path that is no longer there.
  if (removed.kind !== "query") return;
  const was = await trx
    .selectFrom("resource")
    .select("path")
    .where("workspace_id", "=", workspace.id)
    .where("key", "=", removed.key)
    .executeTakeFirst();
  if (!was || was.path === removed.path) return;
  for (const dashboard of await dashboardsNaming(trx, workspace.id, removed.path)) {
    if (!dashboard.drafted) continue;
    const deployed = await trx
      .selectFrom("resource")
      .select("body")
      .where("workspace_id", "=", workspace.id)
      .where("key", "=", dashboard.key)
      .executeTakeFirst();
    const before = deployed
      ? queryPathsOf(dashboard.kind, deployed.body as unknown as PageBody)
      : undefined;
    if (!deployed || !before || !dashboard.widgets.some((id) => before.get(id) === was.path))
      continue;
    // Only the draft the rename wrote, as it wrote it: one changed since is someone's work, and
    // is kept (it then names a path that is gone, and runs by the key recorded for it).
    const written = renamedQuery(
      dashboard.kind,
      deployed.body as unknown as PageBody,
      was.path,
      removed.path,
    );
    if (JSON.stringify(dashboard.body) !== JSON.stringify(written)) continue;
    await setAside(trx, audit, workspace, dashboard.path);
  }
}

/**
 * Sets aside the rest of the folder move a draft was part of (decision 0031 §8): each draft that
 * moves another resource from the same folder to the same new one, and each draft that rewrote a
 * reference to a moved path and is still as the move wrote it. A draft changed since is someone's
 * work, and is kept. A rename inside one folder is no folder's move, and takes nothing with it.
 */
async function setAsideMove(
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  removed: { key: string; path: string; deleted: boolean },
) {
  if (removed.deleted) return;
  const deployed = await trx
    .selectFrom("resource")
    .select(["key", "path", "kind", "body"])
    .where("workspace_id", "=", workspace.id)
    .where("path", "not like", `${CORE_PREFIX}%`)
    .execute();
  const was = deployed.find((row) => row.key === removed.key);
  if (!was || was.path === removed.path) return;
  const move = folderMoveOf(was.path, removed.path);
  if (!move) return;
  const drafts = await trx
    .selectFrom("resource_draft")
    .select(["key", "path", "kind", "body", "deleted"])
    .where("workspace_id", "=", workspace.id)
    .execute();
  const byKey = new Map(deployed.map((row) => [row.key, row]));
  const moved = new Map<string, string>([[was.path, removed.path]]);
  const renames = drafts.filter((draft) => {
    const before = byKey.get(draft.key);
    if (!before || draft.deleted || !before.path.startsWith(`${move.from}/`)) return false;
    return draft.path === `${move.to}${before.path.slice(move.from.length)}`;
  });
  for (const draft of renames) moved.set(byKey.get(draft.key)?.path as string, draft.path);
  const rewrites = [];
  for (const draft of drafts) {
    const before = byKey.get(draft.key);
    if (!before || draft.deleted || draft.path !== before.path || moved.has(draft.path)) continue;
    const body = before.body as Record<string, unknown>;
    let { body: written } = rewriteReferences(body, moved, move);
    const text = written.sql;
    if ((before.kind === "model" || before.kind === "query") && typeof text === "string") {
      written = {
        ...written,
        sql: (await renameTables(text, moved).catch(() => ({ sql: text }))).sql,
      };
    }
    if (written === body) continue;
    if (JSON.stringify(withoutMark(draft.body)) === JSON.stringify(written)) rewrites.push(draft);
  }
  for (const draft of [...renames, ...rewrites]) {
    await setAside(trx, audit, workspace, draft.path);
  }
}

async function setAside(trx: Trx, audit: Audit, workspace: WorkspaceRef, path: string) {
  const removed = await trx
    .deleteFrom("resource_draft")
    .where("workspace_id", "=", workspace.id)
    .where("path", "=", path)
    .returningAll()
    .executeTakeFirst();
  if (!removed) throw notFound(`A draft at ${path}`);
  await keepInHistory(trx, removed as unknown as DraftRow, "set_aside");
  await audit({
    action: "resource.draft_discarded",
    targetType: "resource",
    targetId: path,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    details: { kind: removed.kind },
  });
  return removed;
}

/** Every string in a value, however deep. */
function stringsOf(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const one of value) stringsOf(one, into);
  else if (value && typeof value === "object") {
    for (const one of Object.values(value)) stringsOf(one, into);
  }
  return into;
}

/**
 * The drafts a test of one draft needs: itself, and every draft it names, however far
 * (a flow's scripts and flows, the connectors and variables a script says it uses, a
 * name written in a script's code). Another person's draft that nothing here names is
 * not among them, so its fault does not stop this test. [] when the test is of
 * something that has no draft, which then runs as it is deployed.
 */
export async function draftsUsedBy(
  db: Db | Trx,
  workspace: WorkspaceRef,
  path: string,
): Promise<string[]> {
  const drafts = await db
    .selectFrom("resource_draft")
    .select(["path", "key", "body"])
    .where("workspace_id", "=", workspace.id)
    .execute();
  const start = drafts.find((draft) => draft.path === path);
  if (!start) return [];
  const used = new Set<string>([start.path]);
  const queue = [start];
  while (queue.length > 0) {
    const strings = stringsOf(queue.pop()?.body);
    for (const other of drafts) {
      if (used.has(other.path)) continue;
      const named = strings.some(
        (text) =>
          text === other.path ||
          text === other.key ||
          (text.length > other.path.length &&
            (text.includes(`"${other.path}"`) ||
              text.includes(`'${other.path}'`) ||
              text.includes(`\`${other.path}\``))),
      );
      if (named) {
        used.add(other.path);
        queue.push(other);
      }
    }
  }
  return [...used];
}

/** A draft as a bundle was composed with it. */
type ComposedDraft = { key: string; revision: number; body: Record<string, unknown> };

/**
 * The bundle the workspace would run if the drafts were deployed: its active
 * bundle's repository-managed part, and its console-managed resources with
 * the drafts laid over them. `paths` deploys only some of the drafts.
 */
export async function composeDrafts(
  kernel: Kernel,
  db: Db | Trx,
  workspace: WorkspaceRef,
  paths?: readonly string[],
): Promise<{ bundle: Bundle; applied: string[]; removes: string[]; drafts: ComposedDraft[] }> {
  const active = await activeBundle(kernel, db, workspace.id);
  const { digest: _digest, ...ran } = active?.content ?? { ...emptyBase(), digest: "" };
  const base = await accessAsItStands(db, workspace.id, ran);
  // By key: a draft that renames a resource is still a draft of that resource.
  const managed = new Map<string, BundleManifest>(
    base.manifests
      .filter((manifest) => manifest.ownership === "ui")
      .map((manifest) => [keyOf(manifest), manifest]),
  );
  // What the bundle carries: a resource it does not carry is not removed by leaving it out.
  const bundled = new Set(
    ran.manifests.filter((manifest) => manifest.ownership === "ui").map(keyOf),
  );
  // The console's tables are taken as the workspace has them, not as the bundle does. A table
  // written by `PUT resources` (as every console table was before tables had drafts, #272) changes
  // the table and not the bundle: so a table no bundle carried is carried from now on, which a
  // table of the bundle may refer to and a draft may remove, and one the bundle carries is not
  // taken back to what the bundle said.
  for (const table of (await activeConsoleManaged(kernel, db, workspace.id)).filter(
    (manifest) => manifest.kind === "table",
  )) {
    managed.set(keyOf(table), table);
  }
  let drafts = await db
    .selectFrom("resource_draft")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .orderBy("path")
    .execute();
  if (paths) {
    const missing = paths.filter((path) => !drafts.some((draft) => draft.path === path));
    if (missing.length > 0) throw notFound(`A draft at ${missing[0]}`);
    drafts = drafts.filter((draft) => paths.includes(draft.path));
  }
  if (drafts.length === 0) {
    throw new HttpError(409, "nothing_to_deploy", "There are no drafts to deploy.");
  }
  // A draft that keeps its resource the repository's (a folder's move, decision 0031 §9): the
  // repository's manifest is carried at the new path, with its key, its code and its export as they
  // were, and the references the move rewrote. It stays the repository's.
  const kept = drafts.filter((draft) => keepsRepository(draft.body));
  let composedBase = base;
  if (kept.length > 0) {
    const byKey = new Map(kept.map((draft) => [draft.key, draft]));
    const found = new Set<string>();
    const manifests = base.manifests.map((manifest) => {
      const draft = manifest.ownership === "code" ? byKey.get(keyOf(manifest)) : undefined;
      if (!draft) return manifest;
      found.add(draft.key);
      const { key: _key, ...rest } = manifest;
      return {
        ...rest,
        path: draft.path,
        ...(draft.key !== draft.path ? { key: draft.key } : {}),
        body: withoutMark(draft.body),
      };
    });
    const gone = kept.find((draft) => !found.has(draft.key));
    if (gone) {
      throw conflict(
        `${gone.path} is no longer defined in the repository, so its move cannot be deployed. Delete the draft of ${gone.path}.`,
      );
    }
    composedBase = { ...base, manifests };
  }
  const own = drafts.filter((draft) => !keepsRepository(draft.body));
  // A draft that removes what no bundle carried, such as a table made in the console before tables
  // had drafts: the bundle cannot say it by leaving it out, so the deploy is told its key.
  const removes: string[] = [];
  for (const draft of own) {
    if (draft.deleted) {
      if (!bundled.has(draft.key)) removes.push(draft.key);
      managed.delete(draft.key);
    } else {
      // What the draft does not speak of is kept as the resource has it: the name of its tool.
      const was = managed.get(draft.key);
      const title = draft.title ?? was?.title;
      managed.set(draft.key, {
        kind: draft.kind,
        schemaVersion: draft.schema_version,
        path: draft.path,
        ...(draft.key !== draft.path ? { key: draft.key } : {}),
        ...(title ? { title } : {}),
        ...(was?.mcp ? { mcp: was.mcp } : {}),
        // Its file stays where the repository keeps it, and moves with a rename if it is named for the path.
        ...(was?.source
          ? {
              source: {
                ...was.source,
                file: movedFile(was.source.file, draft.kind, was.path, draft.path),
              },
            }
          : {}),
        ownership: "ui",
        body: draft.body,
      });
    }
  }
  try {
    const bundle = await composeBundle(composedBase, [...managed.values()], { sdkEntry });
    return { bundle, applied: drafts.map((draft) => draft.path), removes, drafts };
  } catch (error) {
    if (!(error instanceof ComposeError)) throw error;
    throw badRequest(
      "The code written in the console does not build.",
      error.problems.map((problem) => {
        const [where, ...rest] = problem.split(": ");
        return { path: where ?? "", message: rest.join(": ") };
      }),
    );
  }
}

/**
 * The console-managed resources a workspace is running, as its registry holds them. Not as the
 * active bundle does: a table taken over in the console is not in a bundle as the console's.
 */
export async function activeConsoleManaged(
  _kernel: Kernel,
  db: Db | Trx,
  workspaceId: string,
): Promise<BundleManifest[]> {
  const rows = await resourceRows(db, workspaceId);
  return rows.map((row) => resourceManifest(row, "ui"));
}

/**
 * What a workspace runs, with its roles and bindings as they stand there now. `PUT` and `DELETE
 * resources` change a role or a binding and not the bundle, so a version made from the bundle
 * alone would give back what was taken away since. Whatever makes a version from what a workspace
 * runs reads its access here: a deploy of drafts, a deploy of code alone and a clone. The same
 * object when nothing differs, so that the version stays the same one.
 */
export async function accessAsItStands<T extends { manifests: BundleManifest[] }>(
  db: Db | Trx,
  workspaceId: string,
  content: T,
): Promise<T> {
  const rows = await db
    .selectFrom("resource")
    .select(["kind", "schema_version", "path", "key", "title", "meta", "body", "ownership"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "in", ["role", "binding"])
    .orderBy("path")
    .execute();
  const standing = new Map(rows.map((row) => [row.key, resourceManifest(row, row.ownership)]));
  let changed = false;
  const manifests = content.manifests.flatMap((manifest) => {
    if (!isAccessKind(manifest.kind)) return [manifest];
    const now = standing.get(keyOf(manifest));
    standing.delete(keyOf(manifest));
    const same =
      now !== undefined &&
      now.path === manifest.path &&
      now.ownership === manifest.ownership &&
      now.title === manifest.title &&
      isDeepStrictEqual(now.body, manifest.body);
    if (same) return [manifest];
    changed = true;
    return now ? [now] : [];
  });
  // One that no version carried, made by `PUT resources`, is carried from now on.
  if (!changed && standing.size === 0) return content;
  return { ...content, manifests: [...manifests, ...standing.values()] };
}

const resourceRows = (db: Db | Trx, workspaceId: string) =>
  db
    .selectFrom("resource")
    .select(["kind", "schema_version", "path", "key", "title", "meta", "body"])
    .where("workspace_id", "=", workspaceId)
    .where("ownership", "=", "ui")
    .where("path", "not like", `${CORE_PREFIX}%`)
    .orderBy("path")
    .execute();

/**
 * A deployed resource as a manifest: what a pull writes as its files, and what the assistant
 * reads it as (#264). One place, so the two cannot differ.
 */
export function resourceManifest(
  row: Pick<
    Awaited<ReturnType<typeof resourceRows>>[number],
    "kind" | "schema_version" | "path" | "key" | "title" | "meta" | "body"
  >,
  ownership: "ui" | "code",
): BundleManifest {
  // A pipeline's file deployed before 0.13 is read as the folder file it is now (decision 0031),
  // until the next deploy replaces it with one.
  return asFolderFile(
    withRepositorySource({
      kind: row.kind,
      schemaVersion: row.schema_version,
      path: row.path,
      ...(row.key !== row.path ? { key: row.key } : {}),
      // An app's, an interface's and a form's title is in their body, and is not said twice.
      ...(row.title && row.title !== (row.body as { title?: unknown }).title
        ? { title: row.title }
        : {}),
      ...(row.meta.mcp ? { mcp: row.meta.mcp } : {}),
      // Where the repository keeps its file, unless the file is the code's that was taken over.
      ...(row.meta.source && !row.meta.inCode ? { source: row.meta.source } : {}),
      ownership,
      body: row.body,
    }),
  );
}

/**
 * Deploys a whole set of console-managed resources in place of the one the
 * workspace has: what a pull from the repository does. The repository-managed
 * part of the workspace's bundle is kept as it is. Throws `RunsAnother` when the workspace was
 * deployed to since `manifests` were worked out: they would take that deploy back.
 */
export async function deployConsoleManaged(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  manifests: readonly BundleManifest[],
  message: string,
  allowDelete: readonly string[],
  /** What the workspace ran (`whatRuns`) when `manifests` were worked out from it. */
  ran: string,
) {
  await devWorkspace(trx, workspace);
  const active = await activeBundle(kernel, trx, workspace.id);
  const { digest: _digest, ...base } = active?.content ?? { ...emptyBase(), digest: "" };
  let bundle: Bundle;
  try {
    bundle = await composeBundle(base, manifests, { sdkEntry });
  } catch (error) {
    if (!(error instanceof ComposeError)) throw error;
    throw badRequest(
      "The code does not build.",
      error.problems.map((problem) => {
        const [where, ...rest] = problem.split(": ");
        return { path: where ?? "", message: rest.join(": ") };
      }),
    );
  }
  const prepared = await prepareBundle(kernel, trx, workspace, bundle, "compose");
  await lockWorkspace(trx, workspace.id);
  if ((await whatRuns(trx, workspace.id)) !== ran) {
    await dropPrepared(kernel, prepared);
    throw new RunsAnother();
  }
  const stored = await recordBundle(kernel, trx, audit, workspace, principal, prepared);
  return deployBundle(kernel, trx, audit, workspace, principal, stored.bundle.id, {
    message,
    allowDelete,
    // What a pull brings is the branch's: a model it changes is kept in the repository (#485).
    pulled: true,
  });
}

/**
 * Composes the drafts into a bundle, activates it, and clears the drafts it carried. A draft
 * saved again since it was composed stays a draft: only what was deployed is cleared (#1077).
 */
export async function deployDrafts(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  options: { paths?: readonly string[] | undefined; message?: string | undefined } = {},
) {
  await devWorkspace(trx, workspace);
  const { prepared, applied, removes, drafts } = await onWhatRuns(
    trx,
    workspace.id,
    async () => {
      const { bundle, ...composed } = await composeDrafts(kernel, trx, workspace, options.paths);
      const prepared = await prepareBundle(kernel, trx, workspace, bundle, "compose");
      return { ...composed, prepared };
    },
    {
      still: (composed) => draftsStand(trx, workspace.id, composed.drafts),
      drop: (composed) => dropPrepared(kernel, composed.prepared),
    },
  );
  const stored = await recordBundle(kernel, trx, audit, workspace, principal, prepared);
  const result = await deployBundle(kernel, trx, audit, workspace, principal, stored.bundle.id, {
    ...(options.message ? { message: options.message } : {}),
    // What a deploy of drafts removes was each deleted by name in the console.
    allowDelete: "all",
    ...(removes.length > 0 ? { remove: removes } : {}),
    // A model whose draft this deploys was changed in the console, and is kept there (#485).
    drafted: applied,
  });
  await dropDrafts(trx, workspace.id, drafts);
  return { ...result, applied };
}

/**
 * Whether drafts that were composed can be deployed as they were. One deleted meanwhile is not
 * deployed after all. One whose schema a worker read from its code meanwhile, which leaves its
 * revision, is composed again with it. One saved again is a newer draft, and stays one.
 */
async function draftsStand(trx: Trx, workspaceId: string, composed: readonly ComposedDraft[]) {
  const rows = await trx
    .selectFrom("resource_draft")
    .select(["key", "revision", "body"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  const now = new Map(rows.map((row) => [row.key, row]));
  return composed.every((draft) => {
    const there = now.get(draft.key);
    if (!there) return false;
    return (
      there.revision !== draft.revision || JSON.stringify(there.body) === JSON.stringify(draft.body)
    );
  });
}

/**
 * A bundle uploaded in format 1 or 2 says nothing about console-managed
 * resources: it was built by a CLI that does not know them, or from a
 * repository without their folder. Deployed as it is, it would remove them.
 * So the workspace's console-managed resources are composed onto it first,
 * and the composite is what is deployed.
 *
 * The same holds for a bundle that is format 3 only because its flows use
 * core nodes, which the build adds: the nodes are the platform's, and say
 * nothing of what the workspace made in the console.
 */
export async function keepConsoleManaged(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  bundleId: string,
  /** A preview stays a preview with the console's resources on it. */
  origin: "compose" | "preview" = "compose",
): Promise<string> {
  const row = await trx
    .selectFrom("bundle")
    .select(["id", "storage_key"])
    .where("id", "=", bundleId)
    .where("workspace_id", "=", workspace.id)
    .executeTakeFirst();
  if (!row) return bundleId;
  const { digest: _digest, ...uploaded } = await loadUpgradedBundle(kernel, row);
  const saysWhatIsManaged = uploaded.manifests.some(
    (manifest) => manifest.ownership === "ui" && !manifest.path.startsWith(CORE_PREFIX),
  );
  if (uploaded.formatVersion >= 3 && saysWhatIsManaged) return bundleId;
  const compose = () => withConsoleManaged(kernel, trx, workspace, uploaded, origin);
  // A preview's bundle activates nothing, so there is nothing that it could undo.
  const prepared =
    origin === "preview"
      ? await compose()
      : await onWhatRuns(trx, workspace.id, compose, {
          drop: async (made) => {
            if (made) await dropPrepared(kernel, made);
          },
        });
  if (!prepared) return bundleId;
  const { bundle } = await recordBundle(kernel, trx, audit, workspace, principal, prepared);
  // A preview is asked about by this version alone: what it only carries along is kept on it.
  if (bundle.origin === "preview") await keepMarks(trx, workspace.id, bundle.id, uploaded);
  return bundle.id;
}

/** A bundle with the console's resources the workspace runs. Undefined when there are none to add. */
async function withConsoleManaged(
  kernel: Kernel,
  trx: Trx,
  workspace: WorkspaceRef,
  uploaded: UnsignedBundle,
  origin: "compose" | "preview",
): Promise<PreparedBundle | undefined> {
  const active = await activeBundle(kernel, trx, workspace.id);
  const managed = active
    ? (await accessAsItStands(trx, workspace.id, active.content)).manifests.filter(
        (manifest) => manifest.ownership === "ui" && !manifest.path.startsWith(CORE_PREFIX),
      )
    : [];
  if (managed.length === 0) return undefined;
  // What the repository now defines itself is the repository's again: by its key, wherever the
  // console moved it (#1083), or by its path. The deploy then asks before it replaces a change.
  const paths = new Set(uploaded.manifests.map((manifest) => manifest.path));
  const keys = new Set(uploaded.manifests.map(keyOf));
  const kept = managed.filter(
    (manifest) => !paths.has(manifest.path) && !keys.has(keyOf(manifest)),
  );
  if (kept.length === 0) return undefined;
  const composite = await composeBundle(uploaded, kept, { sdkEntry });
  return await prepareBundle(kernel, trx, workspace, composite, origin);
}

/** The largest schema read from code that a draft keeps. */
const MAX_DERIVED_SCHEMA_BYTES = 64 * 1024;

/**
 * Has one of the workspace's workers read what a script draft declares as its
 * `input` and `output`, or a code model's draft its `output` (decision 0017,
 * section 2). The control plane never loads the code itself (decision 0001): it
 * composes a preview bundle of the draft, and the worker runs that bundle's
 * `__vx_describe` in a process of its own. Code that does not build is not
 * described; saving it says nothing more.
 */
export async function deriveSchemas(
  kernel: Kernel,
  workspace: WorkspaceRef,
  principal: Principal,
  draft: {
    path: string;
    key: string;
    revision: number;
    /** `script`, or `model` for a code model. Left out, `script`. */
    kind?: string;
    body?: Record<string, unknown>;
  },
): Promise<string | undefined> {
  // A draft that does not build, or names what the workspace does not have yet, is
  // saved all the same. It is read once it is whole.
  try {
    const { bundle } = await composeDrafts(kernel, kernel.db, workspace, [draft.path]);
    const worker = draft.body?.worker;
    return await describeIn(
      kernel,
      workspace,
      principal,
      { ...draft, pool: typeof worker === "string" ? worker : null },
      bundle,
    );
  } catch (error) {
    if (error instanceof HttpError) return undefined;
    throw error;
  }
}

async function describeIn(
  kernel: Kernel,
  workspace: WorkspaceRef,
  principal: Principal,
  draft: { path: string; key: string; revision: number; kind?: string; pool?: string | null },
  bundle: Bundle,
): Promise<string> {
  return mutate(kernel.db, { principal }, async (trx, audit) => {
    const stored = await storeBundle(kernel, trx, audit, workspace, principal, bundle, "preview");
    const task = await queueTask(trx, {
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      // Where the script runs: a worker of another pool may not be there to read it.
      pool: typeof draft.pool === "string" ? draft.pool : null,
      kind: "describe",
      subject: `${draft.revision}:${draft.path}`,
      request: {
        bundle: { id: stored.bundle.id, digest: stored.bundle.digest },
        // By the key: after a rename the path is not what the entry is made from.
        entry: entryFor(draft.kind ?? "script", draft.key),
      },
    });
    return task.id;
  });
}

/** A schema a worker read from code, if it is one a draft may keep. */
function acceptable(schema: unknown): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return undefined;
  if (Buffer.byteLength(JSON.stringify(schema)) > MAX_DERIVED_SCHEMA_BYTES) return undefined;
  // Too large, a loop of references, or not a JSON Schema at all.
  if (jsonSchemaProblem(schema) !== undefined) return undefined;
  return schema as Record<string, unknown>;
}

/**
 * What a worker read is written onto the draft, if the draft is still at the
 * revision it was read from: a newer save has a newer task of its own. The
 * revision does not move, since nobody changed what was written.
 */
onTaskEnded("describe", async (_kernel, task, outcome, db) => {
  if (!("result" in outcome)) return;
  const at = (task.subject ?? "").indexOf(":");
  const revision = Number((task.subject ?? "").slice(0, at));
  const path = (task.subject ?? "").slice(at + 1);
  const found = (outcome.result ?? {}) as { input?: unknown; output?: unknown };
  const draft = await db
    .selectFrom("resource_draft")
    .select(["body", "kind"])
    .where("workspace_id", "=", task.workspace_id)
    .where("path", "=", path)
    .where("revision", "=", revision)
    .where("kind", "in", ["script", "model"])
    .where("deleted", "=", false)
    .executeTakeFirst();
  if (!draft) return;
  // A code model declares only its output, whose fields' order is its columns' order: kept as
  // `x-order`, since the draft's body is jsonb (decision 0017, section 2).
  const model = draft.kind === "model";
  const input = model ? undefined : acceptable(found.input);
  const read = acceptable(found.output);
  const output = model && read ? withFieldOrder(read) : read;
  const body = { ...(draft.body as Record<string, unknown>) };
  if (input || output) {
    if (input) body.input = input;
    if (output) body.output = output;
    body.schemaSource = "code";
  } else if (body.schemaSource === "code") {
    // The code no longer declares them: what it said last stays, to be edited by hand.
    delete body.schemaSource;
  } else {
    return;
  }
  await db
    .updateTable("resource_draft")
    .set({ body: JSON.stringify(body) })
    .where("workspace_id", "=", task.workspace_id)
    .where("path", "=", path)
    .where("revision", "=", revision)
    .execute();
});
