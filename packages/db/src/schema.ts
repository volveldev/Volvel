import type { ColumnType, Generated } from "kysely";

/** Where a tenant's data lives. Every data access resolves through this. */
export type DataLocation = { kind: "shared" } | { kind: "dedicated"; ref: string };

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type Json<T> = ColumnType<T, string, string>;

export type WorkspaceType = "production" | "dev";
export type Ownership = "code" | "ui";
export type ScopeType = "instance" | "tenant" | "workspace" | "resource";
/** `end_user` is one person in a tenant's pool. `end_users` is every signed-in one of them. */
export type PrincipalType =
  | "member"
  | "group"
  | "service_account"
  | "anonymous"
  | "end_user"
  | "end_users"
  | "end_user_group";

export interface PlatformMigrationTable {
  version: number;
  name: string;
  checksum: string;
  applied_at: Generated<Date>;
}

export interface TenantTable {
  id: string;
  slug: string;
  name: string;
  data_location: ColumnType<DataLocation, string | undefined, string>;
  managed_workers: Generated<boolean>;
  /** An operator turned managed workers off: only an operator turns them on. */
  managed_workers_locked: Generated<boolean>;
  console_code: Generated<boolean>;
  /** Whether a change to the tenant's access waits for a second person. */
  access_approval: Generated<boolean>;
  /** An operator turned the assistant off for this tenant: only an operator turns it on. */
  assistant_blocked: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface MemberTable {
  id: string;
  name: string;
  email: string;
  email_verified: Generated<boolean>;
  image: string | null;
  /** Set when the instance's own identity provider said the person has left. */
  disabled_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** Who turned the account off: a person here, or the instance's identity provider. */
  disabled_by: ColumnType<
    "hand" | "provider" | null,
    "hand" | "provider" | null | undefined,
    "hand" | "provider" | null
  >;
  /**
   * When the account's owner showed it is theirs (a link mailed to its address, single sign-on from
   * a proved domain, or the first operator). Null: not proved, and an admin may have typed the
   * password. A tenant that adds such an account ends what could sign in as it before.
   */
  proved_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /**
   * Who typed the current password for someone else (or was handed back the link that set it):
   * the kind of principal and its id. Null when the owner chose it, or nobody knows. The same
   * principal adding the account to another place does not start it again.
   */
  password_set_by_type: ColumnType<string | null, string | null | undefined, string | null>;
  password_set_by_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface MemberSessionTable {
  id: string;
  member_id: string;
  token: string;
  expires_at: Timestamp;
  ip_address: string | null;
  user_agent: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface WorkspaceTable {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  type: WorkspaceType;
  linked_workspace_id: string | null;
  active_bundle_id: string | null;
  triggers_paused: Generated<boolean>;
  /** The zone schedules are written in unless they say otherwise. */
  time_zone: Generated<string>;
  concurrency_limit: Generated<number>;
  failure_alert: ColumnType<FailureAlert, string | undefined, string>;
  /** How many model runs it runs at once. Null: the instance's default (decision 0014 §4). */
  model_runs_at_once: Generated<number | null>;
  created_at: Generated<Date>;
}

export interface TenantMemberTable {
  tenant_id: string;
  member_id: string;
  /** Set when the member may not act in this tenant for now. */
  suspended_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** Who suspended the member: a person here, or the tenant's identity provider. */
  suspended_by: ColumnType<
    "hand" | "provider" | null,
    "hand" | "provider" | null | undefined,
    "hand" | "provider" | null
  >;
  created_at: Generated<Date>;
}

export interface ScimTokenTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  name: string;
  prefix: string;
  token_hash: string;
  expires_at: Date | null;
  revoked_at: Date | null;
  last_used_at: Date | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface ScimUserTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  external_id: string | null;
  user_name: string;
  email: string;
  display_name: string | null;
  given_name: string | null;
  family_name: string | null;
  active: Generated<boolean>;
  principal_type: "member" | "end_user";
  principal_id: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ScimGroupTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  external_id: string | null;
  display_name: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ScimGroupMemberTable {
  group_id: string;
  user_id: string;
}

/** Who makes and removes a group or a service account: a release, or an identity provider. */
export type ManagedBy = "release" | "provider";

export interface PrincipalGroupTable {
  id: string;
  tenant_id: string;
  /** What code and a repository name it by. Never changes. Made from the name when not given. */
  key: Generated<string>;
  /** What people read. It can change. */
  name: string;
  description: Generated<string>;
  /** Values of a provider's groups claim that put someone in the group, as a release said. */
  sso_values: Generated<string[]>;
  managed_by: Generated<ManagedBy>;
  created_at: Generated<Date>;
}

export interface GroupMemberTable {
  group_id: string;
  member_id: string;
  created_at: Generated<Date>;
}

export interface ServiceAccountTable {
  id: string;
  /** Null for an account of the instance (#36). */
  tenant_id: string | null;
  key: Generated<string>;
  name: string;
  managed_by: Generated<ManagedBy>;
  description: Generated<string>;
  created_at: Generated<Date>;
  /** Turned off: none of its keys works, and nothing it holds counts. */
  disabled_at: Date | null;
}

export interface ApiKeyTable {
  id: string;
  owner_type: "member" | "service_account";
  owner_id: string;
  name: string;
  prefix: string;
  suffix: string | null;
  token_hash: string;
  expires_at: Date | null;
  last_used_at: Date | null;
  revoked_at: Date | null;
  /** The member who made a service account's key. */
  created_by?: string | null;
  created_at: Generated<Date>;
}

export interface ResourceTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  kind: string;
  schema_version: number;
  /** Its identity, which never changes. The path it was made at, unless it said otherwise. */
  key: string;
  path: string;
  title: string | null;
  /** What a bundle says about it beside its body: `mcp`, `source`. */
  meta: ColumnType<ResourceMeta, string | undefined, string>;
  ownership: Ownership;
  /**
   * The content a resource owned as files last had in step with the repository (a hash of
   * `contentHash`'s input). Null when it never was.
   */
  basis_hash: ColumnType<string | null, string | null | undefined, string | null>;
  version: number;
  body: Json<Record<string, unknown>>;
  created_at: Generated<Date>;
  updated_at: Timestamp;
}

export interface ResourceMeta {
  mcp?: { name: string };
  source?: { file: string; generated: boolean };
  /**
   * Taken over from the repository's code in the console, and not yet handed over by a deploy of
   * the repository: its TypeScript may still define it. `file` is where, when it was known.
   */
  inCode?: { file?: string };
  /**
   * Where a model was last deployed from (#485): `repository` when a deploy of the repository's
   * files (`volvel deploy`, CI) or a git sync pull brought it. Left out when it was made or last
   * changed in the console. Only models carry it: other YAML-file kinds are edited in both places.
   */
  keptIn?: "repository";
  /**
   * A resource of the repository that the console moved with its folder (decision 0031 §9): the
   * path the repository says (`from`), and when it moved. A deploy of the repository that still
   * says `from` is refused, unless it is allowed to move it back. Gone once the repository says
   * the path the resource has.
   */
  moved?: { from: string; at: string };
}

/** One thing a tenant's access is made of, as a release and a file in `tenant/` have it. */
export interface TenantResource {
  kind: string;
  key: string;
  body: Record<string, unknown>;
}

export type TenantReleaseStatus =
  "applied" | "awaiting_approval" | "declined" | "withdrawn" | "superseded";

export interface TenantReleaseTable {
  id: string;
  tenant_id: string;
  number: number;
  scope: "full" | "partial";
  content: Json<unknown>;
  snapshot: ColumnType<TenantResource[] | null, string | null, string | null>;
  summary: ColumnType<Record<string, unknown>, string | undefined, string>;
  message: string | null;
  status: TenantReleaseStatus;
  origin: "cli" | "console" | "api" | "rollback";
  created_by_type: string;
  created_by_id: string | null;
  /** When asked with a service account's key: the member who made that key. */
  asked_through?: string | null;
  created_at: Generated<Date>;
  decided_by_type: string | null;
  decided_by_id: string | null;
  decided_at: Date | null;
  comment: string | null;
  applied_at: Date | null;
}

/** A path a renamed resource had, which still answers until it expires. */
export interface ResourceAliasTable {
  workspace_id: string;
  path: string;
  tenant_id: string;
  resource_id: string;
  kind: string;
  created_at: Generated<Date>;
  expires_at: Date;
  last_used_at: Date | null;
}

/**
 * The saved query a data input of a deployed interface or dashboard named when it was deployed, by
 * its key. `dashboard_id` is the resource; `widget_id` is where the input is: `page/widget/input` on
 * an interface, `widget/input` on a dashboard.
 */
export interface DashboardWidgetQueryTable {
  dashboard_id: string;
  widget_id: string;
  workspace_id: string;
  tenant_id: string;
  dashboard_key: string;
  /** The path the input names, as written in the page. */
  path: string;
  /** The key of the query that path named at deploy time. */
  query_key: string;
}

export interface ResourceVersionTable {
  resource_id: string;
  version: number;
  tenant_id: string;
  workspace_id: string;
  kind: string;
  schema_version: number;
  key: string;
  path: string;
  title: string | null;
  meta: ColumnType<ResourceMeta, string | undefined, string>;
  ownership: Ownership;
  body: ColumnType<Record<string, unknown> | null, string | null, never>;
  deleted: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface RoleTable {
  id: string;
  tenant_id: string | null;
  workspace_id: string | null;
  name: string;
  description: Generated<string>;
  permissions: string[];
  builtin: Generated<boolean>;
  source_resource_id: string | null;
  created_at: Generated<Date>;
}

export interface BindingTable {
  id: string;
  scope_type: ScopeType;
  tenant_id: string | null;
  workspace_id: string | null;
  resource_id: string | null;
  principal_type: PrincipalType;
  principal_id: string | null;
  role_id: string;
  source_resource_id: string | null;
  created_at: Generated<Date>;
}

export interface AccessGrantTable {
  id: string;
  tenant_id: string;
  /** The operator the grant is for, or null when it is an instance account's. */
  member_id: string | null;
  /** The instance account the grant is for (#36). */
  service_account_id: string | null;
  role_id: string;
  reason: string;
  created_at: Generated<Date>;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_by: string | null;
}

export interface TenantKeyTable {
  tenant_id: string;
  wrapped_key: Buffer;
  created_at: Generated<Date>;
}

/** A secret of the instance itself, sealed with the master key under `instance:instance-secret:<name>`. */
export interface InstanceSecretTable {
  name: string;
  sealed: Buffer;
  created_at: Generated<Date>;
}

export interface SecretTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  name: string;
  ciphertext: Buffer;
  created_at: Generated<Date>;
  updated_at: Timestamp;
}

export interface AuditEntryTable {
  id: string;
  occurred_at: Generated<Date>;
  tenant_id: string | null;
  workspace_id: string | null;
  actor_type: string;
  actor_id: string | null;
  api_key_id: string | null;
  access_grant_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details: Json<Record<string, unknown>>;
  ip_address: string | null;
  user_agent: string | null;
  request_id: string | null;
}

/** What to do when a run fails for the last time. Paths of a script and of an HTTP connection. */
export interface FailureAlert {
  script?: string;
  notify?: string;
}

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface BundleTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  version: number;
  digest: string;
  sdk_version: string;
  core_min: string;
  core_below: string;
  storage_key: string;
  size_bytes: number;
  manifest_count: number;
  origin: Generated<"upload" | "compose" | "preview">;
  /**
   * By resource key, what of the version the repository did not have when it last ran here. Null
   * where that was never kept.
   */
  console_changes: ColumnType<
    Record<
      string,
      { basis: string | null } & Pick<ResourceMeta, "keptIn" | "inCode" | "moved">
    > | null,
    string | null | undefined,
    string | null
  >;
  created_by_type: string;
  created_by_id: string | null;
  created_at: Generated<Date>;
}

export interface ResourceDraftTable {
  tenant_id: string;
  workspace_id: string;
  /** The resource the draft is of. The path, for one that is new. */
  key: string;
  title: string | null;
  path: string;
  kind: string;
  schema_version: number;
  body: Json<Record<string, unknown>>;
  deleted: Generated<boolean>;
  revision: Generated<number>;
  updated_by_type: string;
  updated_by_id: string | null;
  updated_at: Generated<Date>;
}

export interface GitRepositoryTable {
  tenant_id: string;
  url: string;
  default_branch: Generated<string>;
  folder: Generated<string>;
  username: Generated<string>;
  credential: Buffer;
  paused: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  verified_at: Date | null;
  credential_kind: Generated<string>;
  release_branch: Generated<string | null>;
  /** The branch the tenant's access is committed to. */
  tenant_branch: Generated<string | null>;
  /** The folder `volvel.yaml` named when a branch was last read. Null: it names none. */
  file_folder: Generated<string | null>;
  /** When a branch's `volvel.yaml` was last read, by a sync or a check. Null: not yet. */
  file_read_at: Generated<Date | null>;
  /** When the sealed credential was last set, and by whom. Stamped by a trigger. */
  credential_set_at: ColumnType<Date | null, never, never>;
  credential_set_by_type: ColumnType<string | null, never, never>;
  credential_set_by_id: ColumnType<string | null, never, never>;
}

export type GitState = "never" | "synced" | "ahead" | "behind" | "conflict" | "error";

export interface WorkspaceGitTable {
  workspace_id: string;
  tenant_id: string;
  branch: string;
  synced_commit: Generated<string | null>;
  synced_files: ColumnType<Record<string, string>, string | undefined, string>;
  synced_said: ColumnType<Record<string, string> | null, string | null | undefined, string | null>;
  /** The folder those files were kept in, null for a sync before this was kept. */
  synced_folder: Generated<string | null>;
  state: Generated<GitState>;
  last_error: Generated<string | null>;
  lease_until: Generated<Date | null>;
  updated_at: Generated<Date>;
}

export interface GitOperationTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  kind: "push" | "pull";
  status: "done" | "nothing" | "refused" | "failed";
  commit_id: string | null;
  message: string | null;
  detail: Json<Record<string, unknown>>;
  created_by_type: string;
  created_by_id: string | null;
  created_at: Generated<Date>;
}

