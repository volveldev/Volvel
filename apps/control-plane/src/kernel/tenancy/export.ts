import { createHash } from "node:crypto";
import type { Part } from "@volvel/assistant";
import { type Kysely, type PlatformSchema, sql, type Transaction } from "@volvel/db";
import { maskedParts } from "../conversations.js";
import { workspaceSchema } from "../data/apply.js";
import { conflict, type HttpError, notFound } from "../errors.js";
import { type Known, redactKnown, redactText } from "../execution/redact.js";
import { knownIn } from "../execution/served.js";
import type { Kernel } from "../kernel.js";
import {
  type InputsRead,
  inputsReadIn,
  type TableWrites,
  tableWritesIn,
  writtenBetween,
} from "../pipelines.js";
import { sealingKey } from "../tenant-keys.js";
import { OWNED_TABLES, type OwnedTable } from "./tables.js";
import { TAR_END, tarEntry } from "./tar.js";

export const EXPORT_FORMAT = "volvel-tenant-export";
/**
 * Format 2 authenticates the list of contents under the passphrase-wrapped key, and seals each
 * member's password hash. Format 1 did neither, and is no longer read: a file that says it is
 * format 1 would otherwise be taken without a signature, and whoever holds a signed export on its
 * way could make it say so.
 */
export const EXPORT_FORMAT_VERSION = 2;
export const EXPORT_FORMATS_READ = [2];
const API_KEYS = "API keys: create new ones on the instance the tenant moves to.";
const WORKERS =
  "Worker credentials: create new ones and restart the tenant's own workers with them.";
const SIGN_INS =
  "End users' sign-ins and unused invitation and reset links: people sign in again, with the password they had.";
const MEMBER_PREFERENCES =
  "Members' saved views of lists, and where they last were: each person's own, kept by the instance they use.";

/**
 * What an export never carries, by the table it leaves out, so that a test can fail when a table
 * is left out and not named here. Said in the manifest so that whoever imports it knows what to
 * make again. The tenant's key is not in it: it travels, wrapped under the passphrase.
 */
export const NOT_CARRIED_BY_TABLE: Record<string, string> = {
  api_key: API_KEYS,
  worker_credential: WORKERS,
  worker: WORKERS,
  access_grant: "Operator access grants: they belong to the instance the tenant is leaving.",
  task: "Runs that were queued or in progress, and work handed to workers: a run belongs to the instance that started it.",
  end_user_token: SIGN_INS,
  app_session: SIGN_INS,
  app_handoff: SIGN_INS,
  end_user_preference:
    "End users' own settings in apps, such as the order of a table's columns: each person's own, kept by the instance they use.",
  app_domain:
    "Hostnames registered for apps: a name points at one instance. Register it again where the tenant arrives.",
  scim_token:
    "Provisioning tokens (SCIM): a directory is given a new one at the address the tenant arrives at.",
  scim_refusal:
    "Refused pushes from directories: the list begins empty where the tenant arrives, and fills as directories push again.",
  webhook_refusal:
    "Refused webhook requests: seen again where the tenant arrives, if they are sent again.",
  health_check: "How sources answered their last check: asked again where the tenant arrives.",
  figure:
    "Figures: what this instance counted of the tenant's runs, requests and waits. Counting begins again where the tenant arrives.",
  sso_state:
    "Single sign-ins in progress, and the assertions already used: they last minutes and answer to this instance's address.",
  sso_assertion:
    "Single sign-ins in progress, and the assertions already used: they last minutes and answer to this instance's address.",
  connection_oauth_state:
    "Authorizations of connections that were in progress: they last minutes and answer to this instance's address.",
  approval_link:
    "Approval links sent by mail: a link leads to the instance that sent it. Ask for new ones where the tenant arrives.",
  promotion_request:
    "Requests to promote one workspace to another that were waiting: they name this instance's bundles and members. Ask again.",
  model_copied:
    "What models had read in tables that came with an earlier copy: the list of contents says what each model had read, for the tables as they are now.",
  workspace_clone: "A copy of a workspace that was being made: make it again.",
  landing_session:
    "Rows workers were landing for model runs in progress: they live only as long as their run. Run the model again.",
  data_source_description:
    "What workers last read of data sources' tables for extract models: deploying reads them again, from the databases bound here.",
  extract_built_from:
    "What workers last read of data sources' tables for extract models: deploying reads them again, from the databases bound here.",
  data_source_version:
    "The history of data sources' tables as workers read them: it describes the databases bound where the tenant was, and starts again at the first read here.",
  data_source_finding:
    "Changes found in data sources' tables, and what they break: found again here, against the databases bound where the tenant arrives.",
  assistant_turn_event:
    "The steps of an assistant's reply as it was written: the reply itself is kept in its chat's messages, which travel with history.",
  member_recent_scope: MEMBER_PREFERENCES,
  member_recent_item: MEMBER_PREFERENCES,
  member_saved_view: MEMBER_PREFERENCES,
};

