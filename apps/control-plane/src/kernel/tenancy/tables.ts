import { type PlatformSchema, sql } from "@volvel/db";
import type { Db, Trx } from "../audit.js";

type Condition = ReturnType<typeof sql>;

/**
 * One platform table whose rows belong to a tenant. Deleting a workspace or a
 * tenant, and exporting and importing a tenant, all work from this list, so a
 * new table cannot be forgotten by one of them: a test fails if a table in
 * the database is neither here nor in `INSTANCE_TABLES`.
 *
 * The order is the order rows can be inserted in: a table comes after
 * everything it refers to. Deleting goes the other way.
 */
export interface OwnedTable {
  table: keyof PlatformSchema & string;
  /** Selects the rows of one tenant. `t` is this table's alias. */
  ofTenant: (tenantId: string) => Condition;
  /** Selects the rows of one workspace. Absent for what belongs to the tenant as a whole. */
  ofWorkspace?: (workspaceId: string) => Condition;
  /** Columns that give a stable order, for an export that is the same every time. */
  key: string[];
  /**
   * Whether a tenant export carries the rows: always, only when history is
   * asked for, or never (credentials that must be made again, and what
   * belongs to this instance rather than the tenant).
   */
  export: "always" | "history" | "never";
  /** Columns holding the key of an object in the object store. */
  stored?: string[];
  /** Never deleted with the tenant or workspace. */
  keep?: true;
}

const own = (id: string) => sql`t.tenant_id = ${id}`;
const inWorkspace = (id: string) => sql`t.workspace_id = ${id}`;