export interface DeploymentTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  bundle_id: string;
  previous_bundle_id: string | null;
  promoted_from_workspace_id: Generated<string | null>;
  summary: Json<Record<string, unknown>>;
  message: Generated<string | null>;
  created_by_type: string;
  created_by_id: string | null;
  created_at: Generated<Date>;
}

export interface ConnectionGroupMemberTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  group_path: string;
  key: string;
  label: Generated<string>;
  config: Json<Record<string, unknown>>;
  credential: Buffer | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  /** When the sealed credential was last set, and by whom. Stamped by a trigger. */
  credential_set_at: ColumnType<Date | null, never, never>;
  credential_set_by_type: ColumnType<string | null, never, never>;
  credential_set_by_id: ColumnType<string | null, never, never>;
}

export interface ConnectionBindingTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  path: string;
  config: Json<Record<string, unknown>>;
  credential: Buffer | null;
  /** An OAuth connection's tokens, sealed with the tenant's key. */
  oauth_tokens: Buffer | null;
  /** Where an OAuth connection's authorization stands. No secret. */
  oauth: Json<ConnectionOAuth> | null;
  /** The kind of connector it was bound or deployed as. Null for a binding older than this. */
  connector: string | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  /** When the sealed credential was last set, and by whom. Stamped by a trigger. */
  credential_set_at: ColumnType<Date | null, never, never>;
  credential_set_by_type: ColumnType<string | null, never, never>;
  credential_set_by_id: ColumnType<string | null, never, never>;
}

export interface ConnectionOAuth {
  status: "connected" | "needs_reconnect";
  /** When the access token stops working. */
  expiresAt: string | null;
  scopes: string[];
  connectedBy: string;
  connectedAt: string;
  /** Why it needs reconnecting. */
  problem?: string;
}