/** What is not carried and is not a table of the tenant's own. */
const NOT_CARRIED_ELSEWHERE = [
  "Passwords of members who also belong to another tenant or run the instance: their account is one for the whole instance, so it is not the tenant's to give away. They keep their password where they already have an account, and need a new one where they have none.",
  "Recovery codes: they are a member's own, for the whole instance. Make new ones where the member owns a tenant.",
  "The audit log is cut at the tenant's retention period: entries older than it are not in the export.",
];

export const NOT_CARRIED = [
  ...new Set(Object.values(NOT_CARRIED_BY_TABLE)),
  ...NOT_CARRIED_ELSEWHERE,
];

export interface ExportManifest {
  format: typeof EXPORT_FORMAT;
  formatVersion: number;
  coreVersion: string;
  /** The database migration level of the instance that wrote the export. */
  migrationLevel: number;
  exportedAt: string;
  tenant: { id: string; slug: string; name: string; managedWorkers: boolean };
  workspaces: { id: string; slug: string; name: string; type: string }[];
  /** Whether run, flow and event history is included. */
  history: boolean;
  /** Rows per table. Custom tables are named `<workspace id>/<table>`. */
  counts: Record<string, number>;
  /**
   * What each workspace's models had read of their inputs, by workspace and then by the model's
   * path (#1182). Where the tenant arrives, its tables count their writes from the start again.
   */
  modelInputs?: Record<string, Record<string, InputsRead>>;
  /** Runs that were queued or in progress when the export was made. */
  pendingRuns: number;
  notCarried: string[];
  /** Every other file in the archive, with its size and SHA-256. */
  entries: { path: string; bytes: number; sha256: string }[];
  /** Format 2: an HMAC of this list without this field, under a key only the passphrase opens. */
  authentication?: { alg: "hmac-sha256"; mac: string };
}

/** What the list's authentication covers: the list as written, without the authentication. */
export function manifestText(manifest: ExportManifest): string {
  const { authentication: _, ...rest } = manifest;
  return JSON.stringify(rest);
}

interface ControlledTransaction extends Transaction<PlatformSchema> {
  rollback(): { execute(): Promise<void> };
}
const snapshot = async (db: Kysely<PlatformSchema>) => {
  const trx = (await db
    .startTransaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute()) as unknown as ControlledTransaction;
  // The first statement takes the snapshot, not the start of the transaction. Without one here, a
  // tenant's own database was read as it was only when its tables' turn came.
  await sql`select 1`.execute(trx).catch(async (error) => {
    await trx
      .rollback()
      .execute()
      .catch(() => {});
    throw error;
  });
  return trx;
};

/** A part of a table is closed and written once it reaches about this size. */
const PART_BYTES = 4 * 1024 * 1024;
/**
 * The size of the next part, after `written` ones. A part's number has 4 digits, so the parts of
 * a very large table grow: 9,999 of them hold more than an import takes.
 */
export const partBytes = (written: number) => PART_BYTES * (1 + Math.floor(written / 1000));
/** How many rows are fetched at once: fewer when they are large. */
const FETCH_ROWS = { many: "500", some: "50", few: "10", one: "1" } as const;
const part = (n: number) => String(n).padStart(4, "0");

