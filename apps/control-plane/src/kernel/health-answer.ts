import { type TSchema, Type } from "typebox";

/**
 * What a tenant's health and the instance's answer (#30), as schemas: the routes' responses in
 * `routes/figures.ts`, and the output of the assistant's `get_health` tool.
 */

const Status = Type.Union([Type.Literal("ok"), Type.Literal("waiting"), Type.Literal("failing")], {
  description:
    "`ok`: nothing needs doing. `waiting`: runs wait longer than they should, or cannot be taken. `failing`: runs fail, or something the instance needs is down.",
});
const Reasons = Type.Array(Type.String(), {
  description: "What is wrong, in sentences that say what to do. Empty when the status is ok.",
});
const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);

/** What a tenant's health answers. Also the output of the `get_health` tool. */
export const TenantHealthAnswer = Type.Object({
  status: Status,
  reasons: Reasons,
  at: Type.String({ format: "date-time" }),
  now: Type.Object({
    due: Type.Integer({ description: "Runs due now and not yet taken." }),
    running: Type.Integer(),
    oldestSeconds: Nullable(
      Type.Integer({ description: "How long the oldest due run has waited." }),
    ),
    dueWithoutWorker: Type.Integer({
      description:
        "Due runs that no connected worker of the tenant could take, by pool and workspace.",
    }),
    workers: Type.Object({
      connected: Type.Integer({ description: "Workers heard from in the last 90 seconds." }),
      managed: Type.Integer(),
      managedWorkersOn: Type.Boolean({
        description:
          "Whether the instance starts workers itself, so none connected yet is normal for a moment.",
      }),
    }),
  }),
  recent: Type.Object({
    minutes: Type.Integer({ description: "How far back `recent` looks." }),
    ended: Type.Integer({ description: "Runs that ended." }),
    failedShare: Nullable(
      Type.Number({ description: "The share of them that did not succeed, 0 to 1." }),
    ),
    averageWaitMs: Nullable(
      Type.Number({ description: "How long runs waited before they started, on average." }),
    ),
    waited: Type.Object({
      noSlot: Type.Integer(),
      fairShare: Type.Integer(),
      memory: Type.Integer(),
      workspaceLimit: Type.Integer(),
      mostDueWithNoWorker: Type.Integer(),
    }),
    refused: Type.Integer({ description: "Requests and webhook calls refused." }),
  }),
});

export const InstanceHealthAnswer = Type.Object({
  status: Status,
  reasons: Reasons,
  at: Type.String({ format: "date-time" }),
  database: Type.Object({
    ok: Type.Boolean(),
    error: Type.Optional(Type.String()),
    readOnly: Type.Optional(Type.Boolean()),
    latencyMs: Type.Optional(Type.Integer()),
  }),
  objectStore: Type.Object({ ok: Type.Boolean(), error: Type.Optional(Type.String()) }),
  migrations: Type.Object({
    level: Nullable(
      Type.Integer({
        description:
          "The highest migration applied. A replica migrates the database when it starts and refuses to serve one newer than its code, so a serving replica is at the level its code expects.",
      }),
    ),
  }),
  workers: Type.Object({
    connected: Type.Integer(),
    managed: Type.Integer(),
    standalone: Type.Integer(),
    managedWorkersOn: Type.Boolean(),
  }),
  runs: Type.Object({
    due: Type.Integer(),
    running: Type.Integer(),
    oldestSeconds: Nullable(Type.Integer()),
  }),
  lateSteps: Type.Array(
    Type.Object({
      step: Type.String(),
      at: Type.String({ format: "date-time" }),
      count: Type.Integer(),
      limitMs: Type.Integer(),
    }),
    { description: "Background steps that ran past their limit in this replica lately." },
  ),
  tenants: Type.Array(
    Type.Object({
      id: Type.String(),
      slug: Type.String(),
      name: Type.String(),
      status: Status,
      reasons: Reasons,
    }),
    { description: "The tenants whose status is not ok." },
  ),
  tenantsNotWell: Type.Integer(),
});
