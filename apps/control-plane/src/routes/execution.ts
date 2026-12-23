import { timingSafeEqual } from "node:crypto";
import type {
  FastifyPluginAsyncTypebox,
  TypeBoxTypeProvider,
} from "@fastify/type-provider-typebox";
import { newId, sql } from "@volvel/db";
import {
  envDeclarations,
  PATH_PATTERN,
  responseHeaderAllowed,
  validateJson,
} from "@volvel/manifest";
import { procProbe } from "@volvel/worker";
import type { FastifyReply } from "fastify";
import { Type } from "typebox";
import { flowContracts, keepConsoleManaged, namedResources } from "../kernel/authoring.js";
import { keepBodies } from "../kernel/data/exact-json.js";
import { forgetHealth } from "../kernel/data/health.js";
import { describeBundleExtracts } from "../kernel/data/source-descriptions.js";
import { summaryAsSaid } from "../kernel/draft-revision.js";
import { badRequest, conflict, guestStart, HttpError, notFound } from "../kernel/errors.js";
import { shownAlert } from "../kernel/execution/alerts.js";
import { arrivingManifests } from "../kernel/execution/arriving.js";
import { bindGroupMember } from "../kernel/execution/bindings.js";
import {
  bindConnectionAs,
  connectionConfigSchema,
  connectionDeclaration,
  testConnectionAs,
  uploadedManifests as uploadedOf,
} from "../kernel/execution/connection-binding.js";
import {
  AuthorizationRefused,
  beginAuthorization,
  callbackAddress,
  finishAuthorization,
} from "../kernel/execution/oauth.js";
import {
  roundedAgain,
  roundedInRequest,
  withShownPaths,
} from "../kernel/execution/rounded-input.js";
import { RequestContext } from "../kernel/http.js";
import { resolvePrincipal } from "../kernel/principal.js";
import { resolveResource } from "../kernel/resolve.js";
import { ProblemIssue } from "../problem.js";
// A Test's result is kept as the connection's health, by whichever replica sees it end.
import "../kernel/execution/connection-health.js";
import { CredentialSet, credentialSetters } from "../kernel/credentials.js";
import { cancelRuns } from "../kernel/execution/bulk-cancel.js";
import { MAX_BUNDLE_BYTES, storeBundle } from "../kernel/execution/bundles.js";
import { cancelOneRun, runTarget } from "../kernel/execution/cancel-one.js";
import { BUILTIN_CONFIG_SCHEMAS, connectorSchema } from "../kernel/execution/connectors.js";
import { instanceTriggersPaused } from "../kernel/execution/control.js";
import { deployBundle } from "../kernel/execution/deploy.js";
import {
  previewDeployment,
  previewPromotion,
  promote,
  promotionOf,
  standingToDeploy,
} from "../kernel/execution/promote.js";
import {
  countRuns,
  findRun as findOneRun,
  listRuns,
  type RunRow,
  readableRun,
  runLogLines,
  shownPayloads,
  toRun,
} from "../kernel/execution/run-view.js";
import { callerKey, type ScriptBody, shownKey, startRun } from "../kernel/execution/runs.js";
import {
  flowStateSql,
  type RunState,
  RunStateSchema,
  runState,
  runStateSql,
} from "../kernel/execution/state.js";
import { noReaderFor, type TaskRow, toTask } from "../kernel/execution/tasks.js";
import { pauseTrigger, resumeTrigger } from "../kernel/execution/trigger-pauses.js";
import {
  checkedSchedule,
  fireScheduleNow,
  fireWebhook,
  kickStarted,
  nextFireTimes,
  webhookToken,
} from "../kernel/execution/triggers.js";
import {
  assertPoolNameFree,
  createWorkerCredential,
  readsOf,
  WORKER_STALE_SECONDS,
} from "../kernel/execution/workers.js";
import { awaitResponse } from "../kernel/flows/engine.js";
import { publishPlatformEvent } from "../kernel/flows/events.js";
import { markingAhead, pushRelease } from "../kernel/git.js";
import { access, findWorkspace, guestLimit, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { METRICS, metricHeader } from "../kernel/metric-list.js";
import { labelText } from "../kernel/metrics.js";
import { ownPath } from "../kernel/return-path.js";
import { valueToStartFrom } from "../kernel/stored-values.js";
import { listOf, PageQuery, pageOf } from "../pagination.js";
import { PREVIEW_LIMIT } from "./preview-limit.js";
import { describeRequests, PromotionRequest, visibleRequests } from "./promotion-requests.js";
import {
  AnyObject,
  countPreview,
  DeployWarnings,
  Id,
  iso,
  isoOrNull,
  ModelReviews,
  Name,
  NoContent,
  NullableId,
  NullableString,
  NullableTime,
  pageArgs,
  TenantParams,
  Time,
  toPage,
  WorkspaceParams,
} from "./shared.js";

const pathPattern = new RegExp(PATH_PATTERN);

/** The worker version that first takes tasks. An older one is shown as needing an update. */
const TASKS_SINCE = "0.6.0";
/**
 * The oldest worker that is up to date: the one that takes tasks, but never newer than this
 * control plane, so that a worker of the release's own version is not called older.
 */
function oldestCurrentWorker(controlPlane: string): string {
  return olderThan(controlPlane, TASKS_SINCE) ? controlPlane : TASKS_SINCE;
}
/** Whether a version is older than another, or unknown. */
function olderThan(version: string | null, than: string): boolean {
  if (!version) return true;
  const parts = (text: string) =>
    text
      .split(/[.-]/)
      .slice(0, 3)
      .map((part) => Number(part) || 0);
  const [a, b] = [parts(version), parts(than)];
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}
const WildParams = Type.Object({ t: Id, w: Id, "*": Type.String() });
function wildPath(params: { "*": string }): string {
  const path = params["*"];
  if (!pathPattern.test(path) || path.length > 255) throw badRequest("The path is not valid.");
  return path;
}

/** Something a worker does for the platform, as the console follows it. */
const Task = Type.Object({
  id: Id,
  kind: Type.String(),
  subject: NullableString,
  status: Type.Union([
    Type.Literal("queued"),
    Type.Literal("running"),
    Type.Literal("succeeded"),
    Type.Literal("failed"),
  ]),
  result: Type.Unknown({ description: "What it found, in the shape its kind gives." }),
  error: Type.Union([Type.Object({ message: Type.String() }), Type.Null()]),
  createdAt: Time,
  finishedAt: NullableTime,
});

const Bundle = Type.Object({
  id: Id,
  version: Type.Integer(),
  digest: Type.String(),
  sdkVersion: Type.String(),
  sizeBytes: Type.Integer(),
  manifestCount: Type.Integer(),
  active: Type.Boolean({ description: "Whether the workspace is running this bundle." }),
  createdAt: Time,
});
interface BundleRow {
  id: string;
  version: number;
  digest: string;
  sdk_version: string;
  size_bytes: number;
  manifest_count: number;
  created_at: Date;
}
const toBundle = (row: BundleRow, activeId: string | null) => ({
  id: row.id,
  version: row.version,
  digest: row.digest,
  sdkVersion: row.sdk_version,
  sizeBytes: row.size_bytes,
  manifestCount: row.manifest_count,
  active: row.id === activeId,
  createdAt: iso(row.created_at),
});

const Summary = Type.Object({
  created: Type.Integer(),
  updated: Type.Integer(),
  renamed: Type.Optional(
    Type.Integer({
      description:
        "Resources whose path changed and whose key did not. Each keeps its ID, its history and what the workspace bound to it.",
    }),
  ),
  unchanged: Type.Integer(),
  deleted: Type.Integer(),
  warnings: Type.Optional(
    Type.Array(DeployWarnings.items, {
      description:
        "What the deploy went ahead with and whoever deployed should know: in a dev workspace, what the bundle needs that is not bound here yet; after a rename, something the new path already had of its own.",
    }),
  ),
  data: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "What the deploy did to the workspace's tables, one sentence each. A deploy never drops data.",
    }),
  ),
  aliasesRemoved: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Paths that still answered for a resource renamed away from them, and that this deploy gave to a resource of their own. Whoever still called the old path now reaches the new resource.",
    }),
  ),
  breaking: Type.Optional(
    Type.Array(Type.Object({ path: Type.String(), message: Type.String() }), {
      description:
        "Changes to a name something outside calls: the tool an agent is offered for a script or a flow, changed or removed. Promoting these to production must be confirmed.",
    }),
  ),
  cautions: Type.Optional(
    Type.Array(Type.Object({ path: Type.String(), message: Type.String() }), {
      description:
        "Data the deploy took out of use and kept: a retired table's rows, a retired column's values.",
    }),
  ),
  models: Type.Optional(ModelReviews),
  changes: Type.Optional(
    Type.Array(
      Type.Object({
        change: Type.Union([
          Type.Literal("created"),
          Type.Literal("updated"),
          Type.Literal("renamed"),
          Type.Literal("deleted"),
        ]),
        kind: Type.String(),
        path: Type.String(),
        from: Type.Optional(
          Type.String({ description: "The path it had, for one that was renamed." }),
        ),
      }),
      { description: "The resources the deploy changed. At most 500 are listed." },
    ),
  ),
});
const Deployment = Type.Object({
  id: Id,
  bundleId: Id,
  bundleVersion: Type.Integer(),
  previousBundleId: NullableId,
  promotedFromWorkspaceId: NullableId,
  summary: AnyObject,
  createdByType: Type.String(),
  createdById: NullableId,
  createdAt: Time,
  message: Type.Optional(NullableString),
  createdBy: Type.Optional(
    Type.String({
      description: "Who deployed it: an email, a service account's name, or Volvel.",
    }),
  ),
  digest: Type.Optional(Type.String()),
  runningIn: Type.Optional(
    Type.Array(Type.Object({ id: Id, name: Type.String(), type: Type.String() }), {
      description: "The workspaces of the tenant running this bundle now, compared by digest.",
    }),
  ),
});