export interface ConnectionOAuthStateTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  path: string;
  state_hash: string;
  secrets: Buffer;
  started_by: string;
  return_to: string | null;
  answered_at: Date | null;
  expires_at: Timestamp;
  created_at: Generated<Date>;
}

export interface PromotionRequestTable {
  id: string;
  tenant_id: string;
  source_workspace_id: string;
  target_workspace_id: string;
  bundle_id: string;
  digest: string;
  version: number;
  note: string | null;
  requested_by_type: string;
  requested_by_id: string | null;
  status: Generated<"pending" | "promoted" | "declined" | "withdrawn" | "superseded">;
  decided_by_type: string | null;
  decided_by_id: string | null;
  decided_at: Date | null;
  comment: string | null;
  deployment_id: string | null;
  created_at: Generated<Date>;
}

export interface ApprovalLinkTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  flow_run_id: string;
  node_id: string;
  member_id: string;
  token_hash: string;
  expires_at: Timestamp;
  used_at: Date | null;
  decided_at: Date | null;
  created_at: Generated<Date>;
}

export interface VariableValueTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  path: string;
  value: string;
  created_at: Generated<Date>;
  updated_at: Timestamp;
}

type NullableJson = ColumnType<unknown, string | null | undefined, string | null>;

export interface RunTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  /** The resource it is a run of. Null when that was not in the registry when it started. */
  resource_id: string | null;
  script_path: string;
  /** The worker pool the run waits for. Null for the default pool. */
  pool: Generated<string | null>;
  bundle_id: string;
  status: RunStatus;
  attempt: Generated<number>;
  max_attempts: number;
  queue_job_id: string | null;
  priority: Generated<number>;
  trigger_type: string;
  trigger_detail: Json<Record<string, unknown>>;
  started_by_type: string;
  started_by_id: string | null;
  idempotency_key: string;
  input: NullableJson;
  input_ref: string | null;
  output: NullableJson;
  output_ref: string | null;
  error: ColumnType<
    { message: string; stack?: string } | null,
    string | null | undefined,
    string | null
  >;
  alert: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  worker_id: string | null;
  flow_run_id: string | null;
  /** The model run it is the work of: a code model's run (decision 0017). */
  model_run_id: Generated<string | null>;
  step_node: string | null;
  step_item: string | null;
  created_at: Generated<Date>;
  scheduled_for: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
  last_heartbeat_at: Date | null;
  /** The most its script's process was seen to hold, in MB. Null when it was never looked at. */
  peak_memory_mb: Generated<number | null>;
  /** Since when a trigger source's answer waits to be passed on. Null for any other run. */
  relay_pending_since: Generated<Date | null>;
  tags: Generated<string[]>;
  /** The first line of the error, kept by the database. */
  error_summary: Generated<string | null>;
  /** A short, redacted line of the output, written when the run ends. */
  output_summary: Generated<string | null>;
  /** The value of the script's concurrency key in this run's input, when it has one. */
  concurrency_key: Generated<string | null>;
  /** The trace it is part of: 32 hex digits. Null on one from before traces were kept. */
  trace_id: string | null;
  /** The span it hangs from in that trace, when something that had one started it. */
  trace_parent: string | null;
}

export interface RunLogTable {
  run_id: string;
  seq: Generated<string>;
  attempt: number;
  logged_at: Date;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  fields: Json<Record<string, unknown>>;
}

export interface TriggerStateTable {
  resource_id: string;
  /** Empty for a trigger resource. The trigger node's ID for a trigger inside a flow. */
  node_id: Generated<string>;
  tenant_id: string;
  workspace_id: string;
  type: "schedule" | "webhook" | "event" | "form" | "inputs";
  target_kind: Generated<"script" | "flow" | "model">;
  /** The path of the script or flow the trigger starts. */
  target_path: string;
  enabled: boolean;
  next_fire_at: Date | null;
  last_fired_at: Date | null;
  token_hash: string | null;
  token_encrypted: Buffer | null;
  event_name: string | null;
  filter: string | null;
  config: ColumnType<Record<string, unknown>, string | undefined, string>;
  /** Where a polling trigger source had got to. */
  cursor: Json<unknown> | null;
}

export interface EventTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  name: string;
  payload: Json<Record<string, unknown>>;
  source_type: string;
  source_id: string | null;
  depth: Generated<number>;
  occurred_at: Generated<Date>;
}

export type FlowRunStatus = "running" | "succeeded" | "failed" | "cancelled";
export type StepStatus = "running" | "waiting" | "succeeded" | "failed" | "skipped" | "cancelled";
type ErrorColumn = ColumnType<{ message: string } | null, string | null | undefined, string | null>;

export interface FlowRunTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  /** The resource it is a run of. Null when that was not in the registry when it started. */
  resource_id: string | null;
  flow_path: string;
  bundle_id: string;
  trigger_node: string;
  trigger_type: string;
  trigger_detail: Json<Record<string, unknown>>;
  status: FlowRunStatus;
  input: NullableJson;
  input_ref: string | null;
  output: NullableJson;
  /** Where the output is kept when it was too large for the row. */
  output_ref: Generated<string | null>;
  error: ErrorColumn;
  alert: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  parent_flow_run_id: string | null;
  parent_node: string | null;
  parent_item: string | null;
  started_by_type: string;
  started_by_id: string | null;
  idempotency_key: string;
  /** What a respond step answered the request that started the run. */
  response: NullableJson;
  created_at: Generated<Date>;
  finished_at: Date | null;
  tags: Generated<string[]>;
  /** The first line of the error, kept by the database. */
  error_summary: Generated<string | null>;
  /** A short, redacted line of the output, written when the run ends. */
  output_summary: Generated<string | null>;
  /** The flow run this one retries. */
  retry_of: string | null;
  /** The trace it is part of: 32 hex digits. Null on one from before traces were kept. */
  trace_id: string | null;
  /** The span it hangs from in that trace, when something that had one started it. */
  trace_parent: string | null;
}

/** A model run's status (decision 0014 §1). The words people see are the console's (#402). */
export type ModelRunStatus =
  | "waiting"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "tests_failed"
  | "blocked"
  | "skipped"
  | "cancelled";

export type PipelineRunStatus = "running" | "succeeded" | "failed" | "cancelled";

/** One start of one or more models, and what runs after them (decision 0014 §1, #401). */
export interface PipelineRunTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  bundle_id: string | null;
  status: PipelineRunStatus;
  /** The model asked for first: the run log's target. */
  model_path: string;
  models: ColumnType<string[], string[], string[]>;
  downstream: Generated<boolean>;
  to_models: ColumnType<string[], string[] | undefined, string[]>;
  /** Every model the asked model reads, directly or not, ran first (#673). */
  upstream: Generated<boolean>;
  /** A run of a whole pipeline: the folder whose models it ran (#673). Null otherwise. */
  pipeline: ColumnType<string | null, string | null | undefined, string | null>;
  trigger_type: "manual" | "schedule" | "inputs" | "retry";
  trigger_detail: Json<Record<string, unknown>>;
  started_by_type: string;
  started_by_id: string | null;
  started_from: "console" | "cli" | "api" | "assistant" | "trigger";
  idempotency_key: string | null;
  retry_of: string | null;
  tags: ColumnType<string[], string[] | undefined, string[]>;
  /** It read every row, and replaced each table it wrote whole (decision 0019 §5). */
  full_refresh: Generated<boolean>;
  /**
   * A backfill's range, both days included, and its slice (decision 0019 §6). Null for a run that
   * is not a backfill. A `date` is read as a Date at local midnight: `dayOf` gives it back.
   */
  range_from: ColumnType<Date | null, string | null | undefined, string | null>;
  range_to: ColumnType<Date | null, string | null | undefined, string | null>;
  slice: ColumnType<
    "day" | "week" | "month" | null,
    "day" | "week" | "month" | null | undefined,
    "day" | "week" | "month" | null
  >;
  error: ErrorColumn;
  error_summary: Generated<string | null>;
  alert: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  /** Whether a person was told that it still waits for a worker (#1206). */
  wait_told: Generated<boolean>;
  trace_id: string | null;
  created_at: Generated<Date>;
  finished_at: Date | null;
}

