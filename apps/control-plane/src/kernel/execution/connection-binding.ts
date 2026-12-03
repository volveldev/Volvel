/**
 * A connection's binding as the person who asked: which connector declares it and the schema its
 * settings must fit, binding it, and testing it. The one path the routes
 * (`PUT /connection-bindings/*`, `POST /connection-tests`) and the assistant's card (#379) take,
 * so the checks and the audit entries are the same (POLISH-013).
 */
import type { Audit, Db, Trx } from "../audit.js";
import { forgetHealth } from "../data/health.js";
import { HttpError } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { arrivingManifests } from "./arriving.js";
import { bindConnection } from "./bindings.js";
import { loadBundle } from "./bundles.js";
import { BUILTIN_CONFIG_SCHEMAS, connectorSchema } from "./connectors.js";
import { poolOfConnection, queueTask, type TaskRow } from "./tasks.js";

export interface ConnectionAt {
  tenantId: string;
  workspaceId: string;
  path: string;
}

type Mutate = <T>(change: (trx: Trx, audit: Audit) => Promise<T>) => Promise<T>;

/**
 * The manifests of the workspace's uploaded bundles, newest first, deployed or not, read one at a
 * time: a caller stops reading when it has what it wanted. A connection bound long ago still
 * finds its declaration, though many bundles were uploaded since.
 */
export async function* uploadedManifests(kernel: Kernel, workspaceId: string) {
  const uploaded = await kernel.db
    .selectFrom("bundle")
    .select(["id", "storage_key"])
    .where("workspace_id", "=", workspaceId)
    .orderBy("id", "desc")
    .limit(200)
    .execute();
  for (const stored of uploaded) yield (await loadBundle(kernel, stored)).manifests;
}

/**
 * Which connector a connection (or a group) is declared with, and the connector resources there
 * are: as deployed, then as drafted, then as the next promotion brings it, then in any bundle
 * uploaded. Undefined when nothing declares it.
 */
export async function connectionDeclaration(
  kernel: Kernel,
  workspaceId: string,
  kind: "connection" | "connection_group",
  path: string,
) {
  const db = kernel.db as Db;
  const named = (body: unknown) => (body as { connector?: string } | undefined)?.connector;
  const [deployed, drafted] = await Promise.all([
    db
      .selectFrom("resource")
      .select(["kind", "path", "body"])
      .where("workspace_id", "=", workspaceId)
      .where("kind", "in", [kind, "connector"])
      .execute(),
    db
      .selectFrom("resource_draft")
      .select(["kind", "path", "body"])
      .where("workspace_id", "=", workspaceId)
      .where("kind", "in", [kind, "connector"])
      .where("deleted", "=", false)
      .execute(),
  ]);
  const from = (rows: { kind: string; path: string; body: unknown }[]) => {
    const name = named(rows.find((row) => row.kind === kind && row.path === path)?.body);
    return name === undefined
      ? undefined
      : { name, connectors: rows.filter((row) => row.kind === "connector") };
  };
  let found = from(deployed) ?? from([...drafted, ...deployed]);
  if (!found) {
    // What the next promotion brings: production is set up for it before it arrives.
    const arriving = await arrivingManifests(kernel, db, workspaceId);
    found = from([...arriving, ...deployed]);
  }
  if (!found) {
    for await (const manifests of uploadedManifests(kernel, workspaceId)) {
      found = from(manifests);
      if (found) break;
    }
  }
  return found;
}

/**
 * The JSON Schema a connection's settings must fit: its connector's, or `http`'s when nothing
 * declares it yet. Refused with `connector_missing` when its connector is not in the workspace.
 */
export async function connectionConfigSchema(
  kernel: Kernel,
  workspaceId: string,
  kind: "connection" | "connection_group",
  path: string,
  found?: Awaited<ReturnType<typeof connectionDeclaration>>,
): Promise<object> {
  const declared = found ?? (await connectionDeclaration(kernel, workspaceId, kind, path));
  if (!declared) return BUILTIN_CONFIG_SCHEMAS.http as object;
  const schema = connectorSchema(declared.name, declared.connectors);
  if (!schema) {
    throw new HttpError(
      409,
      "connector_missing",
      `This uses the connector "${declared.name}", which is not in this workspace.`,
    );
  }
  return schema;
}

/**
 * Binds the connection to `config`, with `credential` (left out keeps the stored one; null removes
 * it), audits where it points and never the credential, and forgets what the last Test found when
 * anything changed. `config` is checked against its schema by the caller.
 */
export async function bindConnectionAs(
  kernel: Kernel,
  mutate: Mutate,
  at: ConnectionAt,
  config: Record<string, unknown>,
  credential: string | null | undefined,
  connector: string | undefined,
): Promise<{ created: boolean }> {
  return mutate(async (trx, audit) => {
    const { created, changed } = await bindConnection(
      kernel,
      trx,
      at,
      config,
      credential,
      connector,
    );
    // What a Test found says nothing about settings it did not try.
    if (changed) await forgetHealth(trx, at.workspaceId, at.path);
    await audit({
      action: created ? "connection.bound" : "connection.rebound",
      targetType: "connection",
      targetId: at.path,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      // Where it points is recorded, when the connector has such a thing. The credential never is.
      details: {
        ...(typeof config.baseUrl === "string" ? { baseUrl: config.baseUrl } : {}),
        ...(typeof config.host === "string" ? { host: config.host } : {}),
        credentialChanged: credential !== undefined,
      },
    });
    return { created };
  });
}

/**
 * Queues a Test of a bound connection, for one of the workspace's workers, and audits it. A
 * connector that is not built in is run from the bundle the workspace runs now.
 */
export async function testConnectionAs(
  kernel: Kernel,
  mutate: Mutate,
  at: ConnectionAt,
): Promise<TaskRow> {
  const bundle = await kernel.db
    .selectFrom("workspace")
    .innerJoin("bundle", "bundle.id", "workspace.active_bundle_id")
    .select(["bundle.id", "bundle.digest"])
    .where("workspace.id", "=", at.workspaceId)
    .executeTakeFirst();
  return mutate(async (trx, audit) => {
    const queued = await queueTask(trx, {
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      // From where a script that uses it runs: another pool may reach what the default cannot.
      pool: await poolOfConnection(trx, at.workspaceId, at.path),
      kind: "test-connection",
      subject: at.path,
      request: {
        connection: at.path,
        ...(bundle ? { bundle: { id: bundle.id, digest: bundle.digest } } : {}),
      },
    });
    await audit({
      action: "connection.tested",
      targetType: "connection",
      targetId: at.path,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      details: { taskId: queued.id },
    });
    return queued;
  });
}
