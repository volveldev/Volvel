import { setTimeout as sleep } from "node:timers/promises";
import { newId, sql } from "@volvel/db";
import type { Bundle } from "@volvel/manifest";
import { type Actor, type Audit, mutate, type Trx } from "../audit.js";
import { accessAsItStands } from "../authoring.js";
import {
  checkRulePaths,
  loadCatalog,
  reconcileReferences,
  workspaceSchema,
} from "../data/apply.js";
import { bindSource, boundConnector, readSourcePassword } from "../data/sources.js";
import { HttpError } from "../errors.js";
import { carryBasis } from "../execution/basis.js";
import {
  bindConnection,
  bindGroupMember,
  readConnection,
  readGroupMember,
} from "../execution/bindings.js";
import { loadUpgradedBundle } from "../execution/bundles.js";
import { deployBundle, order } from "../execution/deploy.js";
import { adoptBundle } from "../execution/promote.js";
import { isAccessKind, requireToChangeAccessByDeploy, type SaysRefusal } from "../grant-limits.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { modelRanks } from "../models.js";
import { inputsReadWhile, markCopied } from "../pipelines.js";
import { putResource } from "../resources.js";
import { revealSecret, setSecret } from "../secrets.js";
import { CloneObjects, endFailedClone } from "./clone-end.js";
import { cloneHolds, holdWhileCopying } from "./clone-holds.js";

/** A clone's failure in words written for the person who reads the clone. */
class CloneStopped extends Error {}

/** The background loop ended this clone, so there is nothing left to do or to write. */
class CloneEnded extends Error {}

/**
 * What a failed clone records: words written for people as they are, and for anything else one
 * plain sentence. The error itself goes to the instance's log, where an operator reads it.
 */
function cloneFailure(error: unknown): string {
  if (error instanceof HttpError || error instanceof CloneStopped) return error.message;
  return "An unexpected error stopped it. The instance's log has the details.";
}

export interface CloneOptions {
  withData: boolean;
  /** On: the clone cannot reach real systems. Off: it gets the source's connections and secrets. */
  safe: boolean;
}

export interface CloneReport {
  resources: number;
  variables: number;
  /** Zero when safety is on. */
  connections: number;
  dataSources: number;
  /** Members of connection groups. Zero when safety is on. */
  connectionGroupMembers: number;
  secrets: number;
  tables: number;
  rows: number;
  files: number;
  /** The models that a change of their inputs starts, and that wait: what they had read is not known. */
  heldModels: string[];
}

const SYSTEM_COLUMNS = ["id", "created_at", "updated_at"];

/** Copies what is bound per workspace and may be copied: always variables, the rest only with safety off. */
async function copyBindings(
  kernel: Kernel,
  trx: Trx,
  source: WorkspaceRef,
  target: WorkspaceRef,
  safe: boolean,
  report: CloneReport,
) {
  const variables = await trx
    .selectFrom("variable_value")
    .select(["path", "value"])
    .where("workspace_id", "=", source.id)
    .execute();
  for (const variable of variables) {
    await trx
      .insertInto("variable_value")
      .values({
        id: newId(),
        tenant_id: target.tenantId,
        workspace_id: target.id,
        path: variable.path,
        value: variable.value,
        updated_at: new Date(),
      })
      .execute();
  }
  report.variables = variables.length;
  if (safe) return;

  // Every value is encrypted for the workspace it is in, so each is opened and sealed again.
  const secrets = await trx
    .selectFrom("secret")
    .select("name")
    .where("workspace_id", "=", source.id)
    .execute();
  for (const { name } of secrets) {
    const at = { tenantId: source.tenantId, workspaceId: source.id, name };
    const value = await revealSecret(trx, kernel.vault, at);
    if (value !== undefined) {
      await setSecret(trx, kernel.vault, { ...at, workspaceId: target.id }, value);
    }
  }
  report.secrets = secrets.length;

  const connections = await trx
    .selectFrom("connection_binding")
    .select(["path", "connector"])
    .where("workspace_id", "=", source.id)
    .execute();
  for (const { path, connector } of connections) {
    const at = { tenantId: source.tenantId, workspaceId: source.id, path };
    const bound = await readConnection(kernel, trx, at);
    if (!bound) continue;
    await bindConnection(
      kernel,
      trx,
      { ...at, workspaceId: target.id },
      bound.config as Record<string, unknown>,
      bound.credential ?? null,
      connector,
    );
  }
  report.connections = connections.length;

  // The members of connection groups: added per workspace, so a clone has none unless they are copied.
  const members = await trx
    .selectFrom("connection_group_member")
    .select(["group_path", "key"])
    .where("workspace_id", "=", source.id)
    .execute();
  for (const { group_path, key } of members) {
    const at = { tenantId: source.tenantId, workspaceId: source.id, group: group_path, key };
    const bound = await readGroupMember(kernel, trx, at);
    if (!bound) continue;
    await bindGroupMember(
      kernel,
      trx,
      { ...at, workspaceId: target.id },
      { label: bound.label, config: bound.config as Record<string, unknown> },
      bound.credential ?? null,
    );
  }
  report.connectionGroupMembers = members.length;

  const sources = await trx
    .selectFrom("data_source_binding")
    .select(["id", "path", "config", "credential", "connector", "reach", "pool"])
    .where("workspace_id", "=", source.id)
    .execute();
  for (const bound of sources) {
    const password = await readSourcePassword(
      kernel,
      trx,
      { tenantId: source.tenantId, workspaceId: source.id, path: bound.path },
      bound,
    );
    await bindSource(
      kernel,
      trx,
      { tenantId: target.tenantId, workspaceId: target.id, path: bound.path },
      bound.config as never,
      password,
      boundConnector(bound),
      // A clone reaches it the way its original does (decision 0024).
      { reach: bound.reach, pool: bound.pool },
    );
  }
  report.dataSources = sources.length;
}