/** Each time a model's table went past its freshness target (#401). */
export interface ModelFreshnessTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  /** The path the model had when its table went stale: it is found by `resource_id`. */
  model_path: string;
  resource_id: string | null;
  stale_since: Date;
  fresh_at: Date | null;
  alert: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  created_at: Generated<Date>;
}

/**
 * What a model had read of its inputs when its workspace arrived as a copy (#1182). `read` and
 * `unknown` hold counts of the copy's own writes, by the ID of the input's table.
 */
interface ModelCopiedTable {
  resource_id: string;
  tenant_id: string;
  workspace_id: string;
  built: boolean;
  read: ColumnType<Record<string, number>, string, string>;
  /** Null for a copy older than this table, until its counts are taken (`settleCopied`). */
  unknown: ColumnType<Record<string, number> | null, string, string>;
  copied_at: Generated<Date>;
}

/**
 * A partition of a model's derived table, and the last run that wrote it (decision 0021 §5,
 * #525). One row per partition, kept while the model is deployed with the same grain.
 */
export interface ModelPartitionTable {
  tenant_id: string;
  workspace_id: string;
  /** The model, by its resource, so a rename keeps its record. */
  resource_id: string;
  grain: "day" | "week" | "month";
  /** The partition's first day. */
  starts: ColumnType<Date | string, string, string>;
  /** The last run that wrote it, or `running` while one does. */
  status: "succeeded" | "failed" | "tests_failed" | "cancelled" | "running";
  model_run_id: string | null;
  pipeline_run_id: string | null;
  /** Its rows after its last successful write. */
  rows: ColumnType<string | null, number | null | undefined, number | null>;
  succeeded_at: Date | null;
  finished_at: Date | null;
}

/** Which model run wrote a table, beside the catalog in the database that holds it (decision 0014 §3). */
export interface DataModelWriteTable {
  model_run_id: string;
  table_id: string;
  written_at: Generated<Date>;
}

/** One model in one pipeline run (decision 0014 §1, #400). */
/** What an extract's run read (decision 0018): its source table, and the snapshot it read it in. */
export interface ExtractSnapshot {
  /** The data source's path. */
  source: string;
  /** The table's name in the schema the source is bound to. */
  table: string;
  /** The source's clock when the snapshot was taken, as Postgres wrote it; null until it is read. */
  at: string | null;
  /** The rows the snapshot gave; null until it is read. */
  rows: number | null;
}

/**
 * How a model's run read and wrote, as its definition said when the run started (#625): a run's
 * page says what the run did from it, not from today's definition.
 */
export interface ModelRunReads {
  /** The merge key, or a history's key; empty for a replace or an append. */
  key: string[];
  /** The column an incremental model reads new rows by; null for a model that reads every row. */
  by: string | null;
  /** Its lookback as the model said it ("2 days", 1000); null when not incremental or left out. */
  lookback: string | number | null;
  /** A partitioned model's grain (decision 0021); null for one that is not partitioned. */
  partition: "day" | "week" | "month" | null;
}

export interface ModelRunTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  /** The pipeline run it is part of (#401). Null for one started on its own. */
  pipeline_run_id: string | null;
  resource_id: string | null;
  model_path: string;
  model_key: string;
  /** The derived table's path when it ran. */
  table_path: string;
  /** Its place in the pipeline run's order. */
  position: Generated<number>;
  status: ModelRunStatus;
  job_id: string | null;
  /** The run of the same model it waits for. */
  waiting_for: string | null;
  /** The model runs of its pipeline run whose tables it reads: it waits for them (#401). */
  after: ColumnType<string[], string[] | undefined, string[]>;
  write_mode: "replace" | "append" | "merge" | "history";
  /** The statement the platform built and ran. */
  statement: string | null;
  rows_given: ColumnType<string | null, number | null | undefined, number | null>;
  rows_inserted: ColumnType<string | null, number | null | undefined, number | null>;
  rows_updated: ColumnType<string | null, number | null | undefined, number | null>;
  rows_deleted: ColumnType<string | null, number | null | undefined, number | null>;
  /** A history run: versions closed because their tracked values changed (decision 0020 §8). */
  rows_closed: ColumnType<string | null, number | null | undefined, number | null>;
  /** A history run: versions closed because a full read no longer gave their key. */
  rows_gone: ColumnType<string | null, number | null | undefined, number | null>;
  /** How many rows of each input the run read, by its path: never more than the input held. */
  rows_read: ColumnType<Record<string, number> | null, string | null | undefined, string | null>;
  /** The version of the model it read. Null for a run made before 0.15. */
  model_version: Generated<number | null>;
  /** Each input's change mark when the run started, by its path. */
  input_marks: ColumnType<Record<string, number> | null, string | null | undefined, string | null>;
  /** The same counts by the ID of the input's table, which a rename keeps. Null before 0.15. */
  table_marks: ColumnType<Record<string, number> | null, string | null | undefined, string | null>;
  /** Each test, whether it held, and a sample of the rows that broke it. */
  tests: NullableJson;
  /** The backend that ran the write, for a cancel. */
  backend_pid: number | null;
  /**
   * The window an incremental model read, as Postgres writes its `by` column's type: from, which
   * it included, to, which it did not. Null for no bound (decision 0019 §7).
   */
  window_by: Generated<string | null>;
  window_from: Generated<string | null>;
  window_to: Generated<string | null>;
  /** The highest value of `by` its table held after the write. Never read to start a run. */
  watermark: Generated<string | null>;
  /** Its slice of a backfill's range, from 0. Null for a run that is not a slice. */
  slice: Generated<number | null>;
  /** A code model's: the `run` a worker runs its code in (decision 0017 §4), whose logs it shows. */
  run_id: Generated<string | null>;
  /**
   * An extract's read (decision 0018): the source and table, and once its worker has read them, the
   * source's clock at the snapshot and the rows it gave. Null for a model that is not an extract.
   */
  snapshot: ColumnType<ExtractSnapshot | null, string | null | undefined, string | null>;
  /** How it read and wrote, as its definition said when it started (#625). Null before 0.12. */
  reads: ColumnType<ModelRunReads | null, string | null | undefined, string | null>;
  error: ColumnType<
    {
      code: string;
      message: string;
      stack?: string;
      location?: { file: string; line: number; column: number };
    } | null,
    string | null | undefined,
    string | null
  >;
  created_at: Generated<Date>;
  started_at: Date | null;
  finished_at: Date | null;
}

/** A landing session's status (decision 0016 §1). */
export type LandingSessionStatus =
  "open" | "committed" | "writing" | "written" | "failed" | "dropped";

/** A column a landing session stages: its name, its name in the table, and its Postgres type. */
export interface LandingColumn {
  name: string;
  physical: string;
  type: string;
}

/** What a worker last read of a data source's table, for an extract model (decision 0018 §5). */
export interface DataSourceDescriptionTable {
  tenant_id: string;
  workspace_id: string;
  source: string;
  table_name: string;
  /** The table's columns and key, or null when the source has no such table. */
  description: unknown;
  described_at: Date;
  task_id: string | null;
}

/**
 * The description of its source table an extract's derived table was built from, at its last
 * deploy (#606): its runs read the source as that deploy read it.
 */
export interface ExtractBuiltFromTable {
  tenant_id: string;
  workspace_id: string;
  resource_id: string;
  source: string;
  table_name: string;
  description: ColumnType<unknown, string, string>;
  described_at: Date;
  built_at: Generated<Date>;
  /** The version it was built from (decision 0026 §1); null for one built before versions. */
  version_id: ColumnType<string | null, string | null | undefined, string | null>;
}

/** A version of a data source's table: kept when a read finds it changed (decision 0026 §1). */
export interface DataSourceVersionTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  source: string;
  table_name: string;
  /** The whole description, or null for a table gone. */
  description: ColumnType<unknown, string | null, string | null>;
  changes: ColumnType<unknown, string, string>;
  first_seen_at: Date;
  last_seen_at: Date;
  task_id: string | null;
  asked: "deploy" | "run" | "schedule" | "person";
  asked_by: string | null;
}