const RunStatus = Type.Union([
  Type.Literal("queued"),
  Type.Literal("running"),
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);
/** What started a run: its kind, the details of that kind, and for a trigger source's run, which one. */
const RunTrigger = Type.Unsafe<{
  type: string;
  relay?: { resourceId: string; node: string; mode: "webhook" | "poll" };
  [detail: string]: unknown;
}>({
  type: "object",
  additionalProperties: true,
  properties: {
    type: { type: "string" },
    relay: {
      type: "object",
      description: "Set when the run is of a trigger source: the source and the node it starts.",
      properties: {
        resourceId: { type: "string", format: "uuid" },
        node: { type: "string" },
        mode: { enum: ["webhook", "poll"] },
      },
      required: ["resourceId", "node", "mode"],
    },
    limits: {
      type: "object",
      description:
        "Set on a flow step's run: the retries and time limit it was queued with, and whether the step set each (`step`) or it is the script's own (`script`).",
      properties: {
        retries: { type: "integer" },
        delaySeconds: { type: "integer" },
        backoff: { type: "boolean" },
        timeoutSeconds: { type: "integer" },
        retriesFrom: { enum: ["step", "script"] },
        timeoutFrom: { enum: ["step", "script"] },
      },
    },
    roundedNumbers: {
      type: "object",
      description:
        "Set when the request that started the run had numbers in its input with more digits than JSON is read with here, so the run has other numbers. `paths` are JSON Pointers into the input, at most 20, and are given with the run's input only; `count` is how many there are, and `more` says that there are others that were not counted. Send such a number as text.",
      properties: {
        paths: { type: "array", items: { type: "string" } },
        count: { type: "integer" },
        more: { type: "boolean" },
      },
      required: ["paths", "count"],
    },
  },
  required: ["type"],
});

/** Which runs of a script: its drafts' test runs, or the runs of what is deployed. */
const RunsOfQuery = Type.Union([Type.Literal("drafts"), Type.Literal("deployed")], {
  description: "`drafts`: only test runs of a draft. `deployed`: only runs of what is deployed.",
});

const Run = Type.Object({
  id: Id,
  script: Type.String(),
  status: RunStatus,
  state: RunStateSchema,
  attempt: Type.Integer(),
  maxAttempts: Type.Integer(),
  trigger: RunTrigger,
  startedBy: Type.Object({
    type: Type.String(),
    id: NullableId,
    name: Type.Optional(
      Type.Union([Type.String(), Type.Null()], {
        description:
          "In the runs list: the name of the person or service account that started it. Null when it is gone, or for other kinds.",
      }),
    ),
  }),
  bundleId: Id,
  bundleVersion: Type.Integer(),
  scriptVersion: Type.Optional(
    Type.Union([Type.Integer(), Type.Null()], {
      description:
        "In the runs list: the version of the script that was deployed when the run started. Null for a script that was never deployed then, or a run from before versions were kept. A draft's test run (`trigger.draft`) ran the draft, not this version.",
    }),
  ),
  error: Type.Union([Type.Object({ message: Type.String() }), Type.Null()]),
  errorSummary: NullableString,
  tags: Type.Array(Type.String()),
  rerunOf: Type.Union([Id, Type.Null()], { description: "The run this one runs again." }),
  traceId: Type.Union([Type.String(), Type.Null()], {
    description:
      "The trace the run is part of, as OpenTelemetry writes it: the same on the request " +
      "that started it and on its flow run. Null on a run from before traces were kept.",
  }),
  createdAt: Time,
  scheduledFor: Type.Union([Time, Type.Null()], {
    description: "When a delayed or scheduled run was due. Time waited counts from here.",
  }),
  startedAt: NullableTime,
  finishedAt: NullableTime,
});
const RunDetail = Type.Object({
  ...Run.properties,
  scriptNow: Type.String({
    description:
      "The script's path now, which a re-run on the active version uses. It differs from `script` when the script was moved or renamed after the run.",
  }),
  reruns: Type.Array(Type.Object({ id: Id, state: RunStateSchema, createdAt: Time }), {
    description: "Runs started again from this one, newest first.",
  }),
  pool: Type.Union([Type.String(), Type.Null()], {
    description: "The worker pool the run is for. Null for the default pool.",
  }),
  waitingFor: Type.Union([Type.String(), Type.Null()], {
    description:
      "For a queued run: what it is waiting for, when it is not simply its turn. No worker connected that could take it, or a run with the same concurrency key still going.",
  }),
  concurrency: Type.Union(
    [
      Type.Object({
        key: Type.String({ description: "Where the value is read from: `input.customerId`." }),
        value: Type.String({
          description:
            "This run's value. Empty when its input had none. A long value is shown as its hash.",
        }),
        limit: Type.Integer({ description: "How many runs with the same value may go at once." }),
      }),
      Type.Null(),
    ],
    { description: "Set when the script limits its runs per value of a key in their input." },
  ),
  input: Type.Unknown(),
  output: Type.Unknown(),
  alert: Type.Union([AnyObject, Type.Null()]),
  idempotencyKey: Type.String(),
  peakMemoryMb: Type.Union([Type.Integer(), Type.Null()], {
    description:
      "The most memory the run's worker process was seen to use, in MB. Null when no worker reported it.",
  }),
});
const WorkerCredential = Type.Object({
  id: Id,
  name: Type.String(),
  prefix: Type.String(),
  workspaceId: NullableId,
  managed: Type.Boolean(),
  pool: Type.Union([Type.String(), Type.Null()], {
    description: "The pool its workers serve. Null for the default pool.",
  }),
  expiresAt: NullableTime,
  revokedAt: NullableTime,
  createdAt: Time,
});
interface CredentialRow {
  id: string;
  name: string;
  prefix: string;
  workspace_id: string | null;
  managed: boolean;
  pool: string | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}
const toCredential = (row: CredentialRow) => ({
  id: row.id,
  name: row.name,
  prefix: row.prefix,
  workspaceId: row.workspace_id,
  managed: row.managed,
  pool: row.pool,
  expiresAt: isoOrNull(row.expires_at),
  revokedAt: isoOrNull(row.revoked_at),
  createdAt: iso(row.created_at),
});

export function executionRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    keepBodies(app, ["/runs", "/runs/:id/rerun"]);
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";
    /**
     * The schema a connection's configuration must fit: its connector's.
     *
     * A connection is bound before the bundle that declares it is deployed, so
     * what it is declared as is looked for where it may be: among what is
     * deployed, then among the drafts, then in the bundles that arrive with the
     * next promotion, then in the bundles uploaded to the
     * workspace, newest first. One that nothing declares is taken to be HTTP,
     * which is what a connection is unless it says otherwise. A deploy checks
     * every binding again against the bundle it activates.
     */
    /** The workspace's own connectors, as deployed. */
    const deployedConnectors = (workspaceId: string) =>
      db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", workspaceId)
        .where("kind", "=", "connector")
        .execute();

    const uploadedManifests = (workspaceId: string) => uploadedOf(kernel, workspaceId);
    const declarationOf = (
      workspaceId: string,
      kind: "connection" | "connection_group",
      path: string,
    ) => connectionDeclaration(kernel, workspaceId, kind, path);
    const configSchemaOf = (
      workspaceId: string,
      kind: "connection" | "connection_group",
      path: string,
    ): Promise<object> => connectionConfigSchema(kernel, workspaceId, kind, path);
    const activeBundle = async (workspaceId: string) =>
      (
        await db
          .selectFrom("workspace")
          .select("active_bundle_id")
          .where("id", "=", workspaceId)
          .executeTakeFirstOrThrow()
      ).active_bundle_id;

    // ----- Bundles and deployments -----

    app.get(
      `${base}/bundles`,
      {
        config: { access: access.workspace("bundle:read") },
        schema: {
          summary: "Bundles uploaded to a workspace, newest first",
          description:
            "A bundle is a set of manifests and code. Each is listed with who uploaded it and when.",
          tags: ["deploys"],
          params: WorkspaceParams,
          response: { 200: listOf(Bundle, 100) },
        },
      },
      async ({ params }) => {
        const rows = await db
          .selectFrom("bundle")
          .selectAll()
          .where("workspace_id", "=", params.w)
          // A bundle made to try a draft out was never offered for deploying.
          .where("origin", "<>", "preview")
          .orderBy("version", "desc")
          .limit(100)
          .execute();
        const active = await activeBundle(params.w);
        return { items: rows.map((row) => toBundle(row, active)) };
      },
    );

    app.post(
      `${base}/bundles`,
      {
        bodyLimit: MAX_BUNDLE_BYTES,
        config: { access: access.workspace("bundle:write") },
        schema: {
          summary: "Upload a bundle",
          description:
            "Stores the bundle as the workspace's next version. It does not run until it is " +
            "deployed. With `preview`, it is stored to be tried with a test run and never " +
            "offered for deploying: the workspace's console resources are kept on it, and it " +
            "is removed after a week, as the console's own tries are.",
          tags: ["deploys"],
          params: WorkspaceParams,
          querystring: Type.Object({ preview: Type.Optional(Type.Boolean()) }),
          body: AnyObject,
          response: { 200: Bundle, 201: Bundle },
        },
      },
      async ({ ctx, params, query, body }, reply) => {
        const workspace = ctx.workspace as WorkspaceRef;
        const result = await ctx.mutate(async (trx, audit) => {
          if (!query.preview)
            return storeBundle(kernel, trx, audit, workspace, ctx.principal, body);
          const stored = await storeBundle(
            kernel,
            trx,
            audit,
            workspace,
            ctx.principal,
            body,
            "preview",
          );
          const kept = await keepConsoleManaged(
            kernel,
            trx,
            audit,
            workspace,
            ctx.principal,
            stored.bundle.id,
            "preview",
          );
          if (kept === stored.bundle.id) return stored;
          const composed = await trx
            .selectFrom("bundle")
            .selectAll()
            .where("id", "=", kept)
            .executeTakeFirstOrThrow();
          return { created: true, bundle: composed };
        });
        return reply
          .code(result.created ? 201 : 200)
          .send(toBundle(result.bundle, await activeBundle(params.w)));
      },
    );

    app.get(
      `${base}/deployments`,
      {
        config: { access: access.workspace("deployment:read") },
        schema: {
          summary: "Versions deployed to a workspace, newest first",
          description:
            "Each time a version was deployed or rolled back to: by whom, and which bundle.",
          tags: ["deploys"],
          params: WorkspaceParams,
          response: { 200: listOf(Deployment, 100) },
        },
      },
      async ({ params }) => {
        const rows = await db
          .selectFrom("deployment")
          .innerJoin("bundle", "bundle.id", "deployment.bundle_id")
          .select([
            "deployment.id",
            "deployment.bundle_id",
            "deployment.previous_bundle_id",
            "deployment.promoted_from_workspace_id",
            "deployment.summary",
            "deployment.created_by_type",
            "deployment.created_by_id",
            "deployment.created_at",
            "deployment.message",
            "bundle.version",
            "bundle.digest",
          ])
          .where("deployment.workspace_id", "=", params.w)
          .orderBy("deployment.id", "desc")
          .limit(100)
          .execute();
        const members = new Map(
          (
            await db
              .selectFrom("member")
              .select(["id", "email", "name"])
              .where("id", "in", [
                ...new Set(
                  rows
                    .filter((row) => row.created_by_type === "member" && row.created_by_id)
                    .map((row) => row.created_by_id as string),
                ),
                "00000000-0000-0000-0000-000000000000",
              ])
              .execute()
          ).map((member) => [member.id, member.email ?? member.name ?? "A member"]),
        );
        const accounts = new Map(
          (
            await db
              .selectFrom("service_account")
              .select(["id", "name"])
              .where("tenant_id", "=", params.t)
              .execute()
          ).map((account) => [account.id, account.name]),
        );
        // Which of the tenant's workspaces run each bundle now, by digest: a promoted bundle
        // runs in production under a bundle row of its own.
        const running = await db
          .selectFrom("workspace")
          .innerJoin("bundle", "bundle.id", "workspace.active_bundle_id")
          .select(["workspace.id", "workspace.name", "workspace.type", "bundle.digest"])
          .where("workspace.tenant_id", "=", params.t)
          .execute();
        return {
          items: rows.map((row) => ({
            message: row.message ?? null,
            createdBy:
              row.created_by_type === "member" && row.created_by_id
                ? (members.get(row.created_by_id) ?? "A member")
                : row.created_by_type === "service_account" && row.created_by_id
                  ? (accounts.get(row.created_by_id) ?? "A service account")
                  : "Volvel",
            digest: row.digest,
            runningIn: running
              .filter((one) => one.digest === row.digest)
              .map((one) => ({ id: one.id, name: one.name, type: one.type })),
            id: row.id,
            bundleId: row.bundle_id,
            bundleVersion: row.version,
            previousBundleId: row.previous_bundle_id,
            promotedFromWorkspaceId: row.promoted_from_workspace_id,
            summary: summaryAsSaid(row.summary),
            createdByType: row.created_by_type,
            createdById: row.created_by_id,
            createdAt: iso(row.created_at),
          })),
        };
      },
    );

    app.get(
      `${base}/deployment-preview`,
      {
        config: { access: access.workspace("deployment:write") },
        schema: {
          summary: "What deploying a bundle here would do",
          description:
            "Found by carrying the deploy out and taking it all back, so it is exactly what " +
            "the deploy would do: the resources and tables it would change, or why it would be refused. " +
            "Nothing is changed. It waits up to 5 seconds for a lock, then is refused with `busy`. " +
            "Each person can preview at most 30 deploys and promotions a minute, in total.",
          tags: ["deploys"],
          params: WorkspaceParams,
          querystring: Type.Object({
            bundleId: Id,
            allowDelete: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  "Paths the deploy may delete although it looks like a rename, separated by commas.",
              }),
            ),
            force: Type.Optional(
              Type.Boolean({
                description:
                  "As a deploy's `force`: what the console changed or made is not a refusal.",
              }),
            ),
            allowMove: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  "As a deploy's `allowMove`, separated by commas: paths of resources moved in the console that this may move back.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              possible: Type.Boolean(),
              refusal: Type.Union([
                Type.Object({
                  code: Type.String(),
                  detail: Type.String(),
                  errors: Type.Array(ProblemIssue),
                }),
                Type.Null(),
              ]),
              summary: Type.Union([Summary, Type.Null()]),
            }),
          },
        },
      },
      async ({ ctx, query }) => {
        const workspace = ctx.workspace as WorkspaceRef;
        await countPreview(kernel, ctx);
        // An extract's columns are read by a worker, before the deploy's transaction (decision 0018).
        await describeBundleExtracts(
          kernel,
          { tenantId: workspace.tenantId, workspaceId: workspace.id },
          query.bundleId,
        );
        return previewDeployment(
          kernel,
          ctx.actor,
          workspace,
          query.bundleId,
          query.allowDelete?.split(",").filter(Boolean),
          query.force === true,
          query.allowMove?.split(",").filter(Boolean),
        );
      },
    );

    app.post(
      `${base}/deployments`,
      {
        config: { access: access.workspace("deployment:write") },
        schema: {
          summary: "Deploy a version, or roll back to an earlier one",
          description:
            "Atomic. Runs in progress finish on the version they started with. To roll back, " +
            "deploy an earlier version: the one a bundle's number names.",
          tags: ["deploys"],
          params: WorkspaceParams,
          body: Type.Object({
            bundleId: Id,
            message: Type.Optional(
              Type.String({ maxLength: 500, description: "What changed, in a few words." }),
            ),
            allowDelete: Type.Optional(
              Type.Array(Type.String({ maxLength: 255 }), {
                maxItems: 200,
                description:
                  "Paths this may delete although it also creates something of the same kind. " +
                  "Without it, deleting what holds runs, rows or access given by hand is refused " +
                  "with `rename_suspected`: it is usually a rename.",
              }),
            ),
            force: Type.Optional(
              Type.Boolean({
                description:
                  "Deploy although the console changed, or made, resources that this would " +
                  "overwrite or remove. Without it that is refused with `console_changed`. " +
                  "A forced deploy is written to the audit log.",
              }),
            ),
            allowMove: Type.Optional(
              Type.Array(Type.String({ maxLength: 255 }), {
                maxItems: 500,
                description:
                  "Paths of resources the console moved with their folder that this may move back. " +
                  "Without it, a bundle that still says such a resource's old path is refused with " +
                  "`moved_back`, naming the `path:` and `key:` to write (decision 0031).",
              }),
            ),
            settleDrafts: Type.Optional(
              Type.Array(
                Type.Object({ path: Type.String({ maxLength: 255 }), revision: Type.Integer() }),
                {
                  maxItems: 1000,
                  description:
                    "Drafts this bundle carries, as `volvel pull` took them: each is removed " +
                    "if it is still at that revision. A draft changed in the console since is kept.",
                },
              ),
            ),
          }),
          response: {
            201: Type.Object({
              id: Id,
              bundleId: Id,
              bundleVersion: Type.Integer(),
              summary: Summary,
              draftsSettled: Type.Array(Type.String(), {
                description: "The drafts the deploy made true, and so removed.",
              }),
            }),
          },
        },
      },
      async ({ ctx, body }, reply) => {
        const workspace = ctx.workspace as WorkspaceRef;
        // An extract's columns are read by a worker, before the deploy's transaction (decision 0018).
        await describeBundleExtracts(
          kernel,
          { tenantId: workspace.tenantId, workspaceId: workspace.id },
          body.bundleId,
        );
        const result = await ctx.mutate(async (trx, audit) => {
          // A bundle that says nothing about console-managed resources keeps the workspace's.
          const kept = await keepConsoleManaged(
            kernel,
            trx,
            audit,
            workspace,
            ctx.principal,
            body.bundleId,
          );
          const standing = await standingToDeploy(kernel, trx, workspace.id, body.bundleId, kept);
          return markingAhead(trx, workspace.id, () =>
            deployBundle(kernel, trx, audit, workspace, ctx.principal, kept, {
              standing,
              ...(body.message ? { message: body.message } : {}),
              ...(body.settleDrafts ? { settle: body.settleDrafts } : {}),
              ...(body.allowDelete ? { allowDelete: body.allowDelete } : {}),
              repository: {
                force: body.force === true,
                ...(body.allowMove ? { allowMove: body.allowMove } : {}),
              },
            }),
          );
        });
        await publishPlatformEvent(kernel, {
          tenantId: workspace.tenantId,
          workspaceId: workspace.id,
          name: "platform/deployment-created",
          payload: { deploymentId: result.deployment.id, bundleVersion: result.bundle.version },
          sourceId: result.deployment.id,
          depth: 0,
        }).catch((error) =>
          kernel.log.error({ err: error }, "a platform event could not be published"),
        );
        return reply.code(201).send({
          id: result.deployment.id,
          bundleId: result.bundle.id,
          bundleVersion: result.bundle.version,
          summary: result.summary,
          draftsSettled: result.draftsSettled,
        });
      },
    );

    // ----- Promotion -----

    const PromotionTarget = Type.Object({
      id: Id,
      slug: Type.String(),
      name: Type.String(),
      type: Type.String(),
    });

    app.get(
      `${base}/promotion-preview`,
      {
        config: { access: access.workspace("deployment:read") },
        schema: {
          summary: "What promoting this workspace's bundle to its linked workspace would do",
          description:
            "Found by carrying the promotion out and taking it all back, so it is exactly what " +
            "the promotion would do: the resources and tables it would change, or why it would be refused. " +
            "Only one with `promotion:write` in the workspace promoted to is told that: for anyone " +
            "else `possible` is false and `summary` and `refusal` are null, and the rest says what " +
            "they may ask for.",
          tags: ["deploys"],
          params: WorkspaceParams,
          querystring: Type.Object({
            allowDelete: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  "Paths the promotion may delete although it looks like a rename, separated by commas.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              target: PromotionTarget,
              bundle: Type.Object({ digest: Type.String(), version: Type.Integer() }),
              possible: Type.Boolean(),
              refusal: Type.Union([
                Type.Object({
                  code: Type.String(),
                  detail: Type.String(),
                  errors: Type.Array(ProblemIssue),
                }),
                Type.Null(),
              ]),
              summary: Type.Union([Summary, Type.Null()]),
              tried: Type.Object(
                {
                  runs: Type.Integer(),
                  failed: Type.Integer(),
                  flowRuns: Type.Integer(),
                  flowRunsFailed: Type.Integer(),
                },
                { description: "How the bundle has done here, in this workspace, before it goes." },
              ),
              triggers: Type.Integer({
                description: "Triggers that stay running in the workspace promoted to.",
              }),
              canPromote: Type.Boolean({
                description:
                  "Whether the caller may promote it. One who may not can ask: promotion-requests.",
              }),
              request: Type.Union([PromotionRequest, Type.Null()], {
                description: "This workspace's latest request for a promotion, of anyone's.",
              }),
            }),
          },
        },
      },
      async ({ ctx, query }) => {
        const workspace = ctx.workspace as WorkspaceRef;
        const promotion = await promotionOf(db, workspace);
        const { target } = promotion;
        await ctx.authorize("deployment:read", {
          tenantId: target.tenantId,
          workspaceId: target.id,
        });
        const canPromote = await ctx.allowed("promotion:write", {
          tenantId: target.tenantId,
          workspaceId: target.id,
        });
        // The preview carries the promotion out, so only one who may promote has it made.
        if (canPromote) await countPreview(kernel, ctx);
        const preview = canPromote
          ? await previewPromotion(
              kernel,
              ctx.actor,
              workspace,
              undefined,
              query.allowDelete?.split(",").filter(Boolean),
            )
          : {
              target: {
                id: target.id,
                slug: target.slug,
                name: promotion.targetName,
                type: promotion.targetType,
              },
              bundle: { digest: promotion.digest, version: promotion.version },
              possible: false,
              refusal: null,
              summary: null,
            };
        const active = await db
          .selectFrom("workspace")
          .select("active_bundle_id")
          .where("id", "=", workspace.id)
          .executeTakeFirst();
        const tally = async (table: "run" | "flow_run") => {
          if (!active?.active_bundle_id) return { all: 0, failed: 0 };
          const row = await db
            .selectFrom(table)
            .select((eb) => [
              eb.fn.countAll<string>().as("all"),
              sql<string>`count(*) filter (where status = 'failed')`.as("failed"),
            ])
            .where("bundle_id", "=", active.active_bundle_id)
            .executeTakeFirst();
          return { all: Number(row?.all ?? 0), failed: Number(row?.failed ?? 0) };
        };
        const [runs, flowRuns] = [await tally("run"), await tally("flow_run")];
        const triggers = await db
          .selectFrom("trigger_state")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("workspace_id", "=", target.id)
          .where("enabled", "=", true)
          .executeTakeFirst();
        return {
          ...preview,
          tried: {
            runs: runs.all,
            failed: runs.failed,
            flowRuns: flowRuns.all,
            flowRunsFailed: flowRuns.failed,
          },
          triggers: Number(triggers?.n ?? 0),
          canPromote,
          request: await (async () => {
            const latest = await db
              .selectFrom("promotion_request")
              .selectAll()
              .where("source_workspace_id", "=", workspace.id)
              .where("target_workspace_id", "=", target.id)
              .where("status", "<>", "superseded")
              .orderBy("created_at", "desc")
              .limit(1)
              .execute();
            const [mine] = await describeRequests(kernel, ctx, await visibleRequests(ctx, latest));
            return mine ?? null;
          })(),
        };
      },
    );

    app.post(
      `${base}/promotions`,
      {
        config: { access: access.workspace("deployment:read") },
        // It took no body before it had anything to be told, and is still called with none.
        preValidation: (request, _reply, done) => {
          request.body ??= {};
          done();
        },
        schema: {
          summary: "Promote this workspace's active bundle to its linked workspace",
          description:
            "Deploys the same bundle, by digest, in the workspace this one is linked to. Nothing " +
            "is rebuilt. Needs `promotion:write` in the workspace promoted to.",
          tags: ["deploys"],
          params: WorkspaceParams,
          body: Type.Object({
            confirmBreaking: Type.Optional(
              Type.Boolean({
                description:
                  "Said after reading the promotion preview's `summary.breaking`: this may change " +
                  "or remove the name of a tool an agent calls. Promoting to production without " +
                  "it, when there is one, is refused with `breaking_changes`.",
              }),
            ),
            targetId: Type.Optional(
              Type.String({
                format: "uuid",
                description:
                  "The `target.id` of the promotion preview that was read. When this workspace " +
                  "promotes to another workspace now, the promotion is refused with 409 and nothing changes.",
              }),
            ),
            digest: Type.Optional(
              Type.String({
                maxLength: 128,
                description:
                  "The `bundle.digest` of the promotion preview that was read. When this workspace " +
                  "runs another bundle now, the promotion is refused with 409 and nothing changes.",
              }),
            ),
            message: Type.Optional(
              Type.String({ maxLength: 500, description: "What changed, in a few words." }),
            ),
            allowDelete: Type.Optional(
              Type.Array(Type.String({ maxLength: 255 }), {
                maxItems: 200,
                description:
                  "Paths this may delete although it also creates something of the same kind. " +
                  "Without it, deleting what holds runs, rows or access given by hand is refused " +
                  "with `rename_suspected`: it is usually a rename.",
              }),
            ),
          }),
          response: {
            201: Type.Object({
              id: Id,
              workspaceId: Id,
              bundleId: Id,
              bundleVersion: Type.Integer(),
              digest: Type.String(),
              summary: Summary,
              release: Type.Optional(
                Type.Object(
                  {
                    status: Type.String({ description: "done, nothing, failed, or off." }),
                    branch: NullableString,
                    problem: Type.Optional(Type.String()),
                  },
                  { description: "The commit of what production now runs to its release branch." },
                ),
              ),
            }),
          },
        },
      },
      async ({ ctx, body }, reply) => {
        const workspace = ctx.workspace as WorkspaceRef;
        const { target } = await promotionOf(db, workspace);
        await ctx.authorize("promotion:write", {
          tenantId: target.tenantId,
          workspaceId: target.id,
        });
        const result = await ctx.mutate((trx, audit) =>
          promote(kernel, trx, audit, workspace, ctx.principal, {
            // The workspace authorized above, or the one previewed: if the link moved since, it is refused.
            targetId: body?.targetId ?? target.id,
            ...(body?.digest ? { digest: body.digest } : {}),
            ...(body?.allowDelete ? { allowDelete: body.allowDelete } : {}),
            ...(body?.confirmBreaking ? { confirmBreaking: true } : {}),
            ...(body?.message ? { message: body.message } : {}),
          }),
        );
        // From here on, the workspace promoted into, as the promotion found it.
        const promotedTo = result.target;
        await publishPlatformEvent(kernel, {
          tenantId: promotedTo.tenantId,
          workspaceId: promotedTo.id,
          name: "platform/deployment-created",
          payload: { deploymentId: result.deployment.id, bundleVersion: result.bundle.version },
          sourceId: result.deployment.id,
          depth: 0,
        }).catch((error) =>
          kernel.log.error({ err: error }, "a platform event could not be published"),
        );
        // What production now runs is committed to its release branch. A failure is shown in
        // git sync with a retry, and never undoes the promotion.
        const release = await pushRelease(kernel, ctx.actor, promotedTo, {
          version: result.bundle.version,
        }).catch((error: Error) => ({
          status: "failed" as const,
          branch: null,
          problem: error.message,
        }));
        return reply.code(201).send({
          id: result.deployment.id,
          workspaceId: promotedTo.id,
          bundleId: result.bundle.id,
          bundleVersion: result.bundle.version,
          digest: result.bundle.digest,
          summary: result.summary,
          release,
        });
      },
    );

    // ----- Scripts and runs -----

    app.get(
      `${base}/types.d.ts`,
      {
        config: { access: access.workspace("script:read") },
        schema: {
          summary: "The workspace's names, as TypeScript declarations for its scripts",
          description:
            "A declaration file that gives `@volvel/sdk` the workspace's tables, events, variables, " +
            'connections, flows and scripts, so that `ctx.table("orders")` is typed by name. ' +
            "It is written from what is deployed with the saved drafts laid over it, the same " +
            "file `volvel types` writes from a repository. The console's script editor loads it.",
          tags: ["runs"],
          params: WorkspaceParams,
          response: { 200: Type.String({ description: "A TypeScript declaration file." }) },
        },
      },
      async ({ params }, reply) =>
        reply
          .header("content-type", "text/plain; charset=utf-8")
          .header("cache-control", "no-store")
          .send(envDeclarations(await namedResources(kernel, db, params.w))),
    );

    app.get(
      `${base}/scripts`,
      {
        config: { access: access.workspace("script:read") },
        schema: {
          summary: "A workspace's scripts, deployed or in draft, each with its latest run",
          description:
            "Every script deployed here, and every script that is only a draft yet. `draft` says " +
            "a draft waits to be deployed; `deployed` says a version runs here.",
          tags: ["runs"],
          params: WorkspaceParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  timeoutSeconds: Type.Integer(),
                  inputSchema: AnyObject,
                  output: Type.Unsafe<Record<string, unknown>>({
                    type: "object",
                    additionalProperties: true,
                    description:
                      'A JSON Schema for what the script gives; `{ "type": "object" }` when it declares none. A draft\'s, where there is one.',
                  }),
                  node: Type.Union([
                    Type.Object(
                      {
                        label: Type.String(),
                        icon: Type.Optional(Type.String()),
                        category: Type.Optional(Type.String()),
                        takes: Type.Optional(Type.Array(Type.String())),
                      },
                      {
                        description:
                          "Set when the script is a step people can pick in the flow editor.",
                      },
                    ),
                    Type.Null(),
                  ]),
                  lastRun: Type.Union([
                    Type.Object({
                      id: Id,
                      status: RunStatus,
                      state: RunStateSchema,
                      createdAt: Time,
                      error: NullableString,
                    }),
                    Type.Null(),
                  ]),
                  failedInARow: Type.Integer({
                    description: "How many of its latest runs failed, one after another.",
                  }),
                  ownership: Type.String({
                    description: "`code` for the repository, `ui` for the console.",
                  }),
                  draft: Type.Boolean({ description: "A change waits to be deployed." }),
                  deployed: Type.Boolean({ description: "A version of it runs here." }),
                  retries: Type.Integer(),
                  uses: Type.Object({
                    connections: Type.Array(Type.String()),
                    secrets: Type.Array(Type.String()),
                    variables: Type.Array(Type.String()),
                    tables: Type.Array(Type.String()),
                    events: Type.Array(Type.String(), { description: "Events it may publish." }),
                    connectionGroups: Type.Array(Type.String()),
                    sources: Type.Array(Type.String()),
                  }),
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const scripts = await db
          .selectFrom("resource")
          .select(["path", "body", "ownership"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "script")
          .orderBy("path")
          .execute();
        // Scripts written in the console and not deployed yet are listed too, from their draft.
        const drafts = await db
          .selectFrom("resource_draft")
          .select(["path", "body", "deleted"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "script")
          .execute();
        const drafted = new Map(drafts.map((one) => [one.path, one]));
        const deployedPaths = new Set(scripts.map((one) => one.path));
        const listed = [
          ...scripts.map((one) => ({ ...one, deployed: true })),
          ...drafts
            .filter((one) => !one.deleted && !deployedPaths.has(one.path))
            .map((one) => ({ path: one.path, body: one.body, ownership: "ui", deployed: false })),
        ].sort((a, b) => a.path.localeCompare(b.path));
        const latest = await sql<{
          script_path: string;
          id: string;
          status: RunRow["status"];
          created_at: Date;
          error: string | null;
        }>`
          select distinct on (script_path) script_path, id, status, created_at, error->>'message' as error
          from run where workspace_id = ${params.w}
          order by script_path, id desc
        `.execute(db);
        // The failures since each script last did not fail, among its latest twenty runs.
        const streaks = await sql<{ script_path: string; failed: string }>`
          select script_path, count(*) as failed from (
            select script_path, status,
              bool_and(status = 'failed') over (partition by script_path order by id desc) as still
            from (
              select script_path, status, id,
                row_number() over (partition by script_path order by id desc) as n
              from run where workspace_id = ${params.w} and status in ('succeeded', 'failed')
            ) as recent where n <= 20
          ) as ordered where still group by script_path
        `.execute(db);
        const streakOf = new Map(streaks.rows.map((row) => [row.script_path, Number(row.failed)]));
        const byScript = new Map(latest.rows.map((row) => [row.script_path, row]));
        return {
          items: listed.map((script) => {
            const body = (script.body ?? {}) as unknown as Partial<ScriptBody> & {
              description?: string;
            };
            const last = byScript.get(script.path);
            return {
              path: script.path,
              description: body.description ?? "",
              timeoutSeconds: body.timeoutSeconds ?? 60,
              inputSchema: (body.input ?? { type: "object" }) as Record<string, unknown>,
              output: (body.output ?? { type: "object" }) as Record<string, unknown>,
              node: (body as { node?: { label: string } }).node ?? null,
              lastRun: last
                ? {
                    id: last.id,
                    status: last.status,
                    state: runState(last.status),
                    createdAt: iso(last.created_at),
                    error: last.error,
                  }
                : null,
              failedInARow: streakOf.get(script.path) ?? 0,
              ownership: script.ownership,
              draft: drafted.has(script.path) && !drafted.get(script.path)?.deleted,
              deployed: script.deployed,
              retries: body.retries?.limit ?? 0,
              uses: {
                connections: body.uses?.connections ?? [],
                secrets: body.uses?.secrets ?? [],
                variables: body.uses?.variables ?? [],
                tables: body.uses?.tables ?? [],
                events: body.uses?.events ?? [],
                connectionGroups: body.uses?.connectionGroups ?? [],
                sources: body.uses?.sources ?? [],
              },
            };
          }),
        };
      },
    );

    const Schema = Type.Unsafe<Record<string, unknown>>({
      type: "object",
      additionalProperties: true,
      description: "A JSON Schema.",
    });
    const InState = {
      draft: Type.Boolean({ description: "A change waits to be deployed." }),
      deployed: Type.Boolean({ description: "A version of it runs here." }),
    };
    const NodeLook = Type.Object({
      label: Type.String(),
      icon: Type.Optional(Type.String()),
      category: Type.Optional(Type.String()),
      takes: Type.Optional(Type.Array(Type.String())),
    });

    app.get(
      `${base}/flow-contracts`,
      {
        config: {
          access: access.workspace("script:read"),
        },
        schema: {
          summary: "What the flow editor may choose from: typed, drafts included",
          description:
            "One read of the workspace's scripts (with input and output schemas), events (its own " +
            "and Volvel's, with payload schemas), flows (with their manual start's input and " +
            "declared output), tables (with columns and a row schema), the core nodes it could add, " +
            "its connections by name, and the groups and roles an approval may name. Deployed and " +
            "saved drafts are laid together, as in `scripts`: a script that is only a draft is " +
            "there with `draft: true`, a draft that deletes one takes it out. Schemas and names only: " +
            "no run data, and no connection's configuration. Needs `script:read`. Each of the " +
            "other parts needs its own permission: `event:read`, `flow:read`, `table:read`, " +
            "`connection:read`, `group:read` (tenant), and `role:read` (tenant) or `binding:read`. A part " +
            "the caller may not see is empty and named in `withheld`.",
          tags: ["flows"],
          params: WorkspaceParams,
          response: {
            200: Type.Object({
              scripts: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  input: Schema,
                  output: Schema,
                  node: Type.Union([NodeLook, Type.Null()]),
                  uses: Type.Object({
                    connections: Type.Array(Type.String()),
                    connectionGroups: Type.Array(Type.String()),
                    secrets: Type.Array(Type.String()),
                    variables: Type.Array(Type.String()),
                    events: Type.Array(Type.String()),
                    tables: Type.Array(Type.String()),
                    sources: Type.Array(Type.String()),
                  }),
                  ...InState,
                }),
              ),
              coreNodes: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  input: Schema,
                  output: Schema,
                  node: NodeLook,
                }),
                { description: "Core nodes the workspace has no script for yet." },
              ),
              events: Type.Array(
                Type.Object({
                  name: Type.String(),
                  description: Type.String(),
                  payload: Schema,
                  source: Type.Union([Type.Literal("workspace"), Type.Literal("platform")]),
                  ...InState,
                }),
              ),
              flows: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  starts: Type.Array(Type.String(), { description: "The types of its starts." }),
                  input: Type.Union([Schema, Type.Null()], {
                    description: "The manual start's input schema; null with none.",
                  }),
                  output: Type.Union([Schema, Type.Null()], {
                    description: "The output the flow declares; null when it does not.",
                  }),
                  ...InState,
                }),
              ),
              tables: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  columns: Type.Array(
                    Type.Object({
                      name: Type.String(),
                      type: Type.String(),
                      required: Type.Boolean(),
                      description: Type.String(),
                      values: Type.Optional(Type.Array(Type.String())),
                      references: Type.Optional(Type.String()),
                    }),
                  ),
                  row: Schema,
                  ...InState,
                }),
              ),
              groups: Type.Array(Type.Object({ key: Type.String(), name: Type.String() })),
              roles: Type.Array(Type.Object({ name: Type.String() })),
              connections: Type.Array(
                Type.Object({
                  path: Type.String(),
                  connector: Type.String(),
                  description: Type.String(),
                  ...InState,
                }),
              ),
              withheld: Type.Array(Type.String(), {
                description:
                  "Parts left empty because the caller may not see them: events, flows, tables, connections, groups or roles.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const at = { tenantId: params.t, workspaceId: params.w };
        const tenant = { tenantId: params.t };
        const [events, flows, tables, connections, groups, roles] = await Promise.all([
          ctx.allowed("event:read", at),
          ctx.allowed("flow:read", at),
          ctx.allowed("table:read", at),
          ctx.allowed("connection:read", at),
          ctx.allowed("group:read", tenant),
          ctx
            .allowed("role:read", tenant)
            .then(async (held) => held || (await ctx.allowed("binding:read", at))),
        ]);
        return flowContracts(kernel, db, params.w, {
          events,
          flows,
          tables,
          connections,
          groups,
          roles,
        });
      },
    );

    app.get(
      `${base}/runs`,
      {
        config: {
          access: access.custom(
            "Needs `run:read` at the workspace, or at the script itself when `script` names it.",
          ),
        },
        schema: {
          summary: "Runs in a workspace, newest first",
          description:
            "Each run with its script, its status and how it started. Page through it with `cursor`.",
          tags: ["runs"],
          params: WorkspaceParams,
          querystring: Type.Object({
            ...PageQuery.properties,
            script: Type.Optional(Type.String()),
            status: Type.Optional(RunStatus),
            of: Type.Optional(RunsOfQuery),
          }),
          response: { 200: pageOf(Run) },
        },
      },
      async ({ ctx, params, query }) => {
        const args = pageArgs(query);
        const { rows } = await listRuns(kernel, ctx, params, {
          script: query.script,
          status: query.status,
          of: query.of,
          after: args.after,
          limit: args.limit,
        });
        return toPage(
          rows,
          args,
          (row) => row.id,
          (row) => {
            const run = toRun(row, row.bundle_version);
            return {
              ...run,
              startedBy: {
                ...run.startedBy,
                name: row.started_by_member ?? row.started_by_account ?? null,
              },
              scriptVersion: row.script_version,
            };
          },
        );
      },
    );

    app.get(
      `${base}/runs/count`,
      {
        config: {
          access: access.custom(
            "Needs `run:read` at the workspace, or at the script itself when `script` names it.",
          ),
        },
        schema: {
          summary: "How many runs a workspace or a script has",
          description:
            "The runs the list would show with the same `script` and `of`, counted, and how many of them failed.",
          tags: ["runs"],
          params: WorkspaceParams,
          querystring: Type.Object({
            script: Type.Optional(Type.String()),
            of: Type.Optional(RunsOfQuery),
          }),
          response: {
            200: Type.Object({
              runs: Type.Integer({ minimum: 0 }),
              failed: Type.Integer({ minimum: 0 }),
            }),
          },
        },
      },
      async ({ ctx, params, query }) =>
        countRuns(kernel, ctx, params, { script: query.script, of: query.of }),
    );

    app.post(
      `${base}/runs`,
      {
        config: {
          access: access.custom(
            "Needs `run:write` at the workspace or at the script itself, which is how an app's users are let start one script and no other.",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "Start a run of a script",
          description:
            "Starting again with the same `idempotencyKey` for the same script returns the first run. " +
            "Needs `run:write` at the workspace or at the script itself, which is how an app's " +
            "users are let start one script and no other.",
          tags: ["runs"],
          params: WorkspaceParams,
          body: Type.Object({
            script: Type.String(),
            input: Type.Optional(Type.Unknown()),
            idempotencyKey: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            priority: Type.Optional(Type.Integer({ minimum: -100, maximum: 100 })),
            startAfter: Type.Optional(Time),
          }),
          response: { 200: Run, 201: Run },
        },
      },
      async ({ ctx, params, body, raw }, reply) => {
        await findWorkspace(kernel, params.t, params.w);
        // By its path, or by one it had before it was renamed.
        const target = (await resolveResource(db, params.w, body.script, { kind: "script" }))
          ?.resource;
        await ctx.authorize("run:write", {
          tenantId: params.t,
          workspaceId: params.w,
          resourceId: target?.id,
        });
        if (ctx.principal.type === "anonymous") throw guestStart("script");
        // The caller's key, kept apart from everyone else's and from Volvel's own.
        const idempotencyKey = callerKey(
          "api",
          ctx.principal.id ?? ctx.principal.type,
          body.idempotencyKey,
        );
        const result = await ctx.mutate(async (trx, audit) => {
          const started = await startRun(kernel, trx, {
            tenantId: params.t,
            workspaceId: params.w,
            script: body.script,
            input: body.input ?? {},
            trigger: { type: "manual", detail: roundedInRequest(raw) },
            startedBy: { type: ctx.principal.type, id: ctx.principal.id },
            idempotencyKey,
            priority: body.priority,
            startAfter: body.startAfter ? new Date(body.startAfter) : undefined,
          });
          await audit({
            action: "run.started",
            targetType: "run",
            targetId: started.run.id,
            tenantId: params.t,
            workspaceId: params.w,
            details: { script: body.script, repeated: !started.created },
          });
          return started;
        });
        const bundle = await db
          .selectFrom("bundle")
          .select("version")
          .where("id", "=", result.run.bundle_id)
          .executeTakeFirstOrThrow();
        ctx.moved = result.alias;
        return reply.code(result.created ? 201 : 200).send(toRun(result.run, bundle.version));
      },
    );

    /** Where the script of a run is now: its own path, whatever was given the old one since. */
    const scriptNow = async (
      workspaceId: string,
      run: { resource_id: string | null; script_path: string },
    ) => {
      if (!run.resource_id) return run.script_path;
      const now = await db
        .selectFrom("resource")
        .select("path")
        .where("id", "=", run.resource_id)
        .where("workspace_id", "=", workspaceId)
        .executeTakeFirst();
      return now?.path ?? run.script_path;
    };

    app.post(
      `${base}/runs/:id/rerun`,
      {
        config: {
          access: access.custom("Needs `run:write` at the workspace or at the script itself."),
        },
        schema: {
          summary: "Run a script run again, with the same input or another",
          description:
            "Starts a new run of the same script, on the version the run used (the default), " +
            "the active one, or a bundle named by `bundleId` (as a promotion answers, so " +
            "another promotion in between cannot change which), with the input given or the " +
            "same input. The new run names the one it repeats and carries its tags. Needs what " +
            "starting the script needs.",
          tags: ["runs"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          body: Type.Object({
            input: Type.Optional(Type.Unknown()),
            bundle: Type.Optional(Type.Union([Type.Literal("original"), Type.Literal("active")])),
            bundleId: Type.Optional(Id),
          }),
          response: { 201: Run },
        },
      },
      async ({ ctx, params, body, raw }, reply) => {
        await findWorkspace(kernel, params.t, params.w);
        const original = await findRun(params.w, params.id);
        await ctx.authorize("run:write", {
          tenantId: params.t,
          workspaceId: params.w,
          ...(original.resource_id ? { resourceId: original.resource_id } : {}),
        });
        if (original.flow_run_id) {
          throw new HttpError(
            409,
            "conflict",
            "This run is a step of a flow run. Retry the flow run instead.",
          );
        }
        if (original.trigger_detail?.relay) {
          throw new HttpError(
            409,
            "conflict",
            `This run is of the trigger source ${original.script_path}, which starts nothing by hand. Its trigger runs it on its own.`,
          );
        }
        const input =
          body.input !== undefined
            ? body.input
            : await valueToStartFrom(
                kernel,
                original.input,
                original.input_ref,
                "The input of this run is not in the file storage any more. Run it again with a new input.",
              );
        if (body.bundleId) {
          const named = await db
            .selectFrom("bundle")
            .select("id")
            .where("id", "=", body.bundleId)
            .where("workspace_id", "=", params.w)
            .executeTakeFirst();
          if (!named) throw notFound("The bundle");
        }
        const bundleId =
          body.bundleId ?? (body.bundle === "active" ? undefined : original.bundle_id);
        // The script that ran, by the path it has now: it may have been renamed, and another
        // script given its old path. From another bundle it must be that script still.
        const script = await scriptNow(params.w, original);
        const result = await ctx.mutate(async (trx, audit) => {
          const started = await startRun(kernel, trx, {
            tenantId: params.t,
            workspaceId: params.w,
            // In its own bundle the script is where it was when it ran.
            script: bundleId === original.bundle_id ? original.script_path : script,
            input,
            trigger: {
              type: "rerun",
              detail: {
                of: original.id,
                ...roundedAgain(raw, body.input, original.trigger_detail),
              },
            },
            startedBy: { type: ctx.principal.type, id: ctx.principal.id },
            bundleId,
            tags: original.tags,
            ...(original.resource_id ? { sameResource: original.resource_id } : {}),
          });
          await audit({
            action: "run.rerun",
            targetType: "run",
            targetId: started.run.id,
            tenantId: params.t,
            workspaceId: params.w,
            details: {
              script: original.script_path,
              of: original.id,
              bundle: body.bundleId ?? body.bundle ?? "original",
              inputChanged: body.input !== undefined,
            },
          });
          return started;
        });
        const bundle = await db
          .selectFrom("bundle")
          .select("version")
          .where("id", "=", result.run.bundle_id)
          .executeTakeFirstOrThrow();
        return reply.code(201).send(toRun(result.run, bundle.version));
      },
    );

    /** Why a queued run has nobody to take it, or null when a worker that could is connected. */
    const waitingFor = async (tenantId: string, workspaceId: string, pool: string | null) => {
      const serving = await sql`
        select 1 from worker w join worker_credential c on c.id = w.credential_id
        where w.tenant_id = ${tenantId}
          and w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
          and c.revoked_at is null
          and (c.workspace_id is null or c.workspace_id = ${workspaceId})
          and c.pool is not distinct from ${pool}
        limit 1
      `.execute(db);
      if (serving.rows.length > 0) return null;
      if (pool !== null) {
        return `No worker of the pool "${pool}" is connected. Start one with a credential made for that pool.`;
      }
      const tenant = await db
        .selectFrom("tenant")
        .select("managed_workers")
        .where("id", "=", tenantId)
        .executeTakeFirstOrThrow();
      return tenant.managed_workers
        ? null
        : "This tenant runs on its own workers, and none is connected. Start one with a worker credential.";
    };

    /**
     * What a run waits for and, for a script that limits its runs per key, the key: a queued
     * run whose worker is there is held back only by runs with the same value still going.
     */
    const keyed = async (
      tenantId: string,
      workspaceId: string,
      row: {
        id: string;
        status: string;
        pool: string | null;
        resource_id: string | null;
        concurrency_key: string | null;
      },
    ) => {
      let concurrency: { key: string; value: string; limit: number } | null = null;
      if (row.concurrency_key !== null && row.resource_id !== null) {
        const resource = await db
          .selectFrom("resource")
          .select("body")
          .where("id", "=", row.resource_id)
          .executeTakeFirst();
        const declared = (resource?.body as { concurrency?: unknown } | undefined)?.concurrency;
        if (declared && typeof declared === "object") {
          const { key, limit } = declared as { key: string; limit: number };
          concurrency = { key, value: row.concurrency_key, limit };
        }
      }
      if (row.status !== "queued") return { waitingFor: null, concurrency };
      const absent = await waitingFor(tenantId, workspaceId, row.pool);
      if (absent || row.concurrency_key === null || row.resource_id === null) {
        return { waitingFor: absent, concurrency };
      }
      const ahead = await db
        .selectFrom("run")
        .select(db.fn.countAll<string>().as("count"))
        .where("workspace_id", "=", workspaceId)
        .where("resource_id", "=", row.resource_id)
        .where("concurrency_key", "=", row.concurrency_key)
        .where("status", "=", "running")
        .where("id", "<>", row.id)
        .executeTakeFirstOrThrow();
      const going = Number(ahead.count);
      if (going === 0 || (concurrency && going < concurrency.limit)) {
        return { waitingFor: null, concurrency };
      }
      const value = row.concurrency_key === "" ? "none" : row.concurrency_key;
      return {
        waitingFor: `Waiting for ${going} run${going === 1 ? "" : "s"} with the same key (${value}) to finish.`,
        concurrency,
      };
    };

    const findRun = (workspaceId: string, id: string) => findOneRun(kernel, workspaceId, id);

    app.get(
      `${base}/runs/:id`,
      {
        config: {
          access: access.custom(
            "Needs `run:read` in the workspace. Whoever started a run reads it while they have a place in the tenant and are not suspended.",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "One run, with its input and output",
          description:
            "Needs `run:read` in the workspace. Whoever started a run reads it while they have a place in the tenant and are not suspended.",
          tags: ["runs"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 200: RunDetail },
        },
      },
      async ({ ctx, params }) => {
        const { row } = await readableRun(kernel, ctx, params);
        // Values the run was given are masked wherever they turn up, as well as secret-named keys.
        // What is shown masks secret-looking values; workers and re-runs read the real ones.
        const shown = await shownPayloads(kernel, row);
        const run = toRun(row, row.bundle_version);
        return {
          ...run,
          trigger: withShownPaths(run.trigger, row.trigger_detail, shown.input),
          ...(shown.error ? { error: shown.error } : {}),
          scriptNow: await scriptNow(params.w, row),
          pool: row.pool,
          ...(await keyed(params.t, params.w, row)),
          input: shown.input,
          output: shown.output,
          alert: shownAlert(row.alert),
          idempotencyKey: shownKey(row.idempotency_key),
          peakMemoryMb: row.peak_memory_mb ?? null,
          reruns: (
            await db
              .selectFrom("run")
              .select(["id", "status", "created_at"])
              .where("workspace_id", "=", params.w)
              .where("trigger_type", "=", "rerun")
              .where(sql<boolean>`trigger_detail->>'of' = ${params.id}`)
              .orderBy("id", "desc")
              .limit(20)
              .execute()
          ).map((one) => ({
            id: one.id,
            state: runState(one.status),
            createdAt: iso(one.created_at),
          })),
        };
      },
    );

    /**
     * What a run's other routes need is what starting its script needs: the permission in the
     * workspace or on the script itself. Asked before the run is looked for, so a run that is
     * not there and one that is not allowed answer the same.
     */
    const authorizeRun = async (
      ctx: RequestContext,
      params: { t: string; w: string; id: string },
      permission: string,
    ) => {
      await findWorkspace(kernel, params.t, params.w);
      await ctx.authorize(
        permission,
        await runTarget(db, "run", { tenantId: params.t, workspaceId: params.w, id: params.id }),
      );
    };

    app.get(
      `${base}/runs/:id/logs`,
      {
        config: {
          access: access.custom("Needs `run:read` at the workspace or at the run's script itself."),
        },
        schema: {
          summary: "A run's log lines, oldest first",
          description: "Pass the last `seq` you have as `after` to read only what is new.",
          tags: ["runs"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          querystring: Type.Object({
            after: Type.Optional(Type.Integer({ minimum: 0 })),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 500 })),
          }),
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  seq: Type.Integer(),
                  attempt: Type.Integer(),
                  time: Time,
                  level: Type.String(),
                  message: Type.String(),
                  fields: AnyObject,
                }),
              ),
              done: Type.Boolean({
                description: "True when the run has ended and nothing more will come.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        await authorizeRun(ctx, params, "run:read");
        const run = await findRun(params.w, params.id);
        return runLogLines(kernel, run, { after: query.after, limit: query.limit ?? 500 });
      },
    );

    app.post(
      `${base}/runs/:id/cancel`,
      {
        config: {
          access: access.custom(
            "Needs `run:write` at the workspace or at the run's script itself.",
          ),
        },
        schema: {
          summary: "Cancel a run that is waiting or in progress",
          description:
            "A running script hears of it on its next heartbeat. A run that has already ended answers 409. Volvel then publishes `platform/run-finished` with the status `cancelled`. Audited.",
          tags: ["runs"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 200: Run },
        },
      },
      async ({ ctx, params }) => {
        await authorizeRun(ctx, params, "run:write");
        const at = { tenantId: params.t, workspaceId: params.w, id: params.id };
        const run = await cancelOneRun(kernel, ctx, at);
        return toRun(run, (await findRun(params.w, params.id)).bundle_version);
      },
    );

    app.post(
      `${base}/runs/cancel`,
      {
        config: { access: access.workspace("run:write") },
        schema: {
          summary: "Cancel a workspace's runs in bulk",
          description:
            "`queued` cancels what has not started; `all` what is going too. Up to 10,000 at a " +
            "time: `more` says there are others, and the same request cancels the next.",
          tags: ["runs"],
          params: Type.Object({ t: Id, w: Id }),
          body: Type.Object({
            include: Type.Union([Type.Literal("queued"), Type.Literal("all")]),
            olderThanSeconds: Type.Optional(Type.Integer({ minimum: 1 })),
            filters: Type.Optional(
              Type.Object(
                {
                  target: Type.Optional(Type.String({ maxLength: 500 })),
                  q: Type.Optional(Type.String({ maxLength: 200 })),
                  tags: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 20 })),
                  from: Type.Optional(Time),
                  to: Type.Optional(Time),
                },
                {
                  description:
                    "Only the runs a runs list with these filters shows, as `GET activity` reads " +
                    "them. A flow's steps are left to their flow.",
                },
              ),
            ),
          }),
          response: { 200: Type.Object({ cancelled: Type.Integer(), more: Type.Boolean() }) },
        },
      },
      async ({ ctx, params, body }) => {
        const filters = body.filters;
        const result = await cancelRuns(kernel, {
          workspaceId: params.w,
          include: body.include,
          olderThanSeconds: body.olderThanSeconds,
          filters: filters
            ? {
                target: filters.target,
                q: filters.q?.trim() || undefined,
                tags: filters.tags,
                from: filters.from ? new Date(filters.from) : undefined,
                to: filters.to ? new Date(filters.to) : undefined,
              }
            : undefined,
        });
        await ctx.mutate(async (_trx, audit) => {
          await audit({
            action: "run.bulk_cancelled",
            targetType: "workspace",
            targetId: params.w,
            tenantId: params.t,
            workspaceId: params.w,
            details: { ...body, ...result },
          });
        });
        return result;
      },
    );

    // ----- Triggers -----

    app.get(
      `${base}/triggers`,
      {
        config: { access: access.workspace("trigger:read") },
        schema: {
          summary: "Schedules, webhooks, forms and event triggers in a workspace",
          description:
            "The address of a webhook or a form is included only for callers who hold " +
            "`trigger:write`. A form's address is a page under the tenant's portal.",
          tags: ["runs"],
          params: WorkspaceParams,
          querystring: Type.Object({
            target: Type.Optional(
              Type.String({
                maxLength: 500,
                description: "Only those that start this script or flow.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  path: Type.String(),
                  node: Type.String({
                    description: "The trigger node in a flow; empty for a trigger resource.",
                  }),
                  type: Type.String(),
                  script: Type.String({ description: "The path of the script or flow it starts." }),
                  targetKind: Type.Union([
                    Type.Literal("script"),
                    Type.Literal("flow"),
                    Type.Literal("model"),
                  ]),
                  event: NullableString,
                  enabled: Type.Boolean(),
                  cron: NullableString,
                  timezone: NullableString,
                  overlap: Type.Union([Type.Literal("allow"), Type.Literal("skip"), Type.Null()], {
                    description: "For a schedule: whether it skips a time while its last run goes.",
                  }),
                  lastSkippedAt: NullableTime,
                  lastSkipReason: Type.Union(
                    [Type.Literal("overlap"), Type.Literal("backlog"), Type.Null()],
                    {
                      description:
                        "Why the last time was passed over: its last run was still going, or the " +
                        "workspace already had too many runs waiting.",
                    },
                  ),
                  nextFireAt: NullableTime,
                  lastFiredAt: NullableTime,
                  url: NullableString,
                  paused: Type.Union([
                    Type.Object({
                      at: Time,
                      by: NullableId,
                      byName: NullableString,
                      reason: Type.String(),
                    }),
                    Type.Null(),
                  ]),
                  pausedBy: Type.Union(
                    [
                      Type.Literal("instance"),
                      Type.Literal("workspace"),
                      Type.Literal("trigger"),
                      Type.Null(),
                    ],
                    {
                      description:
                        "What holds it, widest first: the whole instance, this workspace, or the " +
                        "trigger's own pause. Null when nothing does.",
                    },
                  ),
                  lastRun: Type.Union([
                    Type.Object({
                      kind: Type.Union([Type.Literal("script"), Type.Literal("flow")]),
                      id: Id,
                      status: Type.String(),
                      state: RunStateSchema,
                      createdAt: Time,
                    }),
                    Type.Null(),
                  ]),
                  lastRefusal: Type.Union([
                    Type.Object({ reason: Type.String(), problem: Type.String(), at: Time }),
                    Type.Null(),
                  ]),
                  resourceKind: Type.String({
                    description:
                      "The kind of resource that defines it: `schedule`, `trigger`, or `flow` for a flow's trigger node.",
                  }),
                  draft: Type.Union(
                    [
                      Type.Literal("new"),
                      Type.Literal("changed"),
                      Type.Literal("removed"),
                      Type.Null(),
                    ],
                    {
                      description:
                        "A change made in the console that waits to be deployed. `new` is a trigger " +
                        "that has never been deployed: it is listed from its draft and does not fire.",
                    },
                  ),
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        const rows = await db
          .selectFrom("trigger_state")
          .innerJoin("resource", "resource.id", "trigger_state.resource_id")
          .selectAll("trigger_state")
          .select(["resource.path", "resource.body", "resource.kind"])
          .where("trigger_state.workspace_id", "=", params.w)
          .orderBy("resource.path")
          .execute();
        const tenantSlug = (
          await db
            .selectFrom("tenant")
            .select("slug")
            .where("id", "=", params.t)
            .executeTakeFirstOrThrow()
        ).slug;
        const mayAddress = await ctx.allowed("trigger:write", {
          tenantId: params.t,
          workspaceId: params.w,
        });
        const drafts = await db
          .selectFrom("resource_draft")
          .select(["path", "kind", "body", "deleted"])
          .where("workspace_id", "=", params.w)
          .where("kind", "in", ["schedule", "trigger", "flow"])
          .execute();
        const draftOf = (kind: string, path: string): "new" | "changed" | "removed" | null => {
          const draft = drafts.find((one) => one.kind === kind && one.path === path);
          if (!draft) return null;
          return draft.deleted ? "removed" : "changed";
        };
        const pauses = await db
          .selectFrom("trigger_pause")
          .selectAll()
          .where("workspace_id", "=", params.w)
          .execute();
        const pausers = pauses.flatMap((one) => (one.paused_by ? [one.paused_by] : []));
        const pauserNames = new Map(
          pausers.length === 0
            ? []
            : (
                await db
                  .selectFrom("member")
                  .select(["id", "name", "email"])
                  .where("id", "in", pausers)
                  .execute()
              ).map((one) => [one.id, one.name || one.email] as const),
        );
        const instancePaused = await instanceTriggersPaused(kernel);
        const workspacePaused =
          (
            await db
              .selectFrom("workspace")
              .select("triggers_paused")
              .where("id", "=", params.w)
              .executeTakeFirst()
          )?.triggers_paused ?? false;
        const refusals = await sql<{
          path: string;
          node_id: string;
          reason: string;
          problem: string;
          occurred_at: Date;
        }>`
          select distinct on (path, node_id) path, node_id, reason, problem, occurred_at
          from webhook_refusal where workspace_id = ${params.w}
          order by path, node_id, occurred_at desc
        `.execute(db);
        /** The newest run a trigger started: by its label, or for an event by its target and event. */
        const lastRunOf = async (row: (typeof rows)[number]) => {
          const label = row.node_id ? `${row.path}#${row.node_id}` : row.path;
          const match =
            row.type === "event"
              ? sql`trigger_type = 'event' and trigger_detail->>'event' = ${row.event_name}`
              : // Runs of schedules before phase 29 name them under `schedule`, every other under `trigger`.
                sql`coalesce(trigger_detail->>'trigger', trigger_detail->>'schedule') = ${label}`;
          const found = await sql<{
            kind: "script" | "flow";
            id: string;
            status: string;
            state: RunState;
            created_at: Date;
          }>`
            select * from (
              select 'script' as kind, id, status::text as status,
                ${runStateSql("status")} as state, created_at from run
              where workspace_id = ${params.w} and flow_run_id is null
                and script_path = ${row.target_path} and ${match}
              union all
              select 'flow' as kind, f.id, f.status::text as status,
                ${flowStateSql("f")} as state, f.created_at from flow_run f
              where f.workspace_id = ${params.w} and f.flow_path = ${row.target_path} and ${match}
            ) as fired order by id desc limit 1
          `.execute(db);
          const last = found.rows[0];
          return last
            ? {
                kind: last.kind,
                id: last.id,
                status: last.status,
                state: last.state,
                createdAt: iso(last.created_at),
              }
            : null;
        };
        const items = await Promise.all(
          rows.map(async (row) => {
            const pause = pauses.find(
              (one) => one.path === row.path && one.node_id === row.node_id,
            );
            const refusal = refusals.rows.find(
              (one) => one.path === row.path && one.node_id === row.node_id,
            );
            // A flow's schedule keeps its cron and zone in its trigger's state, not in the flow's body.
            const body = (
              typeof (row.config as { cron?: unknown }).cron === "string" ? row.config : row.body
            ) as { cron?: string; timezone?: string };
            const token =
              mayAddress && (row.type === "webhook" || row.type === "form")
                ? await webhookToken(kernel, row)
                : undefined;
            const address =
              row.type === "form"
                ? `${kernel.config.publicUrl}/portal/${tenantSlug}/forms/${token}`
                : `${kernel.config.publicUrl}/api/v1/hooks/${token}`;
            return {
              path: row.path,
              node: row.node_id,
              type: row.type,
              script: row.target_path,
              targetKind: row.target_kind,
              event: row.event_name,
              enabled: row.enabled,
              paused: pause
                ? {
                    at: iso(pause.paused_at),
                    by: pause.paused_by,
                    byName: pause.paused_by ? (pauserNames.get(pause.paused_by) ?? null) : null,
                    reason: pause.reason,
                  }
                : null,
              pausedBy: instancePaused
                ? ("instance" as const)
                : workspacePaused
                  ? ("workspace" as const)
                  : pause
                    ? ("trigger" as const)
                    : null,
              lastRun: await lastRunOf(row),
              lastRefusal: refusal
                ? {
                    reason: refusal.reason,
                    problem: refusal.problem,
                    at: iso(refusal.occurred_at),
                  }
                : null,
              cron: body.cron ?? null,
              timezone: row.type === "schedule" ? (body.timezone ?? "UTC") : null,
              overlap:
                row.type === "schedule"
                  ? ((row.config as { overlap?: "skip" }).overlap ?? ("allow" as const))
                  : null,
              lastSkippedAt: (row.config as { lastSkippedAt?: string }).lastSkippedAt ?? null,
              lastSkipReason:
                (row.config as { lastSkipReason?: "overlap" | "backlog" }).lastSkipReason ??
                ((row.config as { lastSkippedAt?: string }).lastSkippedAt ? "overlap" : null),
              nextFireAt: row.enabled ? isoOrNull(row.next_fire_at) : null,
              lastFiredAt: isoOrNull(row.last_fired_at),
              url: token ? address : null,
              resourceKind: row.kind,
              draft: draftOf(row.kind, row.path),
            };
          }),
        );
        // Triggers made in the console and not deployed yet are listed too, from their draft.
        // Nothing has registered them, so they have no next time and no address, and do not fire.
        const deployed = new Set(rows.map((row) => `${row.kind} ${row.path}`));
        for (const draft of drafts) {
          if (draft.deleted || deployed.has(`${draft.kind} ${draft.path}`)) continue;
          if (draft.kind !== "schedule" && draft.kind !== "trigger") continue;
          const body = (draft.body ?? {}) as {
            type?: string;
            script?: string;
            flow?: string;
            event?: string;
            enabled?: boolean;
            cron?: string;
            timezone?: string;
            overlap?: "allow" | "skip";
          };
          const schedule = draft.kind === "schedule";
          let next: Date | undefined;
          if (schedule && body.cron) {
            try {
              next = nextFireTimes(body.cron, body.timezone, 1)[0];
            } catch {
              // A draft may hold a cron that is not usable yet. Its editor says so.
            }
          }
          items.push({
            path: draft.path,
            node: "",
            type: (schedule
              ? "schedule"
              : (body.type ?? "webhook")) as (typeof rows)[number]["type"],
            script: body.script ?? body.flow ?? "",
            targetKind: body.flow ? "flow" : "script",
            event: body.event ?? null,
            enabled: body.enabled ?? true,
            paused: null,
            pausedBy: null,
            lastRun: null,
            lastRefusal: null,
            cron: body.cron ?? null,
            timezone: schedule ? (body.timezone ?? "UTC") : null,
            overlap: schedule ? (body.overlap ?? "allow") : null,
            lastSkippedAt: null,
            lastSkipReason: null,
            // When it would first fire, were it deployed now.
            nextFireAt: next ? iso(next) : null,
            lastFiredAt: null,
            url: null,
            resourceKind: draft.kind,
            draft: "new",
          });
        }
        items.sort((a, b) => a.path.localeCompare(b.path));
        // One script's or flow's triggers, for its page.
        return { items: query.target ? items.filter((one) => one.script === query.target) : items };
      },
    );

    app.post(
      `${base}/schedule-firings`,
      {
        config: { access: access.workspace("run:write") },
        schema: {
          summary: "Start a schedule's run now",
          description:
            "Starts one run as the schedule's next time would, with its input, and leaves that " +
            "time where it is. The run's trigger says `manual: true`.",
          tags: ["runs"],
          params: WorkspaceParams,
          body: Type.Object({
            path: Type.String({ maxLength: 255 }),
            node: Type.Optional(
              Type.String({
                maxLength: 100,
                description: "For a flow's own schedule trigger: its node. The path is the flow's.",
              }),
            ),
          }),
          response: {
            201: Type.Object({
              kind: Type.Union([
                Type.Literal("script"),
                Type.Literal("flow"),
                Type.Literal("model"),
              ]),
              id: Id,
            }),
          },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath({ "*": body.path });
        const started = await ctx.mutate(async (trx, audit) => {
          const made = await fireScheduleNow(kernel, trx, params.w, path, body.node ?? "");
          if (made.kind === "none") {
            throw conflict(
              "A run of the model is already waiting to start. It will read the newest rows.",
            );
          }
          await audit({
            action: "schedule.fired",
            targetType: "schedule",
            targetId: body.node ? `${path}#${body.node}` : path,
            tenantId: params.t,
            workspaceId: params.w,
            details: { kind: made.kind, id: made.id },
          });
          return made;
        });
        await kickStarted(kernel, [started]);
        return reply.code(201).send(started);
      },
    );

    app.get(
      `${base}/schedule-preview`,
      {
        // Asked for as the line is typed, as an expression's value is.
        config: { access: access.workspace("trigger:read"), rateLimit: PREVIEW_LIMIT },
        schema: {
          summary: "When a cron expression would fire next",
          description: "The next five times, worked out as the scheduler works them out.",
          tags: ["runs"],
          params: WorkspaceParams,
          querystring: Type.Object({
            cron: Type.String({ maxLength: 120 }),
            timezone: Type.Optional(Type.String({ maxLength: 64 })),
          }),
          response: { 200: Type.Object({ times: Type.Array(Time) }) },
        },
      },
      async ({ query }) => {
        // Checked as a deploy checks it, so that a time shown here is one the scheduler can keep.
        const problem = checkedSchedule({
          cron: query.cron,
          ...(query.timezone ? { timezone: query.timezone } : {}),
        });
        if (problem) {
          throw badRequest("The schedule is not valid.", [{ path: "/cron", message: problem }]);
        }
        try {
          return { times: nextFireTimes(query.cron, query.timezone).map(iso) };
        } catch (error) {
          throw badRequest("The schedule is not valid.", [
            {
              path: "/cron",
              message: `"${query.cron}" is not a usable cron expression${query.timezone ? ` in ${query.timezone}` : ""}: ${(error as Error).message}`,
            },
          ]);
        }
      },
    );

    const PauseParams = Type.Object({ t: Id, w: Id, "*": Type.String({ minLength: 1 }) });
    const PauseQuery = Type.Object({
      node: Type.Optional(
        Type.String({ maxLength: 200, description: "The trigger node, in a flow." }),
      ),
    });

    app.put(
      `${base}/trigger-pauses/*`,
      {
        config: { access: access.workspace("trigger:write") },
        schema: {
          summary: "Pause one trigger",
          description:
            "Nothing it would start is started until it is resumed, in any workspace, production " +
            "included. The pause outlives deploys. A paused schedule keeps its due time and fires " +
            "once when resumed; a paused webhook refuses requests and records that it did.",
          tags: ["runs"],
          params: PauseParams,
          querystring: PauseQuery,
          body: Type.Object({ reason: Type.Optional(Type.String({ maxLength: 500 })) }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, query, body }, reply) => {
        const at = {
          tenantId: params.t,
          workspaceId: params.w,
          path: params["*"],
          node: query.node ?? "",
        };
        await pauseTrigger(kernel, ctx, at, body.reason);
        return reply.code(204).send(null);
      },
    );

    app.delete(
      `${base}/trigger-pauses/*`,
      {
        config: { access: access.workspace("trigger:write") },
        schema: {
          summary: "Resume one trigger",
          description:
            "Takes away the pause put on this trigger alone. A pause on the workspace or the instance stays.",
          tags: ["runs"],
          params: PauseParams,
          querystring: PauseQuery,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, query }, reply) => {
        const at = {
          tenantId: params.t,
          workspaceId: params.w,
          path: params["*"],
          node: query.node ?? "",
        };
        await resumeTrigger(ctx, at);
        return reply.code(204).send(null);
      },
    );

    // ----- Connection bindings -----

    const ConnectionBinding = Type.Object({
      path: Type.String(),
      connector: Type.String(),
      description: Type.String(),
      defined: Type.Boolean({
        description: "Whether a deployed resource declares this connection.",
      }),
      draft: Type.Union(
        [Type.Literal("new"), Type.Literal("changed"), Type.Literal("removed"), Type.Null()],
        {
          description:
            "A change made in the console that waits to be deployed. `new` is a connection " +
            "that has never been deployed: a script cannot use it yet.",
        },
      ),
      arrives: Type.Boolean({
        description:
          "Declared by a workspace linked to this one, and not deployed here yet: it arrives " +
          "with the next promotion, and can be set up here before.",
      }),
      bound: Type.Boolean(),
      config: Type.Union([AnyObject, Type.Null()]),
      configSchema: Type.Object(
        {},
        {
          additionalProperties: true,
          description:
            "The JSON Schema the connector gives for `config`. A form can be drawn from it.",
        },
      ),
      hasCredential: Type.Boolean(),
      ...CredentialSet,
      updatedAt: NullableTime,
      health: Type.Union([
        Type.Object({
          ok: Type.Boolean(),
          problem: Type.Union([Type.String(), Type.Null()]),
          latencyMs: Type.Union([Type.Integer(), Type.Null()]),
          checkedAt: Time,
        }),
        Type.Null(),
      ]),
      oauth: Type.Union(
        [
          Type.Object({
            status: Type.Union([
              Type.Literal("not_connected"),
              Type.Literal("connected"),
              Type.Literal("needs_reconnect"),
            ]),
            expiresAt: NullableTime,
            scopes: Type.Array(Type.String()),
            connectedBy: Type.Union([Type.String(), Type.Null()]),
            connectedAt: NullableTime,
            problem: Type.Union([Type.String(), Type.Null()]),
          }),
          Type.Null(),
        ],
        { description: "For an OAuth connection: whether it is authorized. Null for any other." },
      ),
    });

    /** Every connection of a workspace, deployed, drafted or only bound, with where it points. */
    const connectionsOf = async (params: { w: string }) => {
      const definitions = await db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "connection")
        .execute();
      // A connection declared in a draft is shown as what the draft says it is, until it is deployed.
      const draftRows = await db
        .selectFrom("resource_draft")
        .select(["path", "body", "deleted"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "connection")
        .execute();
      const drafted = draftRows.filter((row) => !row.deleted);
      // A change made in the console that waits to be deployed, as groups say theirs.
      const draftedState = new Map(
        draftRows.flatMap((row) => {
          const deployed = definitions.some((one) => one.path === row.path);
          const state = !deployed
            ? row.deleted
              ? null
              : "new"
            : row.deleted
              ? "removed"
              : "changed";
          return state ? [[row.path, state] as const] : [];
        }),
      );
      const bindings = await db
        .selectFrom("connection_binding")
        .select([
          "path",
          "config",
          "credential",
          "oauth",
          "connector",
          "updated_at",
          "credential_set_at",
          "credential_set_by_type",
          "credential_set_by_id",
        ])
        .where("workspace_id", "=", params.w)
        .execute();
      const setBy = await credentialSetters(db, bindings);
      const health = await db
        .selectFrom("health_check")
        .select(["path", "ok", "problem", "latency_ms", "checked_at"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "connection")
        .execute();
      // What the next promotion brings, which production is set up for before it arrives.
      const arriving = await arrivingManifests(kernel, db, params.w);
      const arrives = arriving.filter((one) => one.kind === "connection");
      const paths = [
        ...new Set([...definitions, ...bindings, ...arrives, ...drafted].map((row) => row.path)),
      ].sort();
      const draftedConnectors = await db
        .selectFrom("resource_draft")
        .select(["path", "body"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "connector")
        .where("deleted", "=", false)
        .execute();
      const connectors = [
        ...(await deployedConnectors(params.w)),
        ...draftedConnectors.map((one) => ({ path: one.path, body: one.body })),
        ...arriving
          .filter((one) => one.kind === "connector")
          .map((one) => ({ path: one.path, body: one.body })),
      ];
      type Declared = { connector?: string; description?: string } | undefined;
      // A binding no deployed, drafted or arriving declaration speaks for is what the bundles
      // uploaded here say it is: it was bound, or its declaration deployed away, as that.
      const orphans = bindings.filter(
        (one) =>
          !definitions.some((row) => row.path === one.path) &&
          !drafted.some((row) => row.path === one.path) &&
          !arrives.some((row) => row.path === one.path),
      );
      const uploaded = new Map<string, Declared>();
      if (orphans.length > 0) {
        for await (const manifests of uploadedManifests(params.w)) {
          for (const manifest of manifests) {
            if (
              manifest.kind === "connector" &&
              !connectors.some((one) => one.path === manifest.path)
            )
              connectors.push({
                path: manifest.path,
                body: manifest.body as Record<string, unknown>,
              });
            if (
              manifest.kind === "connection" &&
              orphans.some((one) => one.path === manifest.path) &&
              !uploaded.has(manifest.path)
            )
              uploaded.set(manifest.path, manifest.body as Declared);
          }
          // Every one that nothing else declares is found: older bundles need not be read.
          if (orphans.every((one) => uploaded.has(one.path))) break;
        }
      }
      return {
        items: paths.map((path) => {
          const deployed = definitions.find((row) => row.path === path)?.body as Declared;
          const coming = arrives.find((row) => row.path === path)?.body as Declared;
          const draftBody = drafted.find((row) => row.path === path)?.body as Declared;
          const definition = deployed ?? draftBody ?? coming ?? uploaded.get(path);
          const binding = bindings.find((row) => row.path === path);
          const checked = health.find((row) => row.path === path);
          // Nothing declares it: it is as HTTP only when its settings fit HTTP's, else unknown.
          const connector =
            definition?.connector ??
            binding?.connector ??
            (binding &&
            validateJson(BUILTIN_CONFIG_SCHEMAS.http as object, binding.config ?? {}).length > 0
              ? "unknown"
              : "http");
          return {
            path,
            connector,
            description: definition?.description ?? "",
            defined: deployed !== undefined,
            draft: draftedState.get(path) ?? null,
            arrives: deployed === undefined && coming !== undefined,
            bound: binding !== undefined,
            config: binding?.config ?? null,
            configSchema: (connectorSchema(connector, connectors) ??
              BUILTIN_CONFIG_SCHEMAS.http) as Record<string, unknown>,
            hasCredential: Boolean(binding?.credential),
            ...setBy(binding),
            updatedAt: isoOrNull(binding?.updated_at ?? null),
            health:
              binding && checked
                ? {
                    ok: checked.ok,
                    problem: checked.problem,
                    latencyMs: checked.latency_ms,
                    checkedAt: iso(checked.checked_at),
                  }
                : null,
            oauth:
              connector === "oauth2" || binding?.oauth
                ? {
                    status: binding?.oauth?.status ?? ("not_connected" as const),
                    expiresAt: binding?.oauth?.expiresAt ?? null,
                    scopes: binding?.oauth?.scopes ?? [],
                    connectedBy: binding?.oauth?.connectedBy ?? null,
                    connectedAt: binding?.oauth?.connectedAt ?? null,
                    problem: binding?.oauth?.problem ?? null,
                  }
                : null,
          };
        }),
      };
    };

    app.get(
      `${base}/connection-bindings`,
      {
        config: { access: access.workspace("connection:read") },
        schema: {
          summary: "Connections in a workspace and where each one points",
          description: "A credential is never returned, only whether one is set.",
          tags: ["bindings"],
          params: WorkspaceParams,
          response: { 200: listOf(ConnectionBinding) },
        },
      },
      async ({ params }) => {
        return connectionsOf(params);
      },
    );

    app.get(
      `${base}/connection-bindings/*`,
      {
        config: { access: access.workspace("connection:read") },
        schema: {
          summary: "One connection, and where it points",
          description: "As one item of the list. A credential is never returned.",
          tags: ["bindings"],
          params: WildParams,
          response: { 200: ConnectionBinding },
        },
      },
      async ({ params }) => {
        const path = wildPath(params);
        const found = (await connectionsOf(params)).items.find((one) => one.path === path);
        if (!found) throw notFound(`The connection ${path}`);
        return found;
      },
    );

    app.get(
      `${base}/connectors`,
      {
        config: { access: access.workspace("connection:read") },
        schema: {
          summary: "The kinds of connection this workspace can have",
          description:
            "The connectors every worker has, then the workspace's own as deployed, each with " +
            "the JSON Schema its settings must fit.",
          tags: ["bindings"],
          params: WorkspaceParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  name: Type.String(),
                  builtin: Type.Boolean(),
                  configSchema: AnyObject,
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const own = await deployedConnectors(params.w);
        return {
          items: [
            ...Object.entries(BUILTIN_CONFIG_SCHEMAS).map(([name, configSchema]) => ({
              name,
              builtin: true,
              configSchema: configSchema as Record<string, unknown>,
            })),
            ...own.map((row) => ({
              name: row.path,
              builtin: false,
              configSchema: ((row.body as { configSchema?: object }).configSchema ?? {}) as Record<
                string,
                unknown
              >,
            })),
          ],
        };
      },
    );

    // ----- Connection groups: members added per workspace, with no deploy -----

    const MemberKey = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$" });
    const MemberParams = Type.Object({ t: Id, w: Id, key: MemberKey, "*": Type.String() });

    app.get(
      `${base}/connection-groups`,
      {
        config: { access: access.workspace("connection:read") },
        schema: {
          summary: "The workspace's connection groups, each with its members",
          description: "A member's address is shown. Its credential never is.",
          tags: ["bindings"],
          params: WorkspaceParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  connector: Type.String(),
                  draft: Type.Optional(
                    Type.Union(
                      [
                        Type.Literal("new"),
                        Type.Literal("changed"),
                        Type.Literal("removed"),
                        Type.Null(),
                      ],
                      {
                        description:
                          "A change made in the console that waits to be deployed. `new` is a " +
                          "group that has never been deployed: a script cannot use it yet.",
                      },
                    ),
                  ),
                  declared: Type.Boolean({
                    description:
                      "False for a group no deployed resource or draft declares any more, whose " +
                      "members were left. Each can be removed.",
                  }),
                  configSchema: AnyObject,
                  members: Type.Array(
                    Type.Object({
                      key: Type.String(),
                      label: Type.String(),
                      config: AnyObject,
                      hasCredential: Type.Boolean(),
                      ...CredentialSet,
                      updatedAt: Time,
                    }),
                  ),
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const deployed = await db
          .selectFrom("resource")
          .select(["path", "body"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "connection_group")
          .orderBy("path")
          .execute();
        // A group made or changed in the console and not deployed yet is listed too, from its draft.
        const drafts = await db
          .selectFrom("resource_draft")
          .select(["path", "body", "deleted"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "connection_group")
          .execute();
        const stateOf = (path: string): "new" | "changed" | "removed" | null => {
          const draft = drafts.find((one) => one.path === path);
          if (!draft) return null;
          if (!deployed.some((one) => one.path === path)) return "new";
          return draft.deleted ? "removed" : "changed";
        };
        const declared = [
          ...deployed,
          ...drafts
            .filter((one) => !one.deleted && !deployed.some((row) => row.path === one.path))
            .map((one) => ({ path: one.path, body: one.body })),
        ];
        const members = await db
          .selectFrom("connection_group_member")
          .select([
            "group_path",
            "key",
            "label",
            "config",
            "credential",
            "updated_at",
            "credential_set_at",
            "credential_set_by_type",
            "credential_set_by_id",
          ])
          .where("workspace_id", "=", params.w)
          .orderBy("key")
          .execute();
        // Members of a group nothing declares any more stay, with their credentials: listed as
        // left over, so that each can be seen and removed.
        const leftover = [...new Set(members.map((member) => member.group_path))].filter(
          (path) => !declared.some((row) => row.path === path),
        );
        const left: { path: string; body: unknown }[] = [];
        if (leftover.length > 0) {
          const named = new Map<string, unknown>();
          for await (const manifests of uploadedManifests(params.w)) {
            for (const manifest of manifests) {
              if (manifest.kind === "connection_group" && !named.has(manifest.path))
                named.set(manifest.path, manifest.body);
            }
            if (leftover.every((path) => named.has(path))) break;
          }
          for (const path of leftover) left.push({ path, body: named.get(path) ?? {} });
        }
        const groups = [...declared, ...left].sort((a, b) => a.path.localeCompare(b.path));
        const setBy = await credentialSetters(db, members);
        const connectors = await deployedConnectors(params.w);
        return {
          items: groups.map((group) => {
            const body = group.body as { description?: string; connector?: string };
            return {
              path: group.path,
              declared: !leftover.includes(group.path),
              draft: stateOf(group.path),
              description: body.description ?? "",
              connector: body.connector ?? "http",
              configSchema: (connectorSchema(body.connector ?? "http", connectors) ??
                BUILTIN_CONFIG_SCHEMAS.http) as Record<string, unknown>,
              members: members
                .filter((member) => member.group_path === group.path)
                .map((member) => ({
                  key: member.key,
                  label: member.label,
                  config: member.config,
                  hasCredential: member.credential !== null,
                  ...setBy(member),
                  updatedAt: iso(member.updated_at),
                })),
            };
          }),
        };
      },
    );

    app.put(
      `${base}/connection-group-members/:key/*`,
      {
        config: { access: access.workspace("connection:write") },
        schema: {
          summary: "Add a member to a connection group, or change one",
          description:
            "Takes effect at once, with no deploy: the next run that asks for this key gets " +
            "it. Leave `credential` out to keep the stored one. Send null to remove it.",
          tags: ["bindings"],
          params: MemberParams,
          body: Type.Object({
            label: Type.Optional(Type.String({ maxLength: 200 })),
            config: AnyObject,
            credential: Type.Optional(
              Type.Union([Type.String({ minLength: 1, maxLength: 65536 }), Type.Null()]),
            ),
          }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath(params);
        const group = await db
          .selectFrom("resource")
          .select("id")
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "connection_group")
          .where("path", "=", path)
          .executeTakeFirst();
        if (!group) throw notFound(`The connection group ${path}`);
        const issues = validateJson(
          await configSchemaOf(params.w, "connection_group", path),
          body.config,
          "/body/config",
        );
        if (issues.length > 0) throw badRequest("The member's configuration is not valid.", issues);
        await ctx.mutate(async (trx, audit) => {
          const { created } = await bindGroupMember(
            kernel,
            trx,
            { tenantId: params.t, workspaceId: params.w, group: path, key: params.key },
            { label: body.label, config: body.config },
            body.credential,
          );
          await audit({
            action: created ? "connection_group.member_added" : "connection_group.member_changed",
            targetType: "connection_group",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
            // The address is recorded. The credential never is.
            details: {
              key: params.key,
              baseUrl: body.config.baseUrl,
              credentialChanged: body.credential !== undefined,
            },
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.delete(
      `${base}/connection-group-members/:key/*`,
      {
        config: { access: access.workspace("connection:write") },
        schema: {
          summary: "Remove a member from a connection group",
          description: "A run that asks for this key afterwards fails with a clear message.",
          tags: ["bindings"],
          params: MemberParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const path = wildPath(params);
        await ctx.mutate(async (trx, audit) => {
          const removed = await trx
            .deleteFrom("connection_group_member")
            .where("workspace_id", "=", params.w)
            .where("group_path", "=", path)
            .where("key", "=", params.key)
            .returning("id")
            .executeTakeFirst();
          if (!removed)
            throw notFound(`The member "${params.key}" of the connection group ${path}`);
          await audit({
            action: "connection_group.member_removed",
            targetType: "connection_group",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
            details: { key: params.key },
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.put(
      `${base}/connection-bindings/*`,
      {
        config: { access: access.workspace("connection:write") },
        schema: {
          summary: "Bind a connection in this workspace",
          description:
            "Leave `credential` out to keep the stored one. Send null to remove it. A " +
            "connection can be bound before the bundle that declares it is deployed.",
          tags: ["bindings"],
          params: WildParams,
          body: Type.Object({
            config: AnyObject,
            credential: Type.Optional(
              Type.Union([Type.String({ minLength: 1, maxLength: 65536 }), Type.Null()]),
            ),
          }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath(params);
        const declared = await declarationOf(params.w, "connection", path);
        const issues = validateJson(
          await configSchemaOf(params.w, "connection", path),
          body.config,
          "/body/config",
        );
        if (issues.length > 0)
          throw badRequest("The connection's configuration is not valid.", issues);
        await bindConnectionAs(
          kernel,
          (change) => ctx.mutate(change),
          { tenantId: params.t, workspaceId: params.w, path },
          body.config,
          body.credential,
          declared?.name,
        );
        return reply.code(204).send(null);
      },
    );

    app.delete(
      `${base}/connection-bindings/*`,
      {
        config: { access: access.workspace("connection:write") },
        schema: {
          summary: "Remove a connection's binding",
          description:
            "The connection no longer has the settings the binding gave it in this workspace. Audited.",
          tags: ["bindings"],
          params: WildParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const path = wildPath(params);
        await ctx.mutate(async (trx, audit) => {
          const removed = await trx
            .deleteFrom("connection_binding")
            .where("workspace_id", "=", params.w)
            .where("path", "=", path)
            .returning("id")
            .executeTakeFirst();
          if (!removed) throw notFound("The connection binding");
          await forgetHealth(trx, params.w, path);
          await audit({
            action: "connection.unbound",
            targetType: "connection",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.post(
      `${base}/connection-tests`,
      {
        config: { access: access.workspace("connection:write") },
        schema: {
          summary: "Try a bound connection",
          description:
            "One of the workspace's workers tries it: an http connection asks its base URL, " +
            "a mail server is connected to and signed in to, a connector of a bundle's own runs " +
            "its `test`. Follow the task it returns.",
          tags: ["bindings"],
          params: WorkspaceParams,
          body: Type.Object({ path: Type.String({ maxLength: 255 }) }),
          response: { 202: Task },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath({ "*": body.path });
        const bound = await db
          .selectFrom("connection_binding")
          .select("id")
          .where("workspace_id", "=", params.w)
          .where("path", "=", path)
          .executeTakeFirst();
        if (!bound) throw notFound(`A binding for ${path}`);
        const task = await testConnectionAs(kernel, (change) => ctx.mutate(change), {
          tenantId: params.t,
          workspaceId: params.w,
          path,
        });
        return reply.code(202).send(toTask(task));
      },
    );

    // ----- OAuth connections: authorized once by a member, refreshed here -----

    app.post(
      `${base}/connection-oauth`,
      {
        config: { access: access.workspace("connection:write") },
        schema: {
          summary: "Begin authorizing an OAuth connection",
          description:
            "For a member in a browser: send it to the `url` returned. The provider sends it " +
            "back to this instance, which keeps the tokens, and then on to `returnTo`. The " +
            "connection must be bound first, with its client's settings and secret.",
          tags: ["bindings"],
          params: WorkspaceParams,
          body: Type.Object({
            path: Type.String({ maxLength: 255 }),
            returnTo: Type.Optional(Type.String({ maxLength: 2000, pattern: "^/(?![/\\\\])" })),
          }),
          response: { 200: Type.Object({ url: Type.String(), callback: Type.String() }) },
        },
      },
      async ({ ctx, params, body }) => {
        const path = wildPath({ "*": body.path });
        const startedBy = ctx.memberId;
        if (body.returnTo !== undefined && ownPath(body.returnTo) === undefined) {
          throw badRequest("returnTo must be a path on this address, such as /t/acme/connections.");
        }
        const begun = await ctx.mutate(async (trx, audit) => {
          const started = await beginAuthorization(
            kernel,
            trx,
            { tenantId: params.t, workspaceId: params.w, path },
            { startedBy, returnTo: body.returnTo },
          );
          await audit({
            action: "connection.oauth_started",
            targetType: "connection",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
          });
          return started;
        });
        return { url: begun.url, callback: callbackAddress(kernel) };
      },
    );

    app.get(
      "/oauth/connections/callback",
      {
        // Anyone may arrive here; who they are is read, to check they began it.
        config: {
          access: access.custom(
            "Needs the sign-in of the member who began the connection, and the one-time `state` they were given. The answer is taken once.",
          ),
          rateLimit: { max: 60, timeWindow: "1 minute" },
        },
        schema: {
          summary: "Where an OAuth provider sends a member back",
          description:
            "For browsers. The answer is taken once, only from the member who began it, and " +
            "the code is exchanged for tokens. The browser is sent back to the console.",
          tags: ["bindings"],
          response: { 302: Type.Null() },
        },
      },
      async (request, reply) => {
        if ((await kernel.hosts.place(request)).kind !== "main") throw notFound("The page");
        const query = new URL(request.url, kernel.hosts.mainOrigin).searchParams;
        const back = (returnTo: string | null, said: Record<string, string>) => {
          // Read again, as it was when it was kept: only a path on this address is sent to.
          const target = new URL(ownPath(returnTo) ?? "/", kernel.hosts.mainOrigin);
          for (const [name, value] of Object.entries(said)) target.searchParams.set(name, value);
          return reply
            .code(302)
            .header("location", `${target.pathname}${target.search}`)
            .header("cache-control", "no-store")
            .send(null);
        };
        try {
          const done = await finishAuthorization(kernel, query, request.ctx.actor);
          return back(done.returnTo, { oauth: "connected", connection: done.connection.path });
        } catch (error) {
          if (!(error instanceof AuthorizationRefused)) {
            // A browser is sent back to the console with a word, never left on a page of JSON.
            request.log.warn({ err: error }, "an OAuth authorization failed");
            return back(null, {
              oauth_error: "The authorization could not be finished. Press Connect again.",
            });
          }
          request.log.info({ reason: error.message }, "an OAuth connection was not authorized");
          return back(error.returnTo, {
            oauth_error: error.message,
            ...(error.connection ? { connection: error.connection.path } : {}),
          });
        }
      },
    );

    app.get(
      `${base}/tasks/:id`,
      {
        config: { access: access.workspace("run:read") },
        schema: {
          summary: "A task a worker does for Volvel",
          description: "Work Volvel handed to a worker besides a run, and how it went.",
          tags: ["runs"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 200: Task },
        },
      },
      async ({ params }) => {
        const task = await db
          .selectFrom("task")
          .selectAll()
          .where("id", "=", params.id)
          .where("workspace_id", "=", params.w)
          .executeTakeFirst();
        if (!task) throw notFound("The task");
        return toTask(task as TaskRow);
      },
    );

    // ----- Variable values -----

    /** Every variable of a workspace, declared or only given a value. */
    const variablesOf = async (params: { w: string }) => {
      const definitions = await db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "variable")
        .execute();
      const values = await db
        .selectFrom("variable_value")
        .selectAll()
        .where("workspace_id", "=", params.w)
        .execute();
      // A variable made or changed in the console and not deployed yet is listed too, from its draft.
      const drafts = await db
        .selectFrom("resource_draft")
        .select(["path", "body", "deleted"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "variable")
        .execute();
      const fresh = drafts.filter(
        (draft) => !draft.deleted && !definitions.some((row) => row.path === draft.path),
      );
      // A variable the next promotion brings, which production gives a value before it arrives.
      const arrives = (await arrivingManifests(kernel, db, params.w)).filter(
        (one) =>
          one.kind === "variable" &&
          !definitions.some((row) => row.path === one.path) &&
          !drafts.some((row) => row.path === one.path),
      );
      const paths = [
        ...new Set([...definitions, ...values, ...fresh, ...arrives].map((row) => row.path)),
      ].sort();
      return {
        items: paths.map((path) => {
          const drafted = drafts.find((row) => row.path === path);
          const isNew = fresh.some((row) => row.path === path);
          const coming = arrives.find((row) => row.path === path);
          const definition = (
            isNew
              ? drafted?.body
              : (definitions.find((row) => row.path === path)?.body ?? coming?.body)
          ) as { description?: string; default?: string } | undefined;
          const draft: "new" | "changed" | "removed" | null = isNew
            ? "new"
            : drafted
              ? drafted.deleted
                ? "removed"
                : "changed"
              : null;
          return {
            draft,
            arrives: coming !== undefined,
            path,
            description: definition?.description ?? "",
            default: definition?.default ?? null,
            value: values.find((row) => row.path === path)?.value ?? null,
            updatedAt: isoOrNull(values.find((row) => row.path === path)?.updated_at ?? null),
          };
        }),
      };
    };

    app.get(
      `${base}/variable-values`,
      {
        config: { access: access.workspace("variable:read") },
        schema: {
          summary: "Variables in a workspace and their values",
          description: "Each variable the workspace declares, with the value set here.",
          tags: ["bindings"],
          params: WorkspaceParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  default: NullableString,
                  value: NullableString,
                  updatedAt: Type.Optional(NullableTime),
                  arrives: Type.Optional(
                    Type.Boolean({
                      description:
                        "Declared by a workspace linked to this one, and not deployed here yet: " +
                        "it arrives with the next promotion, and takes a value here before.",
                    }),
                  ),
                  draft: Type.Optional(
                    Type.Union(
                      [
                        Type.Literal("new"),
                        Type.Literal("changed"),
                        Type.Literal("removed"),
                        Type.Null(),
                      ],
                      {
                        description:
                          "A change made in the console that waits to be deployed. `new` is a " +
                          "variable that has never been deployed: a script cannot read it yet.",
                      },
                    ),
                  ),
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        return variablesOf(params);
      },
    );

    app.get(
      `${base}/variable-values/*`,
      {
        config: { access: access.workspace("variable:read") },
        schema: {
          summary: "One variable and its value",
          description: "The variable and the value set in this workspace.",
          tags: ["bindings"],
          params: WildParams,
          response: {
            200: Type.Object({
              path: Type.String(),
              description: Type.String(),
              default: NullableString,
              value: NullableString,
              updatedAt: Type.Optional(NullableTime),
            }),
          },
        },
      },
      async ({ params }) => {
        const path = wildPath(params);
        const found = (await variablesOf(params)).items.find((one) => one.path === path);
        if (!found) throw notFound(`The variable ${path}`);
        return found;
      },
    );

    app.put(
      `${base}/variable-values/*`,
      {
        config: { access: access.workspace("variable:write") },
        schema: {
          summary: "Set a variable's value in this workspace",
          description: "The value is checked against the variable's declared type. Audited.",
          tags: ["bindings"],
          params: WildParams,
          body: Type.Object({ value: Type.String({ maxLength: 65536 }) }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath(params);
        await ctx.mutate(async (trx, audit) => {
          await trx
            .insertInto("variable_value")
            .values({
              id: newId(),
              tenant_id: params.t,
              workspace_id: params.w,
              path,
              value: body.value,
              updated_at: new Date(),
            })
            .onConflict((oc) =>
              oc
                .columns(["workspace_id", "path"])
                .doUpdateSet({ value: body.value, updated_at: new Date() }),
            )
            .execute();
          await audit({
            action: "variable.set",
            targetType: "variable",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
            details: { value: body.value },
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.delete(
      `${base}/variable-values/*`,
      {
        config: { access: access.workspace("variable:write") },
        schema: {
          summary: "Clear a variable's value, so its default applies",
          description:
            "Takes away the value set in this workspace, so the variable's default applies. Audited.",
          tags: ["bindings"],
          params: WildParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const path = wildPath(params);
        await ctx.mutate(async (trx, audit) => {
          const removed = await trx
            .deleteFrom("variable_value")
            .where("workspace_id", "=", params.w)
            .where("path", "=", path)
            .returning("id")
            .executeTakeFirst();
          if (!removed) throw notFound("The variable value");
          await audit({
            action: "variable.cleared",
            targetType: "variable",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
          });
        });
        return reply.code(204).send(null);
      },
    );

    // ----- Workers -----

    app.get(
      "/tenants/:t/worker-credentials",
      {
        config: { access: access.tenant("worker:read") },
        schema: {
          summary: "Credentials for standalone workers",
          description:
            "The credentials made for workers that run outside the instance. A credential's value is shown once, when it is made, and is not in this list.",
          tags: ["workers"],
          params: TenantParams,
          response: { 200: listOf(WorkerCredential) },
        },
      },
      async ({ params }) => {
        const rows = await db
          .selectFrom("worker_credential")
          .selectAll()
          .where("tenant_id", "=", params.t)
          .where("managed", "=", false)
          .orderBy("id", "desc")
          .execute();
        return { items: rows.map(toCredential) };
      },
    );

    app.post(
      "/tenants/:t/worker-credentials",
      {
        config: { access: access.tenant("worker:write") },
        schema: {
          summary: "Create a credential for a standalone worker",
          description:
            "The worker can run this tenant's code, or only one workspace's when `workspaceId` is given.",
          tags: ["workers"],
          params: TenantParams,
          body: Type.Object({
            name: Name,
            workspaceId: Type.Optional(Id),
            pool: Type.Optional(
              Type.String({
                pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
                maxLength: 40,
                description:
                  "The pool this worker serves. It then runs only scripts that name this pool, " +
                  "and no others. Without it, the worker runs scripts that name no pool.",
              }),
            ),
          }),
          response: {
            201: Type.Object({
              ...WorkerCredential.properties,
              token: Type.String({
                description: "The credential itself. Shown only in this response.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, body }, reply) => {
        if (body.pool) assertPoolNameFree(body.pool);
        const created = await ctx.mutate(async (trx, audit) => {
          if (body.workspaceId) {
            const workspace = await trx
              .selectFrom("workspace")
              .select("id")
              .where("id", "=", body.workspaceId)
              .where("tenant_id", "=", params.t)
              .executeTakeFirst();
            if (!workspace) throw badRequest("The workspace is not in this tenant.");
          }
          // A credential for a pool not made yet makes it, so every pool served is a record.
          if (body.pool)
            await trx
              .insertInto("worker_pool")
              .values({ id: newId(), tenant_id: params.t, name: body.pool })
              .onConflict((c) => c.columns(["tenant_id", "name"]).doNothing())
              .execute();
          const credential = await createWorkerCredential(trx, {
            tenantId: params.t,
            workspaceId: body.workspaceId ?? null,
            name: body.name,
            pool: body.pool ?? null,
          });
          await audit({
            action: "worker_credential.created",
            targetType: "worker_credential",
            targetId: credential.row.id,
            tenantId: params.t,
            workspaceId: body.workspaceId ?? null,
            details: { name: body.name },
          });
          return credential;
        });
        return reply.code(201).send({ ...toCredential(created.row), token: created.token });
      },
    );

    app.delete(
      "/tenants/:t/worker-credentials/:id",
      {
        config: { access: access.tenant("worker:write") },
        schema: {
          summary: "Revoke a worker credential",
          description: "A worker that holds it is refused from then on. Audited.",
          tags: ["workers"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          const revoked = await trx
            .updateTable("worker_credential")
            .set({ revoked_at: new Date() })
            .where("id", "=", params.id)
            .where("tenant_id", "=", params.t)
            .where("revoked_at", "is", null)
            .returning("id")
            .executeTakeFirst();
          if (!revoked) throw notFound("The worker credential");
          await audit({
            action: "worker_credential.revoked",
            targetType: "worker_credential",
            targetId: params.id,
            tenantId: params.t,
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.get(
      "/tenants/:t/workers",
      {
        config: { access: access.tenant("worker:read") },
        schema: {
          summary: "Workers heard from recently",
          description:
            "The workers that asked for work or reported lately, with when each was last heard from.",
          tags: ["workers"],
          params: TenantParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  id: Id,
                  credentialName: Type.String(),
                  managed: Type.Boolean(),
                  version: NullableString,
                  outdated: Type.Boolean({
                    description:
                      "Older than the protocol this control plane speaks: it takes no tasks. Update it.",
                  }),
                  connectors: Type.Array(Type.String(), {
                    description:
                      "The databases it reads data sources of: `postgres`, `mysql`, `sqlserver` " +
                      "(decision 0023 §9). Only `postgres` for a worker that said nothing.",
                  }),
                  connectorsSaid: Type.Boolean({
                    description:
                      "Whether it said which it reads. A worker older than 0.12 says nothing, and is " +
                      "given only Postgres sources to read.",
                  }),
                  startedAt: Time,
                  lastSeenAt: Time,
                  running: Type.Array(
                    Type.Object({
                      runId: Id,
                      workspaceId: Id,
                      script: Type.String(),
                      startedAt: NullableTime,
                    }),
                    { description: "The runs it holds now." },
                  ),
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const holding = await db
          .selectFrom("run")
          .select(["id", "workspace_id", "script_path", "started_at", "worker_id"])
          .where("tenant_id", "=", params.t)
          .where("status", "=", "running")
          .where("worker_id", "is not", null)
          .orderBy("started_at")
          .execute();
        const rows = await db
          .selectFrom("worker")
          .innerJoin("worker_credential", "worker_credential.id", "worker.credential_id")
          .select([
            "worker.id",
            "worker.version",
            "worker.connectors",
            "worker.started_at",
            "worker.last_seen_at",
            "worker_credential.name",
            "worker_credential.managed",
          ])
          .where("worker.tenant_id", "=", params.t)
          .where("worker.last_seen_at", ">", new Date(Date.now() - WORKER_STALE_SECONDS * 1000))
          .orderBy("worker.started_at", "desc")
          .execute();
        return {
          items: rows.map((row) => ({
            id: row.id,
            credentialName: row.name,
            managed: row.managed,
            version: row.version,
            outdated: olderThan(row.version, oldestCurrentWorker(kernel.version)),
            connectors: [...readsOf(row.connectors)],
            connectorsSaid: row.connectors !== null,
            startedAt: iso(row.started_at),
            lastSeenAt: iso(row.last_seen_at),
            running: holding
              .filter((run) => run.worker_id === row.id)
              .map((run) => ({
                runId: run.id,
                workspaceId: run.workspace_id,
                script: run.script_path,
                startedAt: isoOrNull(run.started_at),
              })),
          })),
        };
      },
    );

    app.get(
      "/tenants/:t/queue",
      {
        config: { access: access.tenant("worker:read") },
        schema: {
          summary: "What waits for a worker, by workspace and pool",
          description:
            "Runs due now, runs set for later, how long the oldest due one has waited, and " +
            "how many are running, for each workspace and pool with any; and the tasks waiting.",
          tags: ["workers"],
          params: TenantParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  workspaceId: Id,
                  workspace: Type.String(),
                  pool: NullableString,
                  due: Type.Integer(),
                  later: Type.Integer(),
                  running: Type.Integer(),
                  oldestSeconds: Type.Union([Type.Integer(), Type.Null()]),
                }),
              ),
              tasks: Type.Array(
                Type.Object({
                  workspaceId: Id,
                  kind: Type.String(),
                  pool: NullableString,
                  connector: Type.Union([Type.String(), Type.Null()], {
                    description:
                      "The connector of the data source the tasks read: only a worker that reads " +
                      "it takes them (decision 0023 §9). Null for tasks that read no source.",
                  }),
                  waiting: Type.Integer(),
                  noReader: Type.Union([Type.String(), Type.Null()], {
                    description:
                      "Said when workers of the pool are online and none reads the connector.",
                  }),
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const rows = await sql<{
          workspace_id: string;
          slug: string;
          pool: string | null;
          due: string;
          later: string;
          running: string;
          oldest: string | null;
        }>`
          select r.workspace_id, w.slug, r.pool,
            count(*) filter (where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now()) as due,
            count(*) filter (where r.status = 'queued' and r.scheduled_for > now()) as later,
            count(*) filter (where r.status = 'running') as running,
            extract(epoch from now() - min(coalesce(r.scheduled_for, r.created_at))
              filter (where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now())) as oldest
          from run r join workspace w on w.id = r.workspace_id
          where r.tenant_id = ${params.t} and r.status in ('queued', 'running')
          group by r.workspace_id, w.slug, r.pool
          order by due desc, w.slug
        `.execute(db);
        const tasks = await sql<{
          workspace_id: string;
          kind: TaskRow["kind"];
          pool: string | null;
          connector: string | null;
          n: string;
        }>`
          select workspace_id, kind, pool, connector, count(*) as n from task
          where tenant_id = ${params.t} and status = 'queued'
          group by workspace_id, kind, pool, connector
          order by workspace_id, kind, pool, connector
        `.execute(db);
        const noReaders = await Promise.all(
          tasks.rows.map(
            async (row) =>
              (await noReaderFor(db, {
                tenant_id: params.t,
                workspace_id: row.workspace_id,
                pool: row.pool,
                connector: row.connector,
                kind: row.kind,
              })) ?? null,
          ),
        );
        return {
          items: rows.rows.map((row) => ({
            workspaceId: row.workspace_id,
            workspace: row.slug,
            pool: row.pool,
            due: Number(row.due),
            later: Number(row.later),
            running: Number(row.running),
            oldestSeconds: row.oldest === null ? null : Math.max(0, Math.round(Number(row.oldest))),
          })),
          tasks: tasks.rows.map((row, index) => ({
            workspaceId: row.workspace_id,
            kind: row.kind,
            pool: row.pool,
            connector: row.connector,
            waiting: Number(row.n),
            noReader: noReaders[index] ?? null,
          })),
        };
      },
    );

    // ----- Webhooks -----

    // A webhook's body is taken as it was sent, whatever its type: a signature is over
    // those exact bytes. Only this address is read this way.
    await app.register(async (plain) => {
      const hooks = plain.withTypeProvider<TypeBoxTypeProvider>();
      hooks.removeAllContentTypeParsers();
      hooks.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) =>
        done(null, body),
      );
      hooks.post(
        "/hooks/:token",
        {
          config: {
            access: access.publicWith(
              "Needs the webhook's token, which is in the address. Whoever holds the token may call it.",
            ),
            rateLimit: { max: 120, timeWindow: "1 minute" },
            anyQuery: true,
          },
          schema: {
            summary: "Start a run from a webhook",
            description:
              "The token in the address is the credential. The body may be JSON, a form " +
              "(`application/x-www-form-urlencoded`) or text, and becomes the script's input. " +
              "A trigger whose `input` is `request` is given the headers, the query, the method " +
              "and the raw body as well. A trigger with `verify` checks the request's signature " +
              "first and answers 401 when it does not match. Send an `idempotency-key` header " +
              "to make a repeated delivery harmless. A flow whose webhook trigger says " +
              "`respond: flow` answers the request itself, with a respond step: the request is " +
              "held open for up to 25 seconds, and answered 202 if the flow has said nothing by " +
              "then. Such an answer carries the flow run's ID in `x-flow-run`.",
            tags: ["runs"],
            consumes: ["application/json", "application/x-www-form-urlencoded", "text/plain"],
            // Read as bytes, as sent: the schema says only that a body is taken.
            body: Type.Unknown(),
            params: Type.Object({ token: Type.String({ maxLength: 200 }) }),
            response: { 202: Type.Object({ runId: Id }) },
          },
        },
        async ({ params, body, headers, query, method, raw }, reply) => {
          const key = headers["idempotency-key"];
          const flat: Record<string, string> = {};
          for (const [name, value] of Object.entries(headers)) {
            if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(", ") : value;
          }
          const outcome = await fireWebhook(
            kernel,
            params.token,
            {
              method,
              headers: flat,
              query: Object.fromEntries(
                Object.entries(query as Record<string, unknown>).map(([name, value]) => [
                  name,
                  String(value),
                ]),
              ),
              raw: Buffer.isBuffer(body) ? body : Buffer.alloc(0),
            },
            typeof key === "string" && key.length > 0 && key.length <= 200 ? key : undefined,
          );
          if (!outcome) throw notFound("The webhook");
          if ("refused" in outcome) {
            if (outcome.refused === "paused") {
              // A sender that retries will get through once what holds it is resumed.
              if (outcome.heldBy === "workspace") {
                throw new HttpError(
                  503,
                  "workspace_paused",
                  "This workspace's triggers are paused, so the webhook started nothing. Try again later.",
                );
              }
              throw new HttpError(
                503,
                "trigger_paused",
                outcome.heldBy === "instance"
                  ? "Every trigger in this instance is paused, so the webhook started nothing. Try again later."
                  : "This webhook is paused, so it started nothing. Try again later.",
              );
            }
            if (outcome.refused === "signature") {
              throw new HttpError(
                401,
                "signature_invalid",
                outcome.problem ?? "The signature does not match.",
              );
            }
            throw badRequest(outcome.problem ?? "The request could not be read.");
          }
          if ("awaits" in outcome && outcome.awaits) {
            const answer = await awaitResponse(
              kernel,
              outcome.started.id,
              () => raw.socket.destroyed,
            );
            if (answer) {
              const text = typeof answer.body === "string";
              // The answer is a tenant's, sent from the platform's address: a browser must never run it.
              return (reply as unknown as FastifyReply)
                .code(answer.status)
                .headers({
                  "content-type": text ? "text/plain; charset=utf-8" : "application/json",
                  // Only the headers a flow may set, whenever its answer was kept.
                  ...Object.fromEntries(
                    Object.entries(answer.headers).filter(([name]) =>
                      responseHeaderAllowed(name, answer.status),
                    ),
                  ),
                  "content-security-policy": "default-src 'none'; sandbox",
                  "x-content-type-options": "nosniff",
                  "x-flow-run": outcome.started.id,
                })
                .send(text ? answer.body : JSON.stringify(answer.body ?? null));
            }
          }
          return reply.code(202).send({ runId: outcome.started.id });
        },
      );
    });

    // ----- Operator health -----

    /** Every series the instance has, as Prometheus reads them. */
    const metricsText = async (): Promise<string> => {
      const runs = await sql<{ status: string; n: string }>`
      select status, count(*) as n from run where status in ('queued', 'running') group by status
    `.execute(db);
      const oldest = await sql<{ seconds: string | null }>`
      select extract(epoch from now() - min(coalesce(scheduled_for, created_at))) as seconds
      from run where status = 'queued' and coalesce(scheduled_for, created_at) <= now()
    `.execute(db);
      const workers = await sql<{ managed: boolean; n: string }>`
      select c.managed, count(*) as n from worker w
      join worker_credential c on c.id = w.credential_id
      where w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
      group by c.managed
    `.execute(db);
      const count = (status: string) =>
        Number(runs.rows.find((row) => row.status === status)?.n ?? 0);
      const workerCount = (managed: boolean) =>
        Number(workers.rows.find((row) => row.managed === managed)?.n ?? 0);
      const lines = [
        ...metricHeader(METRICS.runsQueued),
        `${METRICS.runsQueued.name} ${count("queued")}`,
        ...metricHeader(METRICS.runsRunning),
        `${METRICS.runsRunning.name} ${count("running")}`,
        ...metricHeader(METRICS.queueOldest),
        `${METRICS.queueOldest.name} ${Math.max(0, Math.round(Number(oldest.rows[0]?.seconds ?? 0)))}`,
        ...metricHeader(METRICS.workers),
        `${METRICS.workers.name}{kind="managed"} ${workerCount(true)}`,
        `${METRICS.workers.name}{kind="standalone"} ${workerCount(false)}`,
      ];

      // Where the work waits, by workspace and pool: from the database, so every replica agrees.
      const byPlace = kernel.config.metricsWorkspaceLabels;
      const waiting = await sql<{
        tenant: string;
        workspace: string;
        pool: string | null;
        n: string;
        oldest: string | null;
      }>`
      select t.slug as tenant, w.slug as workspace, r.pool, count(*) as n,
        extract(epoch from now() - min(coalesce(r.scheduled_for, r.created_at))) as oldest
      from run r
      join workspace w on w.id = r.workspace_id
      join tenant t on t.id = r.tenant_id
      where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now()
      group by t.slug, w.slug, r.pool
    `.execute(db);
      if (byPlace) {
        lines.push(
          ...metricHeader(METRICS.workspaceRunsQueued),
          ...waiting.rows.map(
            (row) =>
              `${METRICS.workspaceRunsQueued.name}${labelText({ tenant: row.tenant, workspace: row.workspace, pool: row.pool ?? "default" })} ${Number(row.n)}`,
          ),
          ...metricHeader(METRICS.workspaceQueueOldest),
        );
        const oldestBy = new Map<string, { tenant: string; workspace: string; seconds: number }>();
        for (const row of waiting.rows) {
          const key = `${row.tenant}/${row.workspace}`;
          const seconds = Math.max(0, Math.round(Number(row.oldest ?? 0)));
          if ((oldestBy.get(key)?.seconds ?? -1) < seconds) {
            oldestBy.set(key, { tenant: row.tenant, workspace: row.workspace, seconds });
          }
        }
        for (const one of oldestBy.values()) {
          lines.push(
            `${METRICS.workspaceQueueOldest.name}${labelText({ tenant: one.tenant, workspace: one.workspace })} ${one.seconds}`,
          );
        }
      }
      const flows = await sql<{ state: string; n: string }>`
      select ${flowStateSql("f")} as state, count(*) as n from flow_run f
      where f.status = 'running' group by 1
    `.execute(db);
      lines.push(
        ...metricHeader(METRICS.flowRuns),
        ...flows.rows.map(
          (row) => `${METRICS.flowRuns.name}${labelText({ state: row.state })} ${Number(row.n)}`,
        ),
      );
      const tasks = await sql<{ kind: string; n: string }>`
      select kind, count(*) as n from task where status = 'queued' group by kind
    `.execute(db);
      lines.push(
        ...metricHeader(METRICS.tasksQueued),
        ...tasks.rows.map(
          (row) => `${METRICS.tasksQueued.name}${labelText({ kind: row.kind })} ${Number(row.n)}`,
        ),
      );
      // What each machine that shares its slots is running: the gauge to set an alert on
      // beside the slots the operator gave it.
      const machines = await sql<{ machine: string; n: number }>`
      select w.machine, count(*)::int as n
      from (
        select worker_id from run where status = 'running'
        union all
        select worker_id from task where status = 'running'
      ) busy
      join worker w on w.id = busy.worker_id
      where w.machine is not null
      group by w.machine
    `.execute(db);
      lines.push(
        ...metricHeader(METRICS.machineRunning),
        ...machines.rows.map(
          (row) => `${METRICS.machineRunning.name}${labelText({ machine: row.machine })} ${row.n}`,
        ),
      );
      const pools = await kernel.data.poolStats();
      lines.push(
        ...metricHeader(METRICS.dbPool),
        ...Object.entries(pools).flatMap(([pool, stats]) =>
          (["total", "idle", "waiting"] as const).map(
            (state) => `${METRICS.dbPool.name}${labelText({ pool, state })} ${stats[state]}`,
          ),
        ),
      );
      const size = await sql<{ bytes: string }>`
      select pg_database_size(current_database()) as bytes
    `.execute(db);
      const readOnly = await kernel.readOnly().catch(() => false);
      lines.push(
        ...metricHeader(METRICS.databaseSize),
        `${METRICS.databaseSize.name} ${Number(size.rows[0]?.bytes ?? 0)}`,
        ...metricHeader(METRICS.databaseReadOnly),
        `${METRICS.databaseReadOnly.name} ${readOnly ? 1 : 0}`,
      );
      const memory = procProbe.memory();
      if (memory) {
        lines.push(
          ...metricHeader(METRICS.memoryAvailable),
          `${METRICS.memoryAvailable.name} ${Math.round(memory.availableMb * 1024 * 1024)}`,
          ...metricHeader(METRICS.memoryTotal),
          `${METRICS.memoryTotal.name} ${Math.round(memory.totalMb * 1024 * 1024)}`,
        );
      }

      // What this replica counted, with workspaces named by their slugs.
      const ids = [...kernel.metrics.workspaceIds()];
      const names = new Map(
        (ids.length === 0
          ? []
          : await db
              .selectFrom("workspace")
              .innerJoin("tenant", "tenant.id", "workspace.tenant_id")
              .select(["workspace.id", "workspace.slug", "tenant.slug as tenant"])
              .where("workspace.id", "in", ids)
              .execute()
        ).map((row) => [row.id, { tenant: row.tenant, workspace: row.slug }]),
      );
      const counted = kernel.metrics.render((labels) => {
        const { workspace, ...rest } = labels;
        if (workspace === undefined) return labels;
        if (!byPlace) return rest;
        const named = names.get(workspace);
        // Where it was first, then what it was.
        return named ? { ...named, ...rest } : { tenant: "gone", workspace: "gone", ...rest };
      });
      return `${lines.join("\n")}\n${counted}`;
    };
    // The same series, sent by OTLP when the operator named somewhere to send them.
    kernel.telemetry.startMetrics(metricsText);

    app.get(
      "/metrics",
      {
        // Read by a member who holds `instance:read`, or by a scraper that presents the
        // instance's metrics token: the handler checks which.
        config: {
          access: access.publicWith(
            "Needs `instance:read` for a member or key, or the instance's metrics token as a bearer token for a scraper.",
          ),
          traced: false,
        },
        schema: {
          summary: "Instance metrics in Prometheus text format",
          description:
            "For a member or an API key that holds `instance:read`, or for a scraper that " +
            "sends `Authorization: Bearer <METRICS_TOKEN>`, the token the operator set in " +
            "the instance's environment. A scraper then needs no member.",
          tags: ["instance"],
          response: { 200: Type.String() },
        },
      },
      async (request, reply) => {
        const token = kernel.config.metricsToken;
        const sent = /^Bearer (.+)$/i.exec(request.headers.authorization ?? "")?.[1];
        const scraper =
          token !== undefined &&
          sent !== undefined &&
          sent.length === token.length &&
          timingSafeEqual(Buffer.from(sent), Buffer.from(token));
        if (!scraper) {
          const principal = await resolvePrincipal(kernel, request);
          await new RequestContext(kernel, principal, request).authorize("instance:read", {});
        }
        return reply.type("text/plain; version=0.0.4").send(await metricsText());
      },
    );
  };
}