/** Copies the source's files, and returns which new file stands for which old one. */
async function copyFiles(
  kernel: Kernel,
  trx: Trx,
  source: WorkspaceRef,
  target: WorkspaceRef,
  objects: CloneObjects,
) {
  const files = await trx
    .selectFrom("file")
    .selectAll()
    .where("workspace_id", "=", source.id)
    .orderBy("id")
    .execute();
  const renamed = new Map(files.map((file) => [file.id, newId()]));
  const keyOf = (id: string) => `files/${target.tenantId}/${target.id}/${id}`;
  await objects.plan([...renamed.values()].map(keyOf));
  for (const file of files) {
    const id = renamed.get(file.id) as string;
    const key = keyOf(id);
    await kernel.storage.put(key, await kernel.storage.get(file.storage_key), file.content_type);
    await trx
      .insertInto("file")
      .values({
        id,
        tenant_id: target.tenantId,
        workspace_id: target.id,
        name: file.name,
        content_type: file.content_type,
        size_bytes: Number(file.size_bytes),
        storage_key: key,
        created_by_type: file.created_by_type,
        created_by_id: file.created_by_id,
        created_at: file.created_at,
      })
      .execute();
  }
  return renamed;
}

/** Rows copied at a time, and the pause between, so a large clone shares the database. */
const CLONE_PAGE_ROWS = 5000;
const CLONE_PAGE_PAUSE_MS = 50;
/** How often a clone waiting its turn looks again, and how long it waits at most. */
const CLONE_TURN_LOOK_MS = 2000;
const CLONE_TURN_LIMIT_MS = 60 * 60 * 1000;

/**
 * Takes the one turn to copy rows, if no other clone holds it: the clone is then
 * running. Decided under a lock, so two cannot both take it. One whose process
 * is gone holds the turn only until the background loop ends it.
 */