/** A change that breaks an extract, and what it breaks downstream (decision 0026 §5, §6). */
export interface DataSourceFindingTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  model_path: string;
  resource_id: string | null;
  source: string;
  table_name: string;
  version_id: string;
  changes: ColumnType<unknown, string, string>;
  breaks: ColumnType<unknown, string | undefined, string>;
  unchecked: ColumnType<unknown, string | undefined, string>;
  found_at: Generated<Date>;
  alert: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  closed_at: Date | null;
  closed_why: "deployed" | "changed back" | "removed" | "unbound" | "replaced" | null;
}

/** The rows one attempt of a model run's work lands, before its write (decision 0016, #515). */
export interface LandingSessionTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  model_run_id: string;
  holder_kind: "task" | "run";
  holder_id: string;
  attempt: number;
  table_id: string;
  columns: ColumnType<LandingColumn[], string, string>;
  /** The dedicated database location the table is in; null for Volvel's own. */
  location: string | null;
  status: Generated<LandingSessionStatus>;
  chunks: Generated<number>;
  rows: ColumnType<string, number | undefined, number>;
  bytes: ColumnType<string, number | undefined, number>;
  job_id: string | null;
  error: ColumnType<
    { code: string; message: string } | null,
    string | null | undefined,
    string | null
  >;
  created_at: Generated<Date>;
  ended_at: Date | null;
  cleared_at: Date | null;
}

export interface StepRunTable {
  flow_run_id: string;
  node_id: string;
  item_key: Generated<string>;
  status: StepStatus;
  output_name: string | null;
  output: NullableJson;
  output_ref: string | null;
  /** What the step was given, as its expressions came to. Null for a kind that keeps it on its run, and for a step from before this was kept. */
  input: NullableJson;
  input_ref: string | null;
  error: ErrorColumn;
  handled: Generated<boolean>;
  run_id: string | null;
  child_flow_run_id: string | null;
  wake_at: Date | null;
  detail: ColumnType<Record<string, unknown>, string | undefined, string>;
  /** The ID of the principal that decided: a member, a service account. */
  decided_by: string | null;
  decided_by_type: string | null;
  /** Where: console, api, mcp, app, email or test (the starter of a test run, as themselves). */
  decided_via: string | null;
  decision_comment: string | null;
  started_at: Generated<Date>;
  finished_at: Date | null;
}

/** An input a person kept as a named sample of a flow's start (masked, at most 256 KB). */
export interface FlowSampleTable {
  id: Generated<string>;
  tenant_id: string;
  workspace_id: string;
  /** The flow's resource key and the start's key (or step name): both survive a rename. */
  flow_key: string;
  start_key: string;
  name: string;
  input: Json<unknown>;
  /** The run it was saved from. No foreign key: deleting the run leaves the sample. */
  flow_run_id: string | null;
  created_by_type: string | null;
  created_by_id: string | null;
  created_at: Generated<Date>;
}

export interface FlowLayoutTable {
  resource_id: string;
  positions: Json<Record<string, { x: number; y: number }>>;
  updated_at: Timestamp;
}

export interface WorkerCredentialTable {
  id: string;
  tenant_id: string;
  workspace_id: string | null;
  name: string;
  prefix: string;
  token_hash: string;
  managed: Generated<boolean>;
  pool: Generated<string | null>;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Generated<Date>;
}

export interface WorkerTable {
  id: string;
  credential_id: string;
  tenant_id: string;
  version: string | null;
  /** The machine the worker runs on, when the one that started it says. */
  machine: Generated<string | null>;
  /**
   * The connectors it said it reads, last time it asked for work (decision 0023 §9). Null when
   * it said nothing, as a worker older than 0.12 does: it reads Postgres only.
   */
  connectors: Generated<string[] | null>;
  /** The kinds of job its claims named, together (`run`, `extract`, …). Null when not known yet. */
  kinds: Generated<string[] | null>;
  started_at: Generated<Date>;
  last_seen_at: Timestamp;
}

export type CatalogStatus = "active" | "retired";

export interface DataTableTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  resource_id: string | null;
  name: string;
  physical_name: string;
  status: CatalogStatus;
  policy: ColumnType<
    { type: "open" } | { type: "owner"; column: string },
    string | undefined,
    string
  >;
  previous_names: Generated<string[]>;
  retired_at: Date | null;
  created_at: Generated<Date>;
  /** The column that stands for a row where another table refers to it. */
  display_column: string | null;
  /** Where the table was managed (`code` or `ui`) when it was retired. Null while it is active. */
  managed_in: string | null;
  /** The path of the model that builds it, for a derived table (decision 0013). Null for a custom table. */
  built_by: string | null;
}

/**
 * One writing statement on a workspace table, appended by its change trigger until the
 * fold reads it (#423). In the database that holds the table.
 */
export interface DataChangeTable {
  table_id: string;
  at: Date;
}

/** A workspace table's change mark: only the fold writes it. */
export interface DataMarkTable {
  table_id: string;
  /** How many writing statements have been folded in. Only goes up. */
  sequence: ColumnType<string, number | string, number | string>;
  /** When the last of them ran. */
  changed_at: Timestamp;
  folded_at: Timestamp;
}

/** What a column keeps beside its type. */
export interface DataColumnOptions {
  /** An enum's values, in order, each with its label and color. */
  values?: { value: string; label?: string; color?: string }[];
  /** Values the column had and no longer offers. Rows may still hold them. */
  retired?: string[];
}

export interface DataColumnTable {
  id: string;
  table_id: string;
  name: string;
  physical_name: string;
  type: string;
  required: Generated<boolean>;
  is_unique: Generated<boolean>;
  default_value: ColumnType<unknown, string | null | undefined, string | null>;
  reference_table: string | null;
  /** For a reference: `restrict`, `set_null` or `cascade`. Null means `restrict`. */
  on_delete: string | null;
  options: ColumnType<DataColumnOptions | null, string | null | undefined, string | null>;
  previous_names: Generated<string[]>;
  status: CatalogStatus;
  retired_at: Date | null;
  created_at: Generated<Date>;
  /** Its place among the table's columns, as its definition gave it. Null: made before places were kept. */
  position: ColumnType<number | null, number | null | undefined, number | null>;
}

export interface DataSourceBindingTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  path: string;
  config: Json<Record<string, unknown>>;
  /** The kind of database it was set up for: `postgres`, `mysql` or `sqlserver` (decision 0023). */
  connector: Generated<string>;
  /**
   * Who reaches it (decision 0024): `instance`, the control plane itself, or `workers`, only a
   * worker of its pool, through tasks, read-only.
   */
  reach: Generated<"instance" | "workers">;
  /** The pool of workers that reads it in this workspace. Null: its definition's `worker:`. */
  pool: Generated<string | null>;
  credential: Buffer | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  /** When the sealed credential was last set, and by whom. Stamped by a trigger. */
  credential_set_at: ColumnType<Date | null, never, never>;
  credential_set_by_type: ColumnType<string | null, never, never>;
  credential_set_by_id: ColumnType<string | null, never, never>;
}

export interface FileTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  name: string;
  content_type: string;
  size_bytes: ColumnType<string, number, never>;
  storage_key: string;
  created_by_type: string;
  created_by_id: string | null;
  created_at: Generated<Date>;
}

/** A file a row used to name: kept until the tenant's history of changes has run out. */
export interface RowFileHistoryTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  file_id: string;
  table_name: string;
  row_id: string;
  column_name: string;
  replaced_by_type: string;
  replaced_by_id: string | null;
  replaced_at: Generated<Date>;
}

export interface WorkspaceCloneTable {
  id: string;
  tenant_id: string;
  source_workspace_id: string;
  workspace_id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  with_data: boolean;
  safe: boolean;
  report: Json<Record<string, unknown>>;
  error: string | null;
  created_by_type: string;
  created_by_id: string | null;
  created_at: Generated<Date>;
  finished_at: Date | null;
}