/**
 * Writes a tenant as one archive, piece by piece, so that a large tenant
 * never has to fit in memory. Everything is read from one snapshot of each
 * database: the export is the tenant as it was at one moment, even while the
 * tenant keeps working.
 *
 * The tenant's secrets stay encrypted under the tenant's key. The key itself
 * travels wrapped with the passphrase.
 */
/**
 * The columns masked in a table's rows as they travel, by every value the tenant holds. A
 * message's reasoning is left out: it is the provider's, never shown, and kept only to be sent
 * back to it.
 */
const MASKED: Record<string, (known: Known) => (line: string) => string> = {
  assistant_conversation: (known) => (line) => {
    const row = JSON.parse(line) as { title?: unknown };
    return typeof row.title === "string"
      ? JSON.stringify({ ...row, title: redactText(row.title, known) })
      : line;
  },
  assistant_message: (known) => (line) => {
    const row = JSON.parse(line) as { parts?: unknown };
    if (!Array.isArray(row.parts)) return line;
    const shown = (row.parts as Part[]).filter((one) => one.type !== "reasoning");
    return JSON.stringify({ ...row, parts: maskedParts(shown, known) });
  },
  assistant_action: (known) => (line) => {
    const row = JSON.parse(line) as Record<string, unknown>;
    const out = { ...row };
    for (const column of ["input", "summary", "diff", "result"]) {
      if (row[column] !== null && row[column] !== undefined) {
        out[column] = redactKnown(row[column], known);
      }
    }
    return JSON.stringify(out);
  },
};

/** Whether a line of a custom table is a row: an object with its ID and each of these columns. */
export const isWholeRow = (row: unknown, columns: readonly string[]): boolean =>
  typeof row === "object" &&
  row !== null &&
  typeof (row as { id?: unknown }).id === "string" &&
  columns.every((column) => Object.hasOwn(row, column));

/**
 * Holds one table as the export's snapshot sees it, or ends the export. A change of a column's
 * type, a truncate, and a drop with a new table of the same name put a table's rows in a new file,
 * and to a snapshot from before that file is empty: the export would have no rows and no error.
 * `pg_class` is read as the snapshot sees it; `pg_relation_filenode` says what is there now. Once
 * the lock is held nothing can change that before the export ends. The lock stops no reader and
 * no writer, and it is taken only when the table's turn comes, so no deploy waits for the whole
 * export.
 */
async function holdTable(
  db: Transaction<PlatformSchema>,
  schema: string,
  name: string,
  changed: () => HttpError,
) {
  const seen = (
    await sql<{ oid: string; file: string }>`
      select c.oid::text as oid, c.relfilenode::text as file
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schema} and c.relname = ${name}`.execute(db)
  ).rows[0];
  if (!seen) throw changed();
  await sql`lock table ${sql.id(schema, name)} in access share mode`
    .execute(db)
    .catch((error: { code?: string }) => {
      // The table, or its schema, was dropped.
      throw error.code === "42P01" || error.code === "3F000" ? changed() : error;
    });
  // A partitioned table has no file of its own. Only the audit log is one: its months are dropped
  // when they are older than every tenant keeps them, so an export has none of them.
  if (seen.file === "0") return;
  const now = (
    await sql<{ file: string | null }>`
      select pg_relation_filenode(${seen.oid}::oid)::text as file`.execute(db)
  ).rows[0];
  if (now?.file !== seen.file) throw changed();
}