async function takeTurn(kernel: Kernel, cloneId: string): Promise<boolean> {
  return kernel.db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext('workspace-clone-with-data'))`.execute(trx);
    const busy = await trx
      .selectFrom("workspace_clone")
      .select("id")
      .where("with_data", "=", true)
      .where("status", "=", "running")
      .where("id", "!=", cloneId)
      .executeTakeFirst();
    if (busy) return false;
    const taken = await trx
      .updateTable("workspace_clone")
      .set({ status: "running" })
      .where("id", "=", cloneId)
      .where("status", "=", "queued")
      .executeTakeFirst();
    if (taken.numUpdatedRows === 0n) throw new CloneEnded();
    return true;
  });
}

/**
 * Copies rows table by table, inside the database that holds them. Only what
 * the clone's definitions declare is copied: retired columns and tables stay
 * behind with the source.
 */
async function copyRows(
  kernel: Kernel,
  trx: Trx,
  source: WorkspaceRef,
  target: WorkspaceRef,
  files: Map<string, string>,
  report: CloneReport,
) {
  const { db } = await kernel.data.within(trx, source.tenantId);
  const from = (await loadCatalog(db, source.id)).filter((table) => table.status === "active");
  const to = (await loadCatalog(db, target.id)).filter((table) => table.status === "active");
  const fromSchema = workspaceSchema(source.id);
  const toSchema = workspaceSchema(target.id);

  // Rows refer to each other across tables, in any order. The references are
  // taken off while the rows go in, and put back, and checked, afterwards.
  const references = await sql<{ table: string; name: string }>`
    select c.conrelid::regclass::text as "table", c.conname as name
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    where n.nspname = ${toSchema} and c.contype = 'f'
  `.execute(db);
  for (const reference of references.rows) {
    await sql`alter table ${sql.raw(reference.table)} drop constraint ${sql.id(reference.name)}`.execute(
      db,
    );
  }

  for (const table of to) {
    const original = from.find((candidate) => candidate.name === table.name);
    if (!original) continue;
    const pairs = table.columns
      .filter((column) => column.status === "active")
      .flatMap((column) => {
        const match = original.columns.find(
          (candidate) => candidate.status === "active" && candidate.name === column.name,
        );
        return match
          ? [{ to: column.physicalName, from: match.physicalName, type: column.type }]
          : [];
      });
    const targetColumns = [...SYSTEM_COLUMNS, ...pairs.map((pair) => pair.to)];
    const sourceColumns = [...SYSTEM_COLUMNS, ...pairs.map((pair) => pair.from)];
    // In pages by ID, with a pause between, so other queries get the database in turn.
    // Still one transaction: a clone that fails leaves nothing half-copied.
    let after: string | null = null;
    for (;;) {
      const page: { rows: { n: number; last: string | null }[] } = await sql<{
        n: number;
        last: string | null;
      }>`
        with moved as (
          insert into ${sql.id(toSchema, table.physicalName)} (${sql.join(targetColumns.map((name) => sql.id(name)))})
          select ${sql.join(sourceColumns.map((name) => sql.id(name)))}
          from ${sql.id(fromSchema, original.physicalName)}
          ${after === null ? sql`` : sql`where id > ${after}::uuid`}
          order by id
          limit ${CLONE_PAGE_ROWS}
          returning id
        )
        select (select count(*) from moved)::int as n,
          (select id::text from moved order by id desc limit 1) as last
      `.execute(db);
      const moved = page.rows[0];
      report.rows += moved?.n ?? 0;
      if (!moved?.last || moved.n < CLONE_PAGE_ROWS) break;
      after = moved.last;
      await sleep(CLONE_PAGE_PAUSE_MS);
    }
    report.tables += 1;

    // A file column holds a file's ID. The clone has its own copy of each file.
    for (const pair of pairs.filter((candidate) => candidate.type === "file")) {
      const entries = [...files];
      for (let start = 0; start < entries.length; start += 500) {
        const chunk = entries.slice(start, start + 500);
        await sql`
          update ${sql.id(toSchema, table.physicalName)} as t set ${sql.id(pair.to)} = m.new
          from (values ${sql.join(chunk.map(([old, fresh]) => sql`(${old}::uuid, ${fresh}::uuid)`))}) as m(old, new)
          where t.${sql.id(pair.to)} = m.old
        `.execute(db);
      }
    }
  }
  await reconcileReferences(db, target.id, true);
}

/** What a clone's maker reads when they may not make a role or a binding the copy would get. */
const cloneRefusal: SaysRefusal = ({ kind, path }, lacking, why) =>
  `This workspace has the ${kind} ${path}${why === "given by it" ? `, which gives ${lacking}` : ""}. A copy of the workspace gets this ${kind} too. To make it in a new workspace, you need ${lacking} in the whole tenant, which you do not have. Ask someone who has it to clone the workspace.`;

/**
 * Refuses a clone whose maker may not make the roles and bindings it would bring, before anything
 * is copied: the copying asks the same again, but by then an empty workspace is left behind
 * (#928). Called inside the transaction that made `target`, so a refusal takes that back too.
 *
 * It reads the roles and bindings as they are now, which is what the copy gets.
 */
export async function requireToCloneAccess(
  trx: Trx,
  by: Actor["principal"],
  source: { id: string },
  target: { id: string; tenantId: string },
): Promise<void> {
  const access = await trx
    .selectFrom("resource")
    .select(["path", "kind", "body"])
    .where("workspace_id", "=", source.id)
    .where("kind", "in", ["role", "binding"])
    .orderBy("path")
    .execute();
  await requireToChangeAccessByDeploy(trx, by, target, accessAdded(access), cloneRefusal);
}

/** The roles and bindings among some resources, as a new workspace gets them. */
const accessAdded = (resources: readonly { kind: string; path: string; body: unknown }[]) =>
  resources.flatMap(({ kind, path, body }) =>
    isAccessKind(kind) ? [{ kind, path, body, change: "added" as const }] : [],
  );

/**
 * What a clone deploys: the version its source runs, with the roles and bindings the source has
 * now. Undefined when the version says the same, and is copied as it is.
 */
async function withAccessNow(
  kernel: Kernel,
  trx: Trx,
  source: { id: string },
  ran: { id: string; storage_key: string },
): Promise<Omit<Bundle, "digest"> | undefined> {
  const { digest: _digest, ...content } = await loadUpgradedBundle(kernel, ran);
  const now = await accessAsItStands(trx, source.id, content);
  if (now === content) return undefined;
  // A binding to a resource that no version carries, such as a table made by `PUT resources`,
  // is copied with that resource, after the deploy.
  const paths = new Set(now.manifests.map((manifest) => manifest.path));
  const manifests = now.manifests.filter(({ kind, ownership, body }) => {
    const to = kind === "binding" && ownership === "ui" ? body.resource : undefined;
    return typeof to !== "string" || paths.has(to);
  });
  return { ...now, manifests };
}

/** Does the copying, in the caller's transaction. */
async function copyWorkspace(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  actor: Actor,
  source: WorkspaceRef,
  target: WorkspaceRef,
  options: CloneOptions,
  objects: CloneObjects,
): Promise<CloneReport> {
  const report: CloneReport = {
    resources: 0,
    variables: 0,
    connections: 0,
    dataSources: 0,
    connectionGroupMembers: 0,
    secrets: 0,
    tables: 0,
    rows: 0,
    files: 0,
    heldModels: [],
  };
  await copyBindings(kernel, trx, source, target, options.safe, report);

  const from = await trx
    .selectFrom("workspace")
    .innerJoin("bundle", "bundle.id", "workspace.active_bundle_id")
    .select(["bundle.id", "bundle.storage_key"])
    .where("workspace.id", "=", source.id)
    .executeTakeFirst();
  if (from) {
    const made = await withAccessNow(kernel, trx, source, from);
    const { bundle, standing } = await adoptBundle(
      kernel,
      trx,
      audit,
      from.id,
      target,
      actor.principal,
      {
        storing: (key) => objects.plan([key]),
        ...(made ? { made } : {}),
      },
    );
    const deployed = await deployBundle(kernel, trx, audit, target, actor.principal, bundle.id, {
      promotedFrom: source.id,
      standing,
      // With safety on the clone is unbound on purpose. Its scripts say so when they run.
      allowMissingBindings: true,
    });
    report.resources += deployed.summary.created;
  }

  // What was made in the console is not in any bundle. A model comes after the models it reads.
  const unsorted = await trx
    .selectFrom("resource")
    .select(["path", "kind", "key", "title", "meta", "schema_version", "body"])
    .where("workspace_id", "=", source.id)
    .where("ownership", "=", "ui")
    .execute();
  const modelRank = await modelRanks(unsorted);
  const made = unsorted.sort(
    (a, b) =>
      order(a.kind) - order(b.kind) || (modelRank.get(a.path) ?? 0) - (modelRank.get(b.path) ?? 0),
  );
  // The copy has the roles and bindings the console made, so it changes who holds what in a
  // new workspace: whoever clones needs what making them needs, as a deploy of them would.
  await requireToChangeAccessByDeploy(
    trx,
    actor.principal,
    target,
    accessAdded(made),
    cloneRefusal,
  );
  for (const resource of made) {
    await putResource(kernel, trx, audit, target, {
      path: resource.path,
      kind: resource.kind,
      // Its identity and what people read come along: a later deploy or promotion matches by key.
      key: resource.key,
      title: resource.title,
      meta: resource.meta,
      schemaVersion: resource.schema_version,
      ownership: "ui",
      body: resource.body,
    });
    report.resources += 1;
  }
  // What the repository last had of each is the same for the copy.
  await carryBasis(trx, source.id, target.id);
  // A derived table may refer to a table too (decision 0013), so a model brings the references back.
  if (made.some((resource) => resource.kind === "table" || resource.kind === "model")) {
    const { db, store } = await kernel.data.within(trx, target.tenantId);
    await reconcileReferences(db, target.id, true);
    await checkRulePaths(db, store.role, target.id);
  }

  // Where each node of a flow was placed on the canvas.
  await sql`
    insert into flow_layout (resource_id, positions, updated_at)
    select mine.id, theirs_layout.positions, now()
    from flow_layout theirs_layout
    join resource theirs on theirs.id = theirs_layout.resource_id and theirs.workspace_id = ${source.id}
    join resource mine on mine.workspace_id = ${target.id} and mine.path = theirs.path and mine.kind = theirs.kind
  `.execute(trx);

  // What is paused by itself stays paused, with who paused it and why: the copy's triggers all
  // start paused, and resuming them must not start what someone stopped on purpose.
  await sql`
    insert into trigger_pause (workspace_id, tenant_id, path, node_id, reason, paused_by, paused_at)
    select ${target.id}, tenant_id, path, node_id, reason, paused_by, paused_at
    from trigger_pause where workspace_id = ${source.id}
  `.execute(trx);

  if (options.withData) {
    const files = await copyFiles(kernel, trx, source, target, objects);
    report.files = files.size;
    const { db: data } = await kernel.data.within(trx, source.tenantId);
    const stores = { db: trx, data };
    const read = await inputsReadWhile(stores, source.id, () =>
      copyRows(kernel, trx, source, target, files, report),
    );
    report.heldModels = await markCopied(stores, target.id, read);
  }
  return report;
}

/**
 * Carries out a clone that has been recorded, and records how it ended. The
 * copying is one transaction: a clone that fails leaves an empty workspace
 * behind, which can be deleted, and never a half-filled one.
 *
 * The caller holds the clone (`cloneHolds`) since before it was recorded. This lets go of it at
 * the end. When the outcome could not be written, the background loop ends the clone from then on.
 */
export async function runClone(kernel: Kernel, actor: Actor, cloneId: string): Promise<void> {
  try {
    await copyAndRecord(kernel, actor, cloneId);
  } catch (error) {
    kernel.log.error({ err: error, cloneId }, "how a workspace clone ended could not be written");
  } finally {
    await cloneHolds(kernel).release(cloneId);
  }
}

async function copyAndRecord(kernel: Kernel, actor: Actor, cloneId: string): Promise<void> {
  const clone = await kernel.db
    .selectFrom("workspace_clone")
    .selectAll()
    .where("id", "=", cloneId)
    .executeTakeFirstOrThrow();
  const refs = await kernel.db
    .selectFrom("workspace")
    .select(["id", "tenant_id", "slug"])
    .where("id", "in", [clone.source_workspace_id, clone.workspace_id])
    .execute();
  const ref = (id: string): WorkspaceRef => {
    const row = refs.find((candidate) => candidate.id === id);
    if (!row) throw new CloneStopped("The workspace it was copying from or to is gone.");
    return { id: row.id, tenantId: row.tenant_id, slug: row.slug };
  };
  let objects: CloneObjects | undefined;
  try {
    // One clone copies rows at a time across the instance; the rest wait their turn.
    if (clone.status === "queued") {
      const giveUp = Date.now() + CLONE_TURN_LIMIT_MS;
      while (!(await takeTurn(kernel, cloneId))) {
        if (Date.now() > giveUp) {
          throw new CloneStopped(
            "It waited over an hour for other clones to finish. Try it again.",
          );
        }
        await sleep(CLONE_TURN_LOOK_MS);
      }
    }
    const source = ref(clone.source_workspace_id);
    const target = ref(clone.workspace_id);
    const options = { withData: clone.with_data, safe: clone.safe };
    const copied = new CloneObjects(kernel, {
      tenantId: target.tenantId,
      workspaceId: target.id,
      id: cloneId,
    });
    objects = copied;
    await mutate(kernel.db, actor, async (trx, audit) => {
      await holdWhileCopying(trx, cloneId);
      // This can run twice (`mutate`). What the first try stored is not wanted.
      await copied.discard();
      const going = await trx
        .selectFrom("workspace_clone")
        .select("id")
        .where("id", "=", cloneId)
        .where("status", "=", "running")
        .executeTakeFirst();
      if (!going) throw new CloneEnded();
      const report = await copyWorkspace(
        kernel,
        trx,
        audit,
        actor,
        source,
        target,
        options,
        copied,
      );
      const finished = await trx
        .updateTable("workspace_clone")
        .set({ status: "succeeded", report: JSON.stringify(report), finished_at: new Date() })
        .where("id", "=", cloneId)
        .where("status", "=", "running")
        .executeTakeFirst();
      if (finished.numUpdatedRows === 0n) throw new CloneEnded();
      await audit({
        action: "workspace.clone_finished",
        targetType: "workspace",
        targetId: target.id,
        tenantId: target.tenantId,
        workspaceId: target.id,
        details: { sourceWorkspaceId: source.id, ...options, ...report },
      });
    });
    await copied.keep();
  } catch (error) {
    if (!(error instanceof CloneEnded)) {
      kernel.log.error({ err: error, cloneId }, "a workspace clone failed");
    }
    await endFailedClone(kernel, cloneId, cloneFailure(error), objects);
  }
}