export interface DatabaseLocationTable {
  name: string;
  description: Generated<string>;
  connection_encrypted: Buffer;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Tables shared by every tenant in Volvel's own database. */
export interface BundleAssetTable {
  tenant_id: string;
  sha256: string;
  size_bytes: number;
  storage_key: string;
  created_at: Generated<Date>;
}

/** One version of a developer's widget that a workspace deployed; its files are in `bundle_asset`. */
export interface WidgetVersionTable {
  workspace_id: string;
  tenant_id: string;
  type: string;
  version: string;
  definition: Json<Record<string, unknown>>;
  files: Json<{ path: string; sha256: string; size: number; contentType: string }[]>;
  files_digest: string;
  bundle_id: string;
  created_at: Generated<Date>;
}

export interface EndUserTable {
  id: string;
  tenant_id: string;
  email: string;
  name: Generated<string>;
  password_hash: string | null;
  attributes: ColumnType<Record<string, string>, string | undefined, string>;
  disabled_at: Date | null;
  /** Who turned the account off: a person here, or the tenant's identity provider. */
  disabled_by: "hand" | "provider" | null;
  last_signed_in_at: Date | null;
  /** When a link mailed to the address was used, or an identity provider vouched for it (#31). */
  email_proved_at: Date | null;
  /** Signed up where mail is sent, and the link not used yet: no sign-in until it is. */
  awaiting_proof: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EndUserGroupTable {
  id: string;
  tenant_id: string;
  key: Generated<string>;
  name: string;
  /** Values of a provider's groups claim that put someone in the group, as a release said. */
  sso_values: Generated<string[]>;
  managed_by: Generated<ManagedBy>;
  description: Generated<string>;
  created_at: Generated<Date>;
}

export interface EndUserGroupMemberTable {
  group_id: string;
  end_user_id: string;
  created_at: Generated<Date>;
}

export interface EndUserTokenTable {
  id: string;
  tenant_id: string;
  end_user_id: string;
  purpose: "invite" | "reset" | "prove";
  token_hash: string;
  /** The link went to the address by mail: using it proves the address. */
  mailed: Generated<boolean>;
  /** Who of the tenant made the link for the person. Null where they asked for it themselves. */
  made_by_type: string | null;
  made_by_id: string | null;
  expires_at: Timestamp;
  used_at: Date | null;
  decided_at: Date | null;
  created_at: Generated<Date>;
}

export interface MemberPasswordTokenTable {
  id: string;
  member_id: string;
  token_hash: string;
  expires_at: Timestamp;
  used_at: Date | null;
  /** The link went to the account's own address and was not handed to whoever asked for it. */
  mailed: Generated<boolean>;
  /** Who made the link; it matters only for a link that was handed back. */
  made_by_type: string | null;
  made_by_id: string | null;
  /** The tenant the link was made in; null where an operator made it at the instance. */
  made_in_tenant_id: string | null;
  created_at: Generated<Date>;
}

export interface AppSessionTable {
  id: string;
  tenant_id: string;
  principal_type: "end_user" | "member";
  principal_id: string;
  token_hash: string;
  host: string;
  expires_at: Timestamp;
  ip_address: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
}

export interface AppHandoffTable {
  id: string;
  tenant_id: string;
  member_id: string;
  code_hash: string;
  host: string;
  expires_at: Timestamp;
  used_at: Date | null;
  created_at: Generated<Date>;
}

export interface AppDomainTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  app_path: string;
  hostname: string;
  enabled: Generated<boolean>;
  verified_at: Date | null;
  /** Enabled by an operator without verifying: the tenant may enable it again after disabling it. */
  enabled_by_operator: Generated<boolean>;
  checked_at: Date | null;
  check_error: string | null;
  record_gone_at: Date | null;
  created_by_type: string;
  created_by_id: string | null;
  created_at: Generated<Date>;
}

/** Theme token overrides, for light and for dark. */
export interface ThemeValues {
  tokens?: Record<string, string>;
  dark?: Record<string, string>;
}

export interface TenantPortalTable {
  tenant_id: string;
  sign_up: Generated<boolean>;
  theme: ColumnType<ThemeValues, string | undefined, string>;
  logo_key: string | null;
  logo_content_type: string | null;
  /** The icons made from the logo, by size in pixels: each a key in file storage. */
  icons: ColumnType<Record<string, string>, string | undefined, string>;
  updated_at: Generated<Date>;
}

export interface ResourceDraftHistoryTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  key: string;
  path: string;
  kind: string;
  schema_version: number;
  body: Json<Record<string, unknown>>;
  deleted: Generated<boolean>;
  revision: number;
  reason: "replaced" | "set_aside";
  saved_by_type: string;
  saved_by_id: string | null;
  saved_at: Date;
  kept_at: Generated<Date>;
}

export interface HealthCheckTable {
  workspace_id: string;
  tenant_id: string;
  kind: "data_source" | "connection";
  path: string;
  ok: boolean;
  problem: string | null;
  latency_ms: number | null;
  checked_at: Generated<Date>;
  /** `unknown`: no worker took the check (decision 0024 §7). Null: as `ok` says. */
  state: Generated<"ok" | "failing" | "unknown" | null>;
}

export interface DashboardShareTable {
  dashboard_id: string;
  group_id: string;
  tenant_id: string;
}

/** One of a member's own settings, kept on the server, never audited. */
export interface MemberPreferenceTable {
  member_id: string;
  key: string;
  value: Json<unknown>;
  updated_at: Generated<Date>;
}

/** One setting of an app end user's own: the end-user side of `member_preference`. */
export interface EndUserPreferenceTable {
  end_user_id: string;
  key: string;
  value: Json<unknown>;
  updated_at: Generated<Date>;
}