export const OWNED_TABLES: OwnedTable[] = [
  { table: "tenant_key", ofTenant: own, key: ["tenant_id"], export: "never" },
  { table: "tenant_member", ofTenant: own, key: ["member_id"], export: "always" },
  { table: "principal_group", ofTenant: own, key: ["id"], export: "always" },
  {
    table: "group_member",
    ofTenant: (id) => sql`t.group_id in (select id from principal_group where tenant_id = ${id})`,
    key: ["group_id", "member_id"],
    export: "always",
  },
  { table: "service_account", ofTenant: own, key: ["id"], export: "always" },
  // What the tenant's access was released as, and by whom: its history travels with it.
  { table: "tenant_release", ofTenant: own, key: ["id"], export: "always" },
  {
    table: "api_key",
    ofTenant: (id) =>
      sql`t.owner_type = 'service_account' and t.owner_id in (select id from service_account where tenant_id = ${id})`,
    key: ["id"],
    export: "never",
  },
  {
    table: "workspace",
    ofTenant: own,
    ofWorkspace: (id) => sql`t.id = ${id}`,
    key: ["id"],
    export: "always",
  },
  {
    table: "bundle",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
    stored: ["storage_key"],
  },
  { table: "resource", ofTenant: own, ofWorkspace: inWorkspace, key: ["id"], export: "always" },
  {
    table: "resource_version",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["resource_id", "version"],
    export: "always",
  },
  // A path a renamed resource had. It comes after the resource it points at.
  {
    table: "resource_alias",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "path"],
    export: "always",
  },
  // What each widget of a deployed dashboard named: it comes after the dashboard it is of.
  {
    table: "dashboard_widget_query",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["dashboard_id", "widget_id"],
    export: "always",
  },
  {
    table: "resource_draft",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "path"],
    export: "always",
  },
  // Earlier versions of drafts travel with run history: useful, and never needed.
  {
    table: "resource_draft_history",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "history",
  },
  // A trigger paused on its own stays paused where the tenant goes.
  {
    table: "trigger_pause",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "path", "node_id"],
    export: "always",
  },
  // What this instance saw: refused requests and how sources answered. Seen again there.
  {
    table: "webhook_refusal",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  // Figures (#30): what this instance counted of the tenant. Counted again where it goes.
  {
    table: "figure",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "bucket", "name"],
    export: "never",
  },
  {
    table: "health_check",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "kind", "path"],
    export: "never",
  },
  // The token is encrypted under the tenant's key, which travels with the export.
  { table: "git_repository", ofTenant: own, key: ["tenant_id"], export: "always" },
  {
    table: "workspace_git",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id"],
    export: "always",
  },
  {
    table: "git_operation",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "history",
  },
  { table: "role", ofTenant: own, ofWorkspace: inWorkspace, key: ["id"], export: "always" },
  { table: "binding", ofTenant: own, ofWorkspace: inWorkspace, key: ["id"], export: "always" },
  { table: "deployment", ofTenant: own, ofWorkspace: inWorkspace, key: ["id"], export: "always" },
  {
    table: "connection_binding",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  // A link in a mail this instance sent: nowhere else would it lead.
  {
    table: "approval_link",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  // A request names this instance's bundles and members: it means nothing elsewhere.
  {
    table: "promotion_request",
    ofTenant: own,
    ofWorkspace: (id: string) =>
      sql`(t.source_workspace_id = ${id} or t.target_workspace_id = ${id})`,
    key: ["id"],
    export: "never",
  },
  // An authorization in progress lasts minutes, and answers to this instance's address.
  {
    table: "connection_oauth_state",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  {
    table: "connection_group_member",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  {
    table: "variable_value",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  { table: "secret", ofTenant: own, ofWorkspace: inWorkspace, key: ["id"], export: "always" },
  {
    table: "data_source_binding",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  {
    table: "trigger_state",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["resource_id", "node_id"],
    export: "always",
  },
  {
    table: "flow_layout",
    ofTenant: (id) => sql`t.resource_id in (select id from resource where tenant_id = ${id})`,
    ofWorkspace: (id) => sql`t.resource_id in (select id from resource where workspace_id = ${id})`,
    key: ["resource_id"],
    export: "always",
  },
  // The model folders listed the same way (#497), by their path in their workspace.
  {
    table: "assistant_unasked_folder",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "path"],
    export: "always",
  },
  {
    table: "flow_sample",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  {
    table: "file",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
    stored: ["storage_key"],
  },
  // Always, as the files themselves: retention finds a file that was replaced only by its note.
  {
    table: "row_file_history",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  {
    table: "flow_run",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    // A sub-flow's run refers to its parent's, and IDs grow with time.
    key: ["id"],
    export: "history",
    stored: ["input_ref"],
  },
  {
    table: "run",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "history",
    stored: ["input_ref", "output_ref"],
  },
  {
    table: "pipeline_run",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    // A retry refers to the run it retries, and IDs grow with time. Before its model runs.
    key: ["id"],
    export: "history",
  },
  // Counts of this copy's own writes. An export carries what the models had read in its list.
  {
    table: "model_copied",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["resource_id"],
    export: "never",
  },
  {
    table: "model_freshness",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "history",
  },
  {
    table: "model_run",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    // One can wait for a run that started after it. An import leaves that out (`waiting_for`).
    key: ["id"],
    export: "history",
  },
  // Each partition's last run (decision 0021 §5): run history, so a copy without history shows
  // its partitions with rows as built, with no record. After the runs it names.
  {
    table: "model_partition",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["resource_id", "starts"],
    export: "history",
  },
  // The rows a worker landed for a model run (decision 0016): they live as long as the attempt,
  // in a staging table that is never exported, so neither is the session that names it.
  {
    table: "landing_session",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  // What a worker last read of a data source's table (decision 0018): read again by a worker of
  // wherever the tenant is deployed, against the database bound there.
  {
    table: "data_source_description",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "source", "table_name"],
    export: "never",
  },
  // The versions of a data source's tables (decision 0026 §1): not exported, as the description is
  // not. A clone or an import starts its own history at its first read.
  {
    table: "data_source_version",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  // The description an extract's table was built from at its deploy (#606): not exported, as the
  // description is not. A restored extract's runs read as the last description says until a
  // deploy builds its table again.
  {
    table: "extract_built_from",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["resource_id"],
    export: "never",
  },
  // What a change in a source breaks (decision 0026 §6): the instance's record of a database the
  // tenant does not own, found again where it arrives, at its first read.
  {
    table: "data_source_finding",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  {
    table: "step_run",
    ofTenant: (id) => sql`t.flow_run_id in (select id from flow_run where tenant_id = ${id})`,
    ofWorkspace: (id) => sql`t.flow_run_id in (select id from flow_run where workspace_id = ${id})`,
    key: ["flow_run_id", "node_id", "item_key"],
    export: "history",
    stored: ["input_ref", "output_ref"],
  },
  {
    table: "run_log",
    ofTenant: (id) => sql`t.run_id in (select id from run where tenant_id = ${id})`,
    ofWorkspace: (id) => sql`t.run_id in (select id from run where workspace_id = ${id})`,
    key: ["run_id", "seq"],
    export: "history",
  },
  { table: "event", ofTenant: own, ofWorkspace: inWorkspace, key: ["id"], export: "history" },
  // Who the operator let in, and the tenant's own workers: both belong to this instance.
  { table: "access_grant", ofTenant: own, key: ["id"], export: "never" },
  {
    table: "worker",
    ofTenant: own,
    key: ["id"],
    export: "never",
  },
  {
    table: "worker_credential",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  { table: "workspace_clone", ofTenant: own, key: ["id"], export: "never" },
  // App files are kept once per tenant and shared by its workspaces, so they go with the tenant.
  {
    table: "bundle_asset",
    ofTenant: own,
    key: ["sha256"],
    export: "always",
    stored: ["storage_key"],
  },
  // The versions of a tenant's widgets that each workspace deployed; their files are bundle_asset's.
  {
    table: "widget_version",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["workspace_id", "type", "version"],
    export: "always",
  },
  // The end-user pool travels, with the hash each person signs in with.
  { table: "end_user", ofTenant: own, key: ["id"], export: "always" },
  { table: "end_user_group", ofTenant: own, key: ["id"], export: "always" },
  {
    table: "end_user_group_member",
    ofTenant: (id) => sql`t.group_id in (select id from end_user_group where tenant_id = ${id})`,
    key: ["group_id", "end_user_id"],
    export: "always",
  },
  // An end user's own settings (#731): preferences, kept by the instance as a member's are.
  {
    table: "end_user_preference",
    ofTenant: (id) => sql`t.end_user_id in (select id from end_user where tenant_id = ${id})`,
    key: ["end_user_id", "key"],
    export: "never",
  },
  // Links and sign-ins are made again where the tenant arrives.
  { table: "end_user_token", ofTenant: own, key: ["id"], export: "never" },
  { table: "app_session", ofTenant: own, key: ["id"], export: "never" },
  { table: "app_handoff", ofTenant: own, key: ["id"], export: "never" },
  // A hostname points at one instance. It is registered again on the next.
  {
    table: "app_domain",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  {
    table: "tenant_portal",
    ofTenant: own,
    key: ["tenant_id"],
    export: "always",
    stored: ["logo_key"],
  },
  // A provider's secrets are sealed with the tenant's key, which travels with the export.
  { table: "identity_provider", ofTenant: own, key: ["id"], export: "always" },
  { table: "identity_domain", ofTenant: own, key: ["id"], export: "always" },
  { table: "identity_link", ofTenant: own, key: ["id"], export: "always" },
  { table: "identity_group_map", ofTenant: own, key: ["id"], export: "always" },
  // What a provider pushed travels, so that it finds the same people when it is pointed at the
  // tenant's new home. Its tokens do not: they are made again there.
  { table: "scim_token", ofTenant: own, key: ["id"], export: "never" },
  { table: "scim_user", ofTenant: own, key: ["id"], export: "always" },
  { table: "scim_group", ofTenant: own, key: ["id"], export: "always" },
  {
    table: "scim_group_member",
    ofTenant: (id) => sql`t.group_id in (select id from scim_group where tenant_id = ${id})`,
    key: ["group_id", "user_id"],
    export: "always",
  },
  { table: "scim_refusal", ofTenant: own, key: ["id"], export: "never" },
  { table: "sso_state", ofTenant: own, key: ["id"], export: "never" },
  {
    table: "sso_assertion",
    ofTenant: own,
    key: ["provider_id", "assertion_key"],
    export: "never",
  },
  // A member's own. An import rewrites the member it names, as it does everywhere.
  {
    table: "member_dashboard",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "always",
  },
  { table: "worker_pool", ofTenant: own, key: ["id"], export: "always" },
  // Work handed to workers that is not a run. Short-lived, and the instance's own business.
  {
    table: "task",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  // How long the tenant's history is kept. It travels with the tenant.
  { table: "tenant_retention", ofTenant: own, key: ["tenant_id"], export: "always" },
  // The assistant's settings. Its key is sealed under the tenant's key, which travels with the
  // export, as the repository's token does; an import turns the assistant off.
  { table: "tenant_assistant", ofTenant: own, key: ["tenant_id"], export: "always" },
  // The flows and scripts a tenant admin lets the assistant run without asking, in Auto (#288).
  {
    table: "assistant_unasked_run",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["resource_id"],
    export: "always",
  },
  // People's conversations with the assistant hold what it read, as run history does, so they
  // travel only with history. A conversation outlives the workspace it was started in.
  {
    table: "assistant_conversation",
    ofTenant: own,
    key: ["id"],
    export: "history",
  },
  {
    table: "assistant_message",
    ofTenant: own,
    key: ["conversation_id", "seq"],
    export: "history",
  },
  // The writes the assistant proposed, under their conversation (#262).
  {
    table: "assistant_action",
    ofTenant: own,
    key: ["id"],
    export: "history",
  },
  // The events of a conversation's latest turn (#725): what a page that comes back reads. The kept
  // messages hold the reply, so they never travel.
  {
    table: "assistant_turn_event",
    ofTenant: own,
    key: ["conversation_id", "turn_id", "seq"],
    export: "never",
  },
  // The tokens each person used each month. Deleting a conversation never lowers them, and they
  // outlive a person's membership: they are what the tenant spent. They travel always, so that a
  // move does not start the month's cap again. So a true export can hold a row of someone it does
  // not list as a member, and the import takes it: it only counts tokens, names no account by a
  // foreign key and gives no access. That is why the table is not in `OF_A_MEMBER`.
  {
    table: "assistant_usage",
    ofTenant: own,
    key: ["month", "member_id"],
    export: "always",
  },
  // Where members were last; this instance's to remember, not the tenant's to carry.
  { table: "member_recent_scope", ofTenant: own, key: ["member_id", "tenant_id"], export: "never" },
  {
    table: "member_recent_item",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["member_id", "tenant_id", "workspace_id", "kind", "ref"],
    export: "never",
  },
  // A member's saved views of a list: preferences, like the recents above.
  {
    table: "member_saved_view",
    ofTenant: own,
    ofWorkspace: inWorkspace,
    key: ["id"],
    export: "never",
  },
  {
    table: "dashboard_share",
    ofTenant: own,
    ofWorkspace: (id) =>
      sql`t.dashboard_id in (select id from member_dashboard where workspace_id = ${id})`,
    key: ["dashboard_id", "group_id"],
    export: "always",
  },
  // The record of what was done is never removed, even when what it describes is.
  { table: "audit_entry", ofTenant: own, key: ["id"], export: "always", keep: true },
];

/**
 * What an import does with a row that was still going on when the tenant was exported. The work
 * belongs to the instance the tenant came from: left as it was, the row would wait for ever here,
 * or this instance would go on with it.
 */
interface Unfinished {
  /** The statuses of a row that is not over. */
  open: string[];
  /** The status it is given. */
  closed: string;
  /** The column of the moment it ended. */
  ended: "finished_at" | "decided_at";
  /** The column that says why, and what goes in it, given the sentence. */
  why?: { column: "error" | "result"; value: (sentence: string) => unknown };
}

const asError = { column: "error" as const, value: (message: string) => ({ message }) };

/** How each exported table that holds work closes what was unfinished. A test holds the list whole. */
export const CLOSED_ON_IMPORT: Partial<Record<OwnedTable["table"], Unfinished[]>> = {
  run: [{ open: ["queued", "running"], closed: "cancelled", ended: "finished_at", why: asError }],
  step_run: [{ open: ["running", "waiting"], closed: "cancelled", ended: "finished_at" }],
  flow_run: [{ open: ["running"], closed: "cancelled", ended: "finished_at" }],
  pipeline_run: [{ open: ["running"], closed: "cancelled", ended: "finished_at" }],
  model_run: [
    {
      open: ["waiting", "queued", "running"],
      closed: "cancelled",
      ended: "finished_at",
      why: { column: "error", value: (message) => ({ code: "cancelled", message }) },
    },
  ],
  model_partition: [{ open: ["running"], closed: "cancelled", ended: "finished_at" }],
  assistant_action: [
    // A change the assistant proposed that waits is not done here: the reply it would go on with
    // was made with reasoning the export leaves out, which a provider needs to go on.
    { open: ["pending"], closed: "expired", ended: "decided_at" },
    {
      open: ["running"],
      closed: "failed",
      ended: "decided_at",
      why: { column: "result", value: (sentence) => sentence },
    },
  ],
};

/** The exported tables whose status is not of work that goes on by itself, each with why. */
export const NOTHING_TO_CLOSE: Partial<Record<OwnedTable["table"], string>> = {
  git_operation: "It is written once the operation is over.",
  tenant_release: "One that waits is for a person to approve or decline, here as there.",
};

/**
 * The exported tables with a column that names a member's account, and what an import says of a
 * row of someone the export does not list: such a file was not made by an export, because these go
 * with the membership. Null: the row can be in a true export, and `import.ts` finds it a place.
 */
export const OF_A_MEMBER: Partial<Record<OwnedTable["table"], string | null>> = {
  tenant_member: "a member the export does not list",
  group_member: "a member the export does not list",
  assistant_conversation: "a conversation of someone the export does not list",
  // A dashboard stays when its owner is removed from the tenant.
  member_dashboard: null,
};

/**
 * Tables that belong to the instance. `tenant` and the member tables are here
 * because they are handled by name: a tenant is one row, and members are
 * shared by every tenant of the instance.
 */
export const INSTANCE_TABLES = [
  "platform_migration",
  "tenant",
  "member",
  "member_session",
  "member_account",
  "member_verification",
  // A link to choose a new password: the member's own, shared by every tenant they are in.
  "member_password_token",
  // A member's own, like their password: shared by every tenant they are in.
  "member_recovery_code",
  // A member's own settings, shared by every tenant they are in.
  "member_preference",
  // An upload waiting to be imported belongs to no tenant yet.
  "import_staging",
  "database_location",
  // How the console looks on this instance. A tenant's branding is its portal's.
  "instance_branding",
  // The operator's switches for the whole instance, such as pausing every trigger.
  "instance_control",
  // Secrets of the instance itself, such as the seed of the data role's password.
  "instance_secret",
  // Rate-limit counters, keyed by route and caller, shared by every replica.
  "rate_limit",
  // Files to remove from the file storage, by their keys. The rows that named them are gone.
  "object_removal",
  // In the platform database these hold every shared tenant's catalog. They are
  // handled with the tables they describe, which may be in another database.
  "data_table",
  "data_column",
  // Each custom table's change log and mark (#423): this instance's own bookkeeping of
  // when a table changed. They go with the table, and are counted again where it goes.
  "data_change",
  "data_mark",
  // Which model run wrote a table, until the run's record says how it ended (#401).
  "data_model_write",
];

/** Deletes a tenant's or a workspace's rows from every table that holds any, children first. */
export async function deleteOwned(
  trx: Trx,
  scope: { tenantId: string } | { workspaceId: string },
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const entry of [...OWNED_TABLES].reverse()) {
    if (entry.keep) continue;
    const condition =
      "tenantId" in scope ? entry.ofTenant(scope.tenantId) : entry.ofWorkspace?.(scope.workspaceId);
    if (!condition) continue;
    const result = await sql`delete from ${sql.table(entry.table)} as t where ${condition}`.execute(
      trx,
    );
    counts[entry.table] = Number(result.numAffectedRows ?? 0n);
  }
  return counts;
}

/** The object store keys a tenant's or a workspace's rows point at. */
export async function storedKeys(
  db: Db | Trx,
  scope: { tenantId: string } | { workspaceId: string },
): Promise<string[]> {
  const keys: string[] = [];
  for (const entry of OWNED_TABLES) {
    const condition =
      "tenantId" in scope ? entry.ofTenant(scope.tenantId) : entry.ofWorkspace?.(scope.workspaceId);
    if (!condition) continue;
    for (const column of entry.stored ?? []) {
      const found = await sql<{ key: string }>`
        select ${sql.ref(`t.${column}`)} as key from ${sql.table(entry.table)} as t
        where ${condition} and ${sql.ref(`t.${column}`)} is not null
      `.execute(db);
      keys.push(...found.rows.map((row) => row.key));
    }
  }
  return keys;
}