export async function* exportTenant(
  kernel: Kernel,
  tenantId: string,
  options: { passphrase: string; history: boolean },
): AsyncGenerator<Buffer> {
  const store = await kernel.data.forTenant(tenantId);
  // Everything that needs a connection of its own happens before the snapshots are
  // opened. From there on an export holds its connections and asks for no other: if
  // it did, enough exports at once would each wait for a connection the others hold.
  const exists = await kernel.db
    .selectFrom("tenant")
    .select("id")
    .where("id", "=", tenantId)
    .executeTakeFirst();
  if (!exists) throw notFound("The tenant");
  // A tenant that never stored a secret is given its key now, so that every export has
  // one and an import can always tell a right passphrase from a wrong one.
  await sealingKey(kernel.db, kernel.vault, tenantId);
  // The values every workspace of the tenant holds, masked in its conversations with the
  // assistant as they travel: those kept before they were masked too.
  const known = await knownIn(kernel, kernel.db, { tenantId });
  const migrationLevel = await kernel.migrationLevel();

  // Of a tenant with a database of its own: a run that saves its rows between the two snapshots is
  // in the second and not in the first. The count of its table is then not what it was (#1182).
  const before = new Map<string, TableWrites>();
  if (!store.shared) {
    const found = await kernel.db
      .selectFrom("workspace")
      .select("id")
      .where("tenant_id", "=", tenantId)
      .execute();
    for (const { id } of found) before.set(id, await tableWritesIn(store.owner, id));
  }

  const trx = await snapshot(kernel.db);
  // A tenant on the platform database is read from that one snapshot. A tenant with a
  // database of its own needs a second, there, taken a moment later.
  const shared = store.shared;
  const data = shared
    ? trx
    : await snapshot(store.owner).catch(async (error) => {
        await trx
          .rollback()
          .execute()
          .catch(() => {});
        throw error;
      });
  const entries: ExportManifest["entries"] = [];
  const counts: Record<string, number> = {};
  let cursors = 0;

  function* write(path: string, content: Buffer) {
    entries.push({
      path,
      bytes: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
    });
    yield* tarEntry(path, content);
  }

  /** Streams a query's rows as numbered JSON Lines files. The query must select one text column, `line`. */
  async function* rows(
    db: Transaction<PlatformSchema>,
    prefix: string,
    countAs: string,
    query: ReturnType<typeof sql>,
    change?: (line: string) => string,
  ) {
    const cursor = sql.raw(`export_cursor_${++cursors}`);
    await sql`declare ${cursor} no scroll cursor for ${query}`.execute(db);
    let lines: string[] = [];
    let bytes = 0;
    let parts = 0;
    async function* flush() {
      yield* write(`${prefix}.${part(++parts)}.jsonl`, Buffer.from(`${lines.join("\n")}\n`));
      lines = [];
      bytes = 0;
    }
    counts[countAs] = 0;
    // Few rows at first, then as many as fill a part, so that large rows do not fill the memory.
    let take: keyof typeof FETCH_ROWS = "few";
    for (;;) {
      const fetched = await sql<{
        line: string;
      }>`fetch ${sql.raw(FETCH_ROWS[take])} from ${cursor}`.execute(db);
      let size = 0;
      for (const fetchedRow of fetched.rows) {
        const line = change ? change(fetchedRow.line) : fetchedRow.line;
        lines.push(line);
        bytes += line.length + 1;
        size += line.length + 1;
        if (bytes >= partBytes(parts)) yield* flush();
      }
      counts[countAs] += fetched.rows.length;
      if (fetched.rows.length === 0) break;
      const fit: number = (PART_BYTES * fetched.rows.length) / size;
      take = fit >= 500 ? "many" : fit >= 50 ? "some" : fit >= 10 ? "few" : "one";
    }
    if (lines.length > 0) yield* flush();
    await sql`close ${cursor}`.execute(db);
  }

  // The audit log travels as far back as the tenant keeps it, and no further.
  // Read in the export's own transaction: it may hold the only connection there is.
  const auditDays =
    (
      await trx
        .selectFrom("tenant_retention")
        .select("audit_days")
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst()
    )?.audit_days ?? kernel.config.retention.auditDays;
  const table = (entry: OwnedTable) =>
    sql`select to_jsonb(t.*)::text as line from ${sql.table(entry.table)} as t
        where ${entry.ofTenant(tenantId)}
        ${
          entry.table === "audit_entry"
            ? sql`and t.occurred_at >= now() - make_interval(days => ${auditDays})`
            : sql``
        }
        order by ${sql.join(entry.key.map((column) => sql.ref(`t.${column}`)))}`;

  try {
    const tenant = await trx
      .selectFrom("tenant")
      .select(["id", "slug", "name", "managed_workers"])
      .where("id", "=", tenantId)
      .executeTakeFirst();
    if (!tenant) throw notFound("The tenant");

    // The key first: without it nothing else in the archive can be used.
    const key = await trx
      .selectFrom("tenant_key")
      .select("wrapped_key")
      .where("tenant_id", "=", tenantId)
      .executeTakeFirstOrThrow();
    yield* write(
      "key.json",
      Buffer.from(
        JSON.stringify(kernel.vault.exportTenantKey(tenantId, key.wrapped_key, options.passphrase)),
      ),
    );

    // The tenant's members. They belong to the instance, so they travel as a list of their own
    // and are matched by email on arrival. A member's password hash is the account's, and the
    // account is the whole instance's: it is sealed under the tenant's key, which only the
    // passphrase opens, and only for a member who belongs here and nowhere else. A member who
    // also belongs to another tenant, or runs the instance, travels without one.
    const dataKey = kernel.vault.unwrapTenantKey(tenantId, key.wrapped_key);
    const members = await sql<{
      id: string;
      name: string;
      email: string;
      email_verified: boolean;
      image: string | null;
      created_at: string;
      password_hash: string | null;
      elsewhere: boolean;
    }>`select m.id, m.name, m.email, m.email_verified, m.image, to_jsonb(m.created_at) #>> '{}' as created_at,
              (select a.password from member_account a
               where a.member_id = m.id and a.provider_id = 'credential' limit 1) as password_hash,
              (exists (select 1 from tenant_member o
                       where o.member_id = m.id and o.tenant_id <> ${tenantId})
               or exists (select 1 from binding b
                          where b.principal_type = 'member' and b.principal_id = m.id
                            and b.scope_type = 'instance')) as elsewhere
       from member m
       where m.id in (select member_id from tenant_member where tenant_id = ${tenantId})
       order by m.id`.execute(trx);
    {
      let lines: string[] = [];
      let bytes = 0;
      let parts = 0;
      const flush = function* () {
        if (lines.length === 0) return;
        yield* write(`members.${part(++parts)}.jsonl`, Buffer.from(`${lines.join("\n")}\n`));
        lines = [];
        bytes = 0;
      };
      for (const member of members.rows) {
        const sealed =
          member.password_hash && !member.elsewhere
            ? kernel.vault
                .encrypt(
                  dataKey,
                  { tenantId, workspaceId: "members", name: member.id },
                  member.password_hash,
                )
                .toString("base64")
            : null;
        const line = JSON.stringify({
          id: member.id,
          name: member.name,
          email: member.email,
          email_verified: member.email_verified,
          image: member.image,
          created_at: member.created_at,
          password_sealed: sealed,
        });
        lines.push(line);
        bytes += line.length + 1;
        if (bytes >= PART_BYTES) yield* flush();
      }
      yield* flush();
      counts.member = members.rows.length;
    }

    const upgraded = () =>
      conflict(
        "The export stopped: Volvel's own tables changed while it was made, as an upgrade does. Wait for the upgrade to end, then export the tenant again.",
      );
    for (const entry of OWNED_TABLES) {
      if (entry.export === "never" || (entry.export === "history" && !options.history)) continue;
      await holdTable(trx, "public", entry.table, upgraded);
      yield* rows(
        trx,
        `platform/${entry.table}`,
        entry.table,
        table(entry),
        MASKED[entry.table]?.(known),
      );
    }

    // The catalog of custom tables, then every table's rows: retired tables and columns too.
    for (const catalog of ["data_table", "data_column"]) {
      await holdTable(data, "public", catalog, upgraded);
    }
    yield* rows(
      data,
      "data/catalog/data_table",
      "data_table",
      sql`select to_jsonb(t.*)::text as line from data_table t where t.tenant_id = ${tenantId} order by t.id`,
    );
    yield* rows(
      data,
      "data/catalog/data_column",
      "data_column",
      sql`select to_jsonb(c.*)::text as line from data_column c
          where c.table_id in (select id from data_table where tenant_id = ${tenantId}) order by c.id`,
    );
    const customTables = await data
      .selectFrom("data_table")
      .select(["id", "workspace_id", "physical_name", "name"])
      .where("tenant_id", "=", tenantId)
      .orderBy("workspace_id")
      .orderBy("physical_name")
      .execute();
    const customColumns = await data
      .selectFrom("data_column")
      .select(["table_id", "physical_name"])
      .where(
        "table_id",
        "in",
        data.selectFrom("data_table").select("id").where("tenant_id", "=", tenantId),
      )
      .execute();
    for (const custom of customTables) {
      const name = `${custom.workspace_id}/${custom.physical_name}`;
      const columns = customColumns
        .filter((column) => column.table_id === custom.id)
        .map((column) => column.physical_name);
      const changed = () =>
        conflict(
          `The export stopped: the table "${custom.name}" changed while the export was made, so its rows could not be read. Nothing is lost in the tenant. Export it again, and do not deploy or change tables until the export ends.`,
        );
      await holdTable(data, workspaceSchema(custom.workspace_id), custom.physical_name, changed);
      // The tenant may be deleted once this file is made, so its first row is looked at: a file
      // without a column ends here, as an export that failed. How many rows there are needs no
      // second count: they are read to the last from one snapshot.
      let looked = false;
      yield* rows(
        data,
        `data/${name}`,
        name,
        // A person names these columns, and a column wins over an alias of the same name:
        // the alias alone would be the value of a column named t. `.*` is always the whole row.
        sql`select to_jsonb(t.*)::text as line
            from ${sql.id(workspaceSchema(custom.workspace_id), custom.physical_name)} as t order by t.id`,
        (line) => {
          if (!looked && !isWholeRow(JSON.parse(line), columns)) {
            throw changed();
          }
          looked = true;
          return line;
        },
      );
    }

    // What the rows point at in the object store: bundles, files, and large payloads.
    for (const entry of OWNED_TABLES) {
      if (entry.export === "never" || (entry.export === "history" && !options.history)) continue;
      for (const column of entry.stored ?? []) {
        const found = await sql<{ key: string }>`
          select distinct ${sql.ref(`t.${column}`)} as key from ${sql.table(entry.table)} as t
          where ${entry.ofTenant(tenantId)} and ${sql.ref(`t.${column}`)} is not null order by 1
        `.execute(trx);
        for (const { key: stored } of found.rows) {
          yield* write(`objects/${stored}`, await kernel.storage.get(stored));
        }
      }
    }

    const pending = await trx
      .selectFrom("run")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("tenant_id", "=", tenantId)
      .where("status", "in", ["queued", "running"])
      .executeTakeFirstOrThrow();
    const workspaces = await trx
      .selectFrom("workspace")
      .select(["id", "slug", "name", "type"])
      .where("tenant_id", "=", tenantId)
      .orderBy("id")
      .execute();
    const modelInputs: NonNullable<ExportManifest["modelInputs"]> = {};
    for (const { id } of workspaces) {
      const written = shared
        ? () => false
        : writtenBetween(before.get(id) ?? new Map(), await tableWritesIn(data, id));
      modelInputs[id] = await inputsReadIn({ db: trx, data }, id, ({ path }) => written(path));
    }
    const manifest: ExportManifest = {
      format: EXPORT_FORMAT,
      formatVersion: EXPORT_FORMAT_VERSION,
      coreVersion: kernel.version,
      migrationLevel,
      exportedAt: new Date().toISOString(),
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        managedWorkers: tenant.managed_workers,
      },
      workspaces,
      history: options.history,
      counts,
      modelInputs,
      pendingRuns: Number(pending.n),
      notCarried: NOT_CARRIED,
      entries,
    };
    manifest.authentication = {
      alg: "hmac-sha256",
      mac: kernel.vault.manifestMac(tenantId, key.wrapped_key, manifestText(manifest)),
    };
    // Last, because it lists everything before it. An archive without it is incomplete.
    yield* tarEntry("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
    yield TAR_END;
  } finally {
    if (!shared) {
      await data
        .rollback()
        .execute()
        .catch(() => {});
    }
    await trx
      .rollback()
      .execute()
      .catch(() => {});
  }
}