/** A list as a member saved it, by name. */
export interface MemberSavedViewTable {
  id: string;
  member_id: string;
  tenant_id: string;
  workspace_id: string | null;
  list: string;
  name: string;
  state: Json<Record<string, unknown>>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** An entity a member opened last in a tenant, for the command palette. */
export interface MemberRecentItemTable {
  member_id: string;
  tenant_id: string;
  kind: string;
  ref: string;
  workspace_id: string;
  visited_at: Generated<Date>;
}

export interface MemberRecentScopeTable {
  member_id: string;
  tenant_id: string;
  workspace_id: string | null;
  visited_at: Generated<Date>;
}

export type AssistantProvider = "anthropic" | "openai" | "gemini" | "scripted";

/** What the last check of a tenant's saved assistant key found. Never the key. */
export interface AssistantKeyCheck {
  result: "ok" | "refused" | "unreachable";
  at: string;
  words: string;
}

/** The assistant's settings for one tenant (#260). The key is sealed and never returned. */
export interface TenantAssistantTable {
  tenant_id: string;
  provider: AssistantProvider;
  model: string | null;
  credential: Buffer | null;
  /** When the sealed key was last set, and by whom. Stamped by a trigger. */
  credential_set_at: ColumnType<Date | null, never, never>;
  credential_set_by_type: ColumnType<string | null, never, never>;
  credential_set_by_id: ColumnType<string | null, never, never>;
  enabled: Generated<boolean>;
  /** A bigint, read as a string. */
  monthly_cap_tokens: ColumnType<string | null, number | null, number | null>;
  last_check: ColumnType<AssistantKeyCheck | null, string | null, string | null>;
  /** Whether people may turn Auto on in a chat (#288). Allowed by default. */
  auto_allowed: Generated<boolean>;
  /** How hard the assistant thinks before it answers (#375). Standard by default. */
  thinking: Generated<AssistantThinking>;
  updated_at: Generated<Date>;
}

/** How hard the assistant thinks: each provider's own setting, in three steps (#375). */
export type AssistantThinking = "light" | "standard" | "thorough";

/** A flow or script a tenant admin lets the assistant run without asking, in Auto (#288). */
export interface AssistantUnaskedRunTable {
  resource_id: string;
  tenant_id: string;
  workspace_id: string;
  added_at: Generated<Date>;
}

/** A model folder a tenant admin lets the assistant run without asking, in Auto (#497). */
export interface AssistantUnaskedFolderTable {
  tenant_id: string;
  workspace_id: string;
  path: string;
  added_at: Generated<Date>;
}

/** How a chat runs its tools (#288): every change on a card, or what can be undone by itself. */
export type AssistantMode = "ask_first" | "auto";

export type AssistantRole = "user" | "assistant" | "tool";
/**
 * Why a reply, or one step of it, ended: the provider's reasons (`end`, `tool`, `length`,
 * `refusal`, `error`) and the loop's own (#262).
 */
export type AssistantStop =
  | "end"
  | "tool"
  | "length"
  | "refusal"
  | "error"
  | "waiting"
  | "rate_limited"
  | "cap_reached"
  | "limit"
  | "stopped"
  | "cut_off";

/** One person's conversation with the assistant in one tenant (#261). Only they read it. */
export interface AssistantConversationTable {
  id: string;
  tenant_id: string;
  member_id: string;
  workspace_id: string | null;
  title: string | null;
  created_at: Generated<Date>;
  last_message_at: Generated<Date>;
  /** Bigints, read as strings. */
  input_tokens: ColumnType<string, number | undefined, number | string>;
  output_tokens: ColumnType<string, number | undefined, number | string>;
  /** Of the tokens sent, those read from the provider's cache (#463). Null while none reported. */
  cached_tokens: ColumnType<string | null, number | null | undefined, number | string | null>;
  /** Set while a reply is being written (#262). */
  replying_since: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** Every new chat asks first; the person turns Auto on for one chat (#288). */
  mode: Generated<AssistantMode>;
  /** When the person last pressed Stop here: a reply closed after it was stopped, not cut off (#359). */
  stop_asked_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** The conversation's latest turn (#725): its events are in `assistant_turn_event`. */
  turn_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** The last message kept before the latest turn began. */
  turn_from_seq: ColumnType<number | null, number | null | undefined, number | null>;
  /** Written every few seconds while a replica runs the turn: an old one means it was lost. */
  replying_beat: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** A reply that ended and that the person has not seen yet (#725). */
  unseen: ColumnType<
    AssistantUnseen | null,
    AssistantUnseen | null | undefined,
    AssistantUnseen | null
  >;
}

/** Why a conversation wants the person's eye: its reply is ready, or waits on them (#725). */
export type AssistantUnseen = "ready" | "waiting";

/** One event of a conversation's latest turn, as the stream sends it (#725). */
export interface AssistantTurnEventTable {
  tenant_id: string;
  conversation_id: string;
  turn_id: string;
  seq: number;
  type: string;
  data: ColumnType<unknown, string, string>;
}

/** One message of a conversation, in the neutral format of `@volvel/assistant` (#256, #261). */
export interface AssistantMessageTable {
  id: string;
  conversation_id: string;
  tenant_id: string;
  seq: number;
  role: AssistantRole;
  /** The format's parts, provider data (`meta`) kept intact. */
  parts: ColumnType<unknown[], string, string>;
  context: ColumnType<Record<string, unknown> | null, string | null, string | null>;
  /** The chat's mode as a person's message was sent (#369). None on the assistant's. */
  mode: ColumnType<AssistantMode | null, AssistantMode | null | undefined, AssistantMode | null>;
  provider: string | null;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_tokens: number | null;
  /** The thinking setting the step was written with (#375). Null before it, and for the person's. */
  thinking: ColumnType<AssistantThinking | null, AssistantThinking | null | undefined, never>;
  stop: AssistantStop | null;
  /** What the person was told when the reply ended. */
  stop_message: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Generated<Date>;
}

export type AssistantActionStatus =
  "pending" | "running" | "done" | "declined" | "failed" | "expired";

/** A write the assistant proposed, waiting for the person to confirm it (#262). */
export interface AssistantActionTable {
  id: string;
  tenant_id: string;
  conversation_id: string;
  message_id: string;
  call_id: string;
  position: number;
  workspace_id: string | null;
  tool: string;
  input: ColumnType<unknown, string, string>;
  permission: string | null;
  summary: string;
  diff: ColumnType<unknown, string | null, string | null>;
  status: Generated<AssistantActionStatus>;
  result: ColumnType<unknown, string | null, string | null>;
  created_at: Generated<Date>;
  decided_at: Date | null;
  /** Auto did it by itself, with no card (#288). */
  auto: Generated<boolean>;
  /** When the person undid what Auto saved (#288). */
  undone_at: Date | null;
  /** The kept input differs from the model's call: a value in it was masked. */
  masked: Generated<boolean>;
}

/** The tokens one person used in one tenant in one month (#262). Never lowered. */
export interface AssistantUsageTable {
  tenant_id: string;
  member_id: string;
  /** The month, `YYYY-MM`, in UTC. */
  month: string;
  /** Bigints, read as strings. */
  input_tokens: ColumnType<string, number | undefined, number | string>;
  output_tokens: ColumnType<string, number | undefined, number | string>;
  /** Of the tokens sent, those read from the provider's cache (#463). Null while none reported. */
  cached_tokens: ColumnType<string | null, number | null | undefined, number | string | null>;
  /** The same tokens by the thinking setting they were used with (#375). Written with SQL. */
  by_thinking: ColumnType<
    Partial<Record<AssistantThinking, { input: number; output: number }>>,
    string | undefined,
    string
  >;
}

/** How long a tenant's history is kept. A null column takes the instance's default. */
export interface TenantRetentionTable {
  tenant_id: string;
  runs_days: number | null;
  events_days: number | null;
  refusals_days: number | null;
  audit_days: number | null;
  figures_days: number | null;
  assistant_days: number | null;
  updated_at: Generated<Date>;
}

/** What happened in a tenant, counted per five-minute bucket (#30). */
export interface FigureTable {
  tenant_id: string;
  workspace_id: string | null;
  bucket: Date;
  /** A name ending in `.max` keeps the greatest value written; every other adds up. */
  name: string;
  value: number;
}

/** Work a worker does for the platform that is not a script run (decision 0001). */
export interface TaskTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  pool: string | null;
  kind: "describe" | "deliver" | "test-connection" | "describe-source" | "extract" | "read-source";
  /** The connector of the data source it reads: only a worker that names it takes it. */
  connector: Generated<string | null>;
  request: Json<Record<string, unknown>>;
  subject: string | null;
  status: Generated<"queued" | "running" | "succeeded" | "failed">;
  result: NullableJson;
  error: ColumnType<{ message: string } | null, string | null | undefined, string | null>;
  attempt: Generated<number>;
  worker_id: string | null;
  created_at: Generated<Date>;
  started_at: Date | null;
  finished_at: Date | null;
  last_heartbeat_at: Date | null;
  expires_at: Date;
}

/** A file to remove from the file storage. Its entry goes when the file is gone. */
interface ObjectRemovalTable {
  key: string;
  not_before: Generated<Date>;
  tries: Generated<number>;
  since: Generated<Date>;
  held_until: Date | null;
}

/** One rate-limited key's count in its current window, shared by every replica. */
export interface RateLimitTable {
  key: string;
  hits: number;
  window_ends: Date;
}

export interface WorkerPoolTable {
  id: string;
  tenant_id: string;
  name: string;
  description: Generated<string>;
  created_at: Generated<Date>;
}

export interface ScimRefusalTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  method: string;
  resource: "Users" | "Groups" | "other";
  status: number;
  reason: string;
  occurred_at: Generated<Date>;
}

export interface MemberRecoveryCodeTable {
  id: string;
  member_id: string;
  code_hash: string;
  used_at: Date | null;
  created_at: Generated<Date>;
}

export interface ImportStagingTable {
  id: string;
  created_by: string | null;
  file_name: string;
  size_bytes: ColumnType<string, number, number>;
  inspection: ColumnType<Record<string, unknown>, string, string>;
  created_at: Generated<Date>;
  expires_at: Date;
}

export interface TriggerPauseTable {
  workspace_id: string;
  tenant_id: string;
  path: string;
  node_id: Generated<string>;
  reason: Generated<string>;
  paused_by: string | null;
  paused_at: Generated<Date>;
}

export interface WebhookRefusalTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  path: string;
  node_id: Generated<string>;
  reason: "signature" | "body" | "paused" | "input" | "filter" | "busy" | "error";
  problem: Generated<string>;
  occurred_at: Generated<Date>;
}

