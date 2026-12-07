/**
 * Binding a data source in a workspace, and checking it, as the person who asked: the one path the
 * route (`PUT /data-source-bindings/*`, `POST /data-source-checks/*`) and the assistant's card
 * (#379) both take, so the audit entry and what is forgotten are the same (POLISH-013).
 */

import { type SourceConnectorName, sourceUser } from "@volvel/manifest";
import type { Audit, Trx } from "../audit.js";
import type { Kernel } from "../kernel.js";
import { checkSource, forgetHealth } from "./health.js";
import { bindSource, closeSource, type SourceConfig } from "./sources.js";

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
): Promise<{ created: boolean; passwordChanged: boolean }> {
  const done = await mutate(async (trx, audit) => {
    const { created, credentialDropped } = await bindSource(
      kernel,
      trx,
      at,
      config,
      password,
      connector,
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
        passwordChanged,
      },
    });
    const row = await trx
      .selectFrom("data_source_binding")
      .select("id")
      .where("workspace_id", "=", at.workspaceId)
      .where("path", "=", at.path)
      .executeTakeFirstOrThrow();
    // What a check found says nothing about the address or password it did not try.
    await forgetHealth(trx, at.workspaceId, at.path, "data_source");
    return { created, passwordChanged, bindingId: row.id };
  });
  await closeSource(done.bindingId);
  return { created: done.created, passwordChanged: done.passwordChanged };
}

/** Reaches the bound source now, keeps how it went, and audits that it was checked. */
export async function checkSourceAs(kernel: Kernel, mutate: Mutate, at: SourceAt) {
  const result = await checkSource(kernel, at.tenantId, at.workspaceId, at.path);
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
