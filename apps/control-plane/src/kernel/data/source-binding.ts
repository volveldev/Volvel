/**
 * Binding a data source in a workspace, and checking it, as the person who asked: the one path the
 * route (`PUT /data-source-bindings/*`, `POST /data-source-checks/*`) and the assistant's card
 * (#379) both take, so the audit entry and what is forgotten are the same (POLISH-013).
 */

import { type SourceConnectorName, sourceUser } from "@volvel/manifest";
import type { Audit, Trx } from "../audit.js";
import type { Kernel } from "../kernel.js";
import { checkSource, forgetHealth } from "./health.js";
import { checkThroughWorker, queueSchemaRead, reachedByWorkers } from "./source-reach.js";
import { bindSource, closeSource, type SourceConfig, type SourceReach } from "./sources.js";

export interface SourceAt {
  tenantId: string;
  workspaceId: string;
  path: string;
}

type Mutate = <T>(change: (trx: Trx, audit: Audit) => Promise<T>) => Promise<T>;

/**
 * Binds the source to `config`, with `password` (left out keeps the stored one where it still
 * points the same way; null removes it), audits where it points and never the password, and
 * forgets what the last check found.
 */
export async function bindSourceAs(
  kernel: Kernel,
  mutate: Mutate,
  at: SourceAt,
  config: SourceConfig,
  password: string | null | undefined,
  connector: SourceConnectorName = "postgres",
  /** Who reaches it and the pool that reads it here (decision 0024): left out, as stored. */
  reaching: {
    reach?: SourceReach | undefined;
    pool?: string | null | undefined;
    /** The member who changed it, whose read of its tables it asks for (decision 0026). */
    askedBy?: string | null | undefined;
  } = {},
): Promise<{
  created: boolean;
  passwordChanged: boolean;
  reach: SourceReach;
  pool: string | null;
  /** The whole schema's read queued for a worker, when it was just turned to be reached by workers. */
  readQueued: boolean;
}> {
  const done = await mutate(async (trx, audit) => {
    const { created, credentialDropped, reachChanged } = await bindSource(
      kernel,
      trx,
      at,
      config,
      password,
      connector,
      reaching,
    );
    const passwordChanged = password !== undefined || credentialDropped;
    await audit({
      action: created ? "data_source.bound" : "data_source.rebound",
      targetType: "data_source",
      targetId: at.path,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      // Where it points is recorded. The password never is.
      details: {
        // Postgres's entry is as it was before other kinds of database could be bound.
        ...(connector === "postgres" ? {} : { connector }),
        host: config.host,
        database: config.database,
        user: sourceUser(config),
        // How a SQL Server is signed in to (decision 0025): never with what.
        ...("signIn" in config ? { signIn: config.signIn.kind } : {}),
        passwordChanged,
        // Who reaches it, said when it changed or is not the instance (decision 0024).
        ...(reaching.reach === "workers" || reachChanged
          ? { reach: reaching.reach ?? "instance", pool: reaching.pool ?? null }
          : {}),
      },
    });
    const row = await trx
      .selectFrom("data_source_binding")
      .select(["id", "reach", "pool"])
      .where("workspace_id", "=", at.workspaceId)
      .where("path", "=", at.path)
      .executeTakeFirstOrThrow();
    // What a check found says nothing about the address or password it did not try, nor about
    // the way it is reached now (decision 0024 §1).
    await forgetHealth(trx, at.workspaceId, at.path, "data_source");
    // Turned to be reached by workers: its tables are read the way it is reached now. What was
    // read of them before is kept meanwhile: it describes the database, not the way to it.
    const readQueued = reachChanged && row.reach === "workers";
    if (readQueued) await queueSchemaRead(trx, at, at.path, reaching.askedBy);
    return {
      created,
      passwordChanged,
      bindingId: row.id,
      reach: row.reach,
      pool: row.pool,
      readQueued,
    };
  });
  // Its pool on the control plane is closed, whatever changed: a source turned to be reached by
  // workers is never opened here again.
  await closeSource(done.bindingId);
  return {
    created: done.created,
    passwordChanged: done.passwordChanged,
    reach: done.reach,
    pool: done.pool,
    readQueued: done.readQueued,
  };
}

/** Reaches the bound source now, keeps how it went, and audits that it was checked. */
export async function checkSourceAs(
  kernel: Kernel,
  mutate: Mutate,
  at: SourceAt,
  options: { gone?: () => boolean } = {},
) {
  // A source only workers reach is checked by a worker of its pool, and the route waits for it
  // (decision 0024 §7). With none online it is said at once, and nothing is audited as checked.
  const result = (await reachedByWorkers(kernel.db, at, at.path))
    ? await checkThroughWorker(kernel, at, at.path, options)
    : await checkSource(kernel, at.tenantId, at.workspaceId, at.path);
  await mutate(async (_trx, audit) =>
    audit({
      action: "data_source.checked",
      targetType: "data_source",
      targetId: null,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      details: { path: at.path, ok: result.ok },
    }),
  );
  return result;
}