export interface InstanceControlTable {
  id: Generated<boolean>;
  triggers_paused: Generated<boolean>;
  reason: string | null;
  updated_at: Generated<Date>;
}

export interface InstanceBrandingTable {
  id: Generated<boolean>;
  product_name: string | null;
  theme: ColumnType<ThemeValues, string | undefined, string>;
  logo_key: string | null;
  logo_content_type: string | null;
  /** The icons made from the logo, by size in pixels: each a key in file storage. */
  icons: ColumnType<Record<string, string>, string | undefined, string>;
  updated_at: Generated<Date>;
}

export interface MemberDashboardTable {
  id: string;
  tenant_id: string;
  workspace_id: string;
  member_id: string;
  title: string;
  body: Json<Record<string, unknown>>;
  shared: Generated<boolean>;
  revision: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface IdentityProviderTable {
  id: string;
  tenant_id: string | null;
  audience: "members" | "end_users";
  protocol: "oidc" | "saml";
  name: string;
  config: Json<Record<string, unknown>>;
  secrets: Buffer | null;
  enabled: Generated<boolean>;
  enforce: Generated<boolean>;
  provision: Generated<boolean>;
  default_role_id: string | null;
  last_test: Json<Record<string, unknown>> | null;
  paused: Generated<boolean>;
  /** How pushes over SCIM are taken. */
  scim: ColumnType<Record<string, unknown>, string | undefined, string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** When the sealed credential was last set, and by whom. Stamped by a trigger. */
  credential_set_at: ColumnType<Date | null, never, never>;
  credential_set_by_type: ColumnType<string | null, never, never>;
  credential_set_by_id: ColumnType<string | null, never, never>;
}

export interface IdentityDomainTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  audience: "members" | "end_users";
  domain: string;
  verified_at: Timestamp | null;
  checked_at: Timestamp | null;
  check_error: string | null;
  record_gone_at: Timestamp | null;
  created_at: Generated<Date>;
}

export interface IdentityLinkTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  subject: string;
  principal_type: "member" | "end_user";
  principal_id: string;
  email: string | null;
  created_at: Generated<Date>;
  last_signed_in_at: Timestamp | null;
}

export interface IdentityGroupMapTable {
  id: string;
  provider_id: string;
  tenant_id: string;
  claim_value: string;
  member_group_id: string | null;
  end_user_group_id: string | null;
  managed_by: Generated<"hand" | "release">;
  created_at: Generated<Date>;
}

export interface SsoStateTable {
  id: string;
  provider_id: string;
  tenant_id: string | null;
  purpose: "sign_in" | "test";
  state_hash: string;
  browser_hash: string;
  secrets: Buffer | null;
  request_id: string | null;
  origin: string;
  return_to: string | null;
  started_by: string | null;
  answered_at: Timestamp | null;
  finish_hash: string | null;
  principal_id: string | null;
  finished_at: Timestamp | null;
  expires_at: Timestamp;
  created_at: Generated<Date>;
}

export interface SsoAssertionTable {
  provider_id: string;
  tenant_id: string | null;
  assertion_key: string;
  expires_at: Timestamp;
}

export interface PlatformSchema {
  platform_migration: PlatformMigrationTable;
  tenant: TenantTable;
  member: MemberTable;
  member_session: MemberSessionTable;
  workspace: WorkspaceTable;
  tenant_member: TenantMemberTable;
  principal_group: PrincipalGroupTable;
  group_member: GroupMemberTable;
  service_account: ServiceAccountTable;
  api_key: ApiKeyTable;
  resource: ResourceTable;
  resource_version: ResourceVersionTable;
  role: RoleTable;
  binding: BindingTable;
  access_grant: AccessGrantTable;
  tenant_key: TenantKeyTable;
  instance_secret: InstanceSecretTable;
  secret: SecretTable;
  audit_entry: AuditEntryTable;
  bundle: BundleTable;
  deployment: DeploymentTable;
  resource_draft: ResourceDraftTable;
  resource_alias: ResourceAliasTable;
  dashboard_widget_query: DashboardWidgetQueryTable;
  tenant_release: TenantReleaseTable;
  git_repository: GitRepositoryTable;
  workspace_git: WorkspaceGitTable;
  git_operation: GitOperationTable;
  connection_binding: ConnectionBindingTable;
  connection_oauth_state: ConnectionOAuthStateTable;
  promotion_request: PromotionRequestTable;
  approval_link: ApprovalLinkTable;
  connection_group_member: ConnectionGroupMemberTable;
  variable_value: VariableValueTable;
  run: RunTable;
  run_log: RunLogTable;
  trigger_state: TriggerStateTable;
  worker_credential: WorkerCredentialTable;
  worker: WorkerTable;
  event: EventTable;
  flow_run: FlowRunTable;
  model_run: ModelRunTable;
  model_partition: ModelPartitionTable;
  landing_session: LandingSessionTable;
  data_source_description: DataSourceDescriptionTable;
  extract_built_from: ExtractBuiltFromTable;
  data_source_version: DataSourceVersionTable;
  data_source_finding: DataSourceFindingTable;
  pipeline_run: PipelineRunTable;
  model_freshness: ModelFreshnessTable;
  model_copied: ModelCopiedTable;
  data_model_write: DataModelWriteTable;
  step_run: StepRunTable;
  flow_layout: FlowLayoutTable;
  flow_sample: FlowSampleTable;
  data_table: DataTableTable;
  data_column: DataColumnTable;
  data_change: DataChangeTable;
  data_mark: DataMarkTable;
  data_source_binding: DataSourceBindingTable;
  file: FileTable;
  row_file_history: RowFileHistoryTable;
  database_location: DatabaseLocationTable;
  workspace_clone: WorkspaceCloneTable;
  bundle_asset: BundleAssetTable;
  widget_version: WidgetVersionTable;
  end_user: EndUserTable;
  end_user_group: EndUserGroupTable;
  end_user_group_member: EndUserGroupMemberTable;
  end_user_token: EndUserTokenTable;
  member_password_token: MemberPasswordTokenTable;
  app_session: AppSessionTable;
  app_handoff: AppHandoffTable;
  app_domain: AppDomainTable;
  tenant_portal: TenantPortalTable;
  identity_provider: IdentityProviderTable;
  identity_domain: IdentityDomainTable;
  identity_link: IdentityLinkTable;
  identity_group_map: IdentityGroupMapTable;
  scim_token: ScimTokenTable;
  scim_user: ScimUserTable;
  scim_group: ScimGroupTable;
  scim_group_member: ScimGroupMemberTable;
  sso_state: SsoStateTable;
  sso_assertion: SsoAssertionTable;
  member_dashboard: MemberDashboardTable;
  instance_branding: InstanceBrandingTable;
  instance_control: InstanceControlTable;
  trigger_pause: TriggerPauseTable;
  import_staging: ImportStagingTable;
  member_recovery_code: MemberRecoveryCodeTable;
  scim_refusal: ScimRefusalTable;
  worker_pool: WorkerPoolTable;
  member_recent_scope: MemberRecentScopeTable;
  member_recent_item: MemberRecentItemTable;
  member_preference: MemberPreferenceTable;
  end_user_preference: EndUserPreferenceTable;
  member_saved_view: MemberSavedViewTable;
  rate_limit: RateLimitTable;
  object_removal: ObjectRemovalTable;
  tenant_retention: TenantRetentionTable;
  tenant_assistant: TenantAssistantTable;
  assistant_unasked_run: AssistantUnaskedRunTable;
  assistant_unasked_folder: AssistantUnaskedFolderTable;
  assistant_conversation: AssistantConversationTable;
  assistant_message: AssistantMessageTable;
  assistant_action: AssistantActionTable;
  assistant_turn_event: AssistantTurnEventTable;
  assistant_usage: AssistantUsageTable;
  task: TaskTable;
  dashboard_share: DashboardShareTable;
  health_check: HealthCheckTable;
  resource_draft_history: ResourceDraftHistoryTable;
  webhook_refusal: WebhookRefusalTable;
  figure: FigureTable;
}
