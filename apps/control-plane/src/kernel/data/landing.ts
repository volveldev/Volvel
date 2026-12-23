import { type Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
  copyIn,
  type DataStore,
  type Kysely,
  type LandingColumn,
  type LandingSessionTable,
  newId,
  type PlatformSchema,
  type Selectable,
  sql,
  type Transaction,
} from "@volvel/db";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { inWorkspace } from "./apply.js";

/**
 * Bulk landing (decision 0016, #515): how a worker hands the platform many rows for one model run.
 *
 * A **session** is opened for one attempt of the work (a task's or a run's), bound to the model
 * run and its derived table's columns as they are then. Its rows come in **chunks**, gzipped CSV
 * with a header row, each copied with `COPY` by the owner role into the session's unlogged
 * staging table, `vx_landing.s_<session>`, in the database the derived table is in, in a
 * transaction of its own beside its row in the chunk ledger: a chunk is taken whole, once. A
 * **commit** checks that every chunk is there and puts the write on the `models` queue, where the
 * model's write (decision 0012) reads the staging table in place of a SELECT. Anything else ends
 * the session, and the `landing` background step drops what it staged.
 */

/** What one chunk may be (decision 0016 §3, §6). The SDK cuts chunks well within these. */
export const LANDING_LIMITS = {
  /** Rows the SDK puts in a chunk, at most. */
  chunkRows: 10_000,
  /** Bytes of CSV the SDK puts in a chunk before compression, at most. */
  chunkBytes: 4 * 1024 * 1024,
  /** The most a chunk's body may be, as sent. */
  bodyBytes: 8 * 1024 * 1024,
  /** The most a chunk may inflate to. */
  inflatedBytes: 32 * 1024 * 1024,
  /** Chunks a worker sends at once. */
  inFlight: 4,
} as const;

/** How long a chunk's copy may take before it is stopped. */
const CHUNK_TIMEOUT_MS = 120_000;
/** A staging table with no session is dropped once it is this old (decision 0016 §7). */
const ORPHAN_MS = 60 * 60_000;
/** Serializes the landing step on each data store, as the change marks' fold is. */
const SWEEP_LOCK = "vx_landing_sweep";

/** A landing session as the platform keeps it. */
export type LandedRows = Selectable<LandingSessionTable>;

/** The job whose attempt lands rows: a worker task (an extract's), or a run (a code model's). */
export interface LandingHolder {
  kind: "task" | "run";
  id: string;
  attempt: number;
}

/** The staging table of a session, in `vx_landing`. */
export const stagingName = (sessionId: string) => `s_${sessionId.replaceAll("-", "")}`;

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What a worker is told of a session: what to write, and how much it may. */
export function toLanding(kernel: Kernel, session: LandedRows) {
  return {
    session: session.id,
    status: session.status,
    columns: session.columns.map((column) => ({ name: column.name, type: column.type })),
    chunks: session.chunks,
    rows: Number(session.rows),
    limits: {
      rows: kernel.config.limits.modelRowsMost,
      megabytes: kernel.config.limits.landingSessionMbMost,
      chunkRows: LANDING_LIMITS.chunkRows,
      chunkBytes: LANDING_LIMITS.chunkBytes,
      inFlight: LANDING_LIMITS.inFlight,
    },
  };
}

async function storeAt(kernel: Kernel, location: string | null): Promise<DataStore> {
  return location === null ? kernel.data.platform() : kernel.data.location(location);
}

/**
 * Opens the session of one attempt, or returns the one it has (decision 0016 §1). The model run
 * must be under way, and its model deployed with a table. Another attempt's open session of the
 * same model run is dropped: rows of two attempts are never mixed (§4). When an earlier attempt
 * committed its rows, its session is answered, which is not open: this one has nothing to land.
 */
export async function openLanding(
  kernel: Kernel,
  opening: { tenantId: string; workspaceId: string; modelRunId: string; holder: LandingHolder },
): Promise<LandedRows> {
  const { holder } = opening;
  const mine = await sessionOf(kernel.db, holder);
  if (mine) {
    if (mine.status !== "open") throw ended(mine);
    return mine;
  }
  const landed = await landedOf(kernel.db, opening);
  if (landed) return landed;
  const run = await kernel.db
    .selectFrom("model_run")
    .selectAll()
    .where("id", "=", opening.modelRunId)
    .where("tenant_id", "=", opening.tenantId)
    .where("workspace_id", "=", opening.workspaceId)
    .executeTakeFirst();
  if (!run) throw notFound("The model run");
  if (!["queued", "running"].includes(run.status)) {
    throw conflict("This model run has ended, so it takes no more rows.");
  }
  const store = await kernel.data.forTenant(run.tenant_id);
  const location = await kernel.data.locationOf(run.tenant_id);
  const { modelTarget, RunStopped } = await import("./model-run.js");
  let target: Awaited<ReturnType<typeof modelTarget>>;
  try {
    target = await modelTarget(kernel, store, run);
  } catch (error) {
    if (error instanceof RunStopped) throw new HttpError(409, "conflict", error.message);
    throw error;
  }
  if (!UUID.test(target.table.id)) throw new Error("A table's catalog ID is not a UUID.");
  const columns: LandingColumn[] = target.columns;

  // The table first, so that a session that can be seen can take rows. It is made outside the
  // transaction below, which would otherwise hold one connection and wait for another.
  const id = newId();
  await makeStaged(store, id, columns, target.table.id, {
    tenantId: run.tenant_id,
    workspaceId: run.workspace_id,
  });
  const unused = () =>
    dropStaged(store, id).catch((error) =>
      kernel.log.warn({ err: error }, "a staging table that is not used could not be dropped"),
    );
  const session = await kernel.db
    .transaction()
    .execute(async (trx) => {
      await openRun(trx, run.id, "This model run has ended, so it takes no more rows.");
      // Asked at the same moment: the first to have the lock made it.
      const first = (await sessionOf(trx, holder)) ?? (await landedOf(trx, opening));
      if (first) return first;
      const later = await trx
        .selectFrom("landing_session")
        .select("id")
        .where("holder_kind", "=", holder.kind)
        .where("holder_id", "=", holder.id)
        .where("attempt", ">", holder.attempt)
        .executeTakeFirst();
      if (later) throw conflict("A later attempt of the run is landing its rows.");
      await trx
        .updateTable("landing_session")
        .set({
          status: "dropped",
          ended_at: new Date(),
          error: JSON.stringify({
            code: "superseded",
            message: "Another attempt of the run started landing its rows, so these were dropped.",
          }),
        })
        .where("model_run_id", "=", run.id)
        .where("status", "=", "open")
        .execute();
      // A model run waits, queued, until its worker starts landing: an extract's read is under way.
      await trx
        .updateTable("model_run")
        .set({ status: "running", started_at: sql`coalesce(started_at, now())` })
        .where("id", "=", run.id)
        .where("status", "=", "queued")
        .execute();
      return trx
        .insertInto("landing_session")
        .values({
          id,
          tenant_id: run.tenant_id,
          workspace_id: run.workspace_id,
          model_run_id: run.id,
          holder_kind: holder.kind,
          holder_id: holder.id,
          attempt: holder.attempt,
          table_id: target.table.id,
          columns: JSON.stringify(columns),
          location,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    })
    .catch(async (error) => {
      // Only a refusal says that the session is not there. After a lost connection it may be, so
      // its table is left: the `landing` step drops it if no session names it.
      if (error instanceof HttpError) await unused();
      throw error;
    });
  if (session.id !== id) await unused();
  if (session.status !== "open" && session.attempt === holder.attempt) throw ended(session);
  return session;
}

/**
 * The session of a model run whose rows were committed, if there is one: what is written, or was,
 * or could not be. One that was committed keeps its job, and one that a cancel dropped is over.
 */
function landedOf(
  db: Kysely<PlatformSchema>,
  of: { tenantId: string; workspaceId: string; modelRunId: string },
  but?: string,
): Promise<LandedRows | undefined> {
  return db
    .selectFrom("landing_session")
    .selectAll()
    .where("model_run_id", "=", of.modelRunId)
    .where("tenant_id", "=", of.tenantId)
    .where("workspace_id", "=", of.workspaceId)
    .where("job_id", "is not", null)
    .where("status", "in", ["committed", "writing", "written", "failed"])
    .$if(but !== undefined, (query) => query.where("id", "<>", but as string))
    .orderBy("id")
    .executeTakeFirst();
}

/**
 * Takes a committed session for its model run's write, once (decision 0016 §4). None when it was
 * taken before, and when the rows of another session of the run were: those of two attempts are
 * never both written, whatever let the second be committed.
 */
export async function takeForWrite(
  kernel: Kernel,
  modelRunId: string,
  sessionId: string,
): Promise<LandedRows | undefined> {
  return kernel.db.transaction().execute(async (trx) => {
    await trx
      .selectFrom("model_run")
      .select("id")
      .where("id", "=", modelRunId)
      .forUpdate()
      .executeTakeFirst();
    const mine = trx
      .updateTable("landing_session")
      .where("id", "=", sessionId)
      .where("model_run_id", "=", modelRunId)
      .where("status", "=", "committed");
    const other = await trx
      .selectFrom("landing_session")
      .select("id")
      .where("model_run_id", "=", modelRunId)
      .where("id", "<>", sessionId)
      .where("job_id", "is not", null)
      .where("status", "in", ["writing", "written", "failed"])
      .executeTakeFirst();
    if (other) {
      // The `landing` step drops what it staged.
      await mine
        .set({ status: "dropped", ended_at: new Date(), error: JSON.stringify(TWICE) })
        .execute();
      return undefined;
    }
    return mine.set({ status: "writing" }).returningAll().executeTakeFirst();
  });
}

/** What the session of a second attempt says, when the rows of another are the run's. */
const TWICE = {
  code: "superseded",
  message: "The rows of another attempt of the run were committed first, so these were dropped.",
};

/**
 * Locks a model run that takes rows, or says that it has ended. What changes a model run and its
 * sessions together locks the model run first, as a cancel does, so that no two wait for each other.
 */
async function openRun(trx: Transaction<PlatformSchema>, modelRunId: string, over: string) {
  const run = await trx
    .selectFrom("model_run")
    .select(["status", "workspace_id"])
    .where("id", "=", modelRunId)
    .forUpdate()
    .executeTakeFirst();
  if (!run || !["queued", "running"].includes(run.status)) throw conflict(over);
  return run;
}

/** Makes a session's staging table (decision 0016 §2). */
async function makeStaged(
  store: DataStore,
  sessionId: string,
  columns: LandingColumn[],
  tableId: string,
  workspace: { tenantId: string; workspaceId: string },
) {
  const table = sql.id("vx_landing", stagingName(sessionId));
  const role = sql.id(store.role);
  // Each type is the derived table's column type as Postgres's catalog names it.
  const defined = columns.map((column) => sql`${sql.id(column.name)} ${sql.raw(column.type)}`);
  await store.owner.transaction().execute(async (trx) => {
    // Typed as the derived table's columns are, so Postgres checks each value as it is copied.
    await sql`create unlogged table ${table} (${sql.join(defined)})`.execute(trx);
    // Only a write of this table reads it (decision 0016 §2): a script, a person or another
    // model's run, all on the same data role, read nothing from it.
    await sql`alter table ${table} enable row level security`.execute(trx);
    // DDL takes no bound parameter: the caller checked the catalog ID to be a UUID. Read only
    // in the run's own workspace, as every workspace table is (decision 0032).
    const build = sql.lit(tableId);
    const here = inWorkspace(workspace);
    await sql`create policy rows_read on ${table} for select to ${role} using (${here} and (select vx.claim()) ->> 'build' = ${build})`.execute(
      trx,
    );
    await sql`grant select on ${table} to ${role}`.execute(trx);
  });
}

/** The session an attempt opened, if it has. */
async function sessionOf(
  db: Kysely<PlatformSchema>,
  holder: LandingHolder,
): Promise<LandedRows | undefined> {
  return db
    .selectFrom("landing_session")
    .selectAll()
    .where("holder_kind", "=", holder.kind)
    .where("holder_id", "=", holder.id)
    .where("attempt", "=", holder.attempt)
    .executeTakeFirst();
}

/** Why a session takes nothing more, as the worker is told: its attempt is over. */
function ended(session: LandedRows): HttpError {
  if (
    session.status === "committed" ||
    session.status === "writing" ||
    session.status === "written"
  ) {
    return conflict("This attempt's rows were committed. It takes no more.");
  }
  return conflict(session.error?.message ?? "This attempt's rows were dropped. It takes no more.");
}

/** A session of the attempt, still open: or why it is not. */
export async function openSession(
  kernel: Kernel,
  holder: LandingHolder,
  sessionId: string,
): Promise<LandedRows> {
  const session = UUID.test(sessionId)
    ? await kernel.db
        .selectFrom("landing_session")
        .selectAll()
        .where("id", "=", sessionId)
        .where("holder_kind", "=", holder.kind)
        .where("holder_id", "=", holder.id)
        .executeTakeFirst()
    : undefined;
  if (!session) throw notFound("The landing session");
  if (session.attempt !== holder.attempt) {
    throw conflict("This landing session is another attempt's. Its rows are not taken.");
  }
  if (session.status !== "open") throw ended(session);
  return session;
}

/** A replica's landing connections are all copying: the worker waits a second and sends again. */
const wait = () =>
  new HttpError(
    429,
    "rate_limited",
    "Every connection for landing rows is copying. Send the chunk again in a second.",
    undefined,
    { "retry-after": "1" },
  );

/** Counts bytes as they pass, and stops past a limit. */
function counted(limit: number, over: () => Error) {
  let seen = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > limit) done(over());
      else done(null, chunk);
    },
  });
  return { counter, seen: () => seen };
}

/** A Postgres error from a chunk's copy that is about the chunk's values: the worker's to fix. */
const aboutValues = (code: string | undefined) => !!code && /^(22|23)/.test(code);

/**
 * Takes one chunk (decision 0016 §3, §4): streamed from the request through gunzip into `COPY`,
 * with its ledger row, in one transaction. A sequence taken before is read and dropped. A value
 * that will not fit fails the session, saying where; a chunk past the session's limits too.
 */
export async function takeChunk(
  kernel: Kernel,
  session: LandedRows,
  sequence: number,
  body: Readable,
  options: { gzip: boolean; firstRow?: number },
): Promise<{ taken: boolean; rows?: number }> {
  const store = await storeAt(kernel, session.location);
  const lending = store.landing();
  if (!lending) {
    body.resume();
    throw wait();
  }
  const lent = await lending;
  const { client } = lent;
  const most = kernel.config.limits.modelRowsMost;
  const mostBytes = kernel.config.limits.landingSessionMbMost * 1024 * 1024;
  const tooLarge = (what: string) =>
    Object.assign(new HttpError(413, "payload_too_large", what), { chunkOnly: true });
  let broken: Error | undefined;
  try {
    await client.query("begin");
    await client.query(
      `select set_config('statement_timeout', '${CHUNK_TIMEOUT_MS}', true), set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true)`,
    );
    const fresh = await client.query(
      "insert into vx_landing.chunk (session, sequence, rows, bytes) values ($1, $2, 0, 0) on conflict do nothing returning sequence",
      [session.id, sequence],
    );
    if (fresh.rowCount === 0) {
      await client.query("rollback");
      // Taken before: the body is read, so the connection it came on can be used again.
      const sent = counted(LANDING_LIMITS.bodyBytes, () => tooLarge("A chunk is at most 8 MB."));
      await pipeline(body, sent.counter, async (source) => {
        for await (const _ of source) {
          // Dropped.
        }
      });
      return { taken: false };
    }
    const columns = session.columns.map((column) => q(column.name)).join(", ");
    const copy = copyIn(
      client,
      `copy vx_landing.${q(stagingName(session.id))} (${columns}) from stdin with (format csv, header match)`,
    );
    const sent = counted(LANDING_LIMITS.bodyBytes, () =>
      tooLarge(
        `A chunk is at most ${LANDING_LIMITS.bodyBytes / 1024 / 1024} MB as sent. Send fewer rows in each.`,
      ),
    );
    const inflated = counted(LANDING_LIMITS.inflatedBytes, () =>
      tooLarge(
        `A chunk is at most ${LANDING_LIMITS.inflatedBytes / 1024 / 1024} MB of CSV once inflated. Send fewer rows in each.`,
      ),
    );
    try {
      if (options.gzip) {
        await pipeline(body, sent.counter, createGunzip(), inflated.counter, copy);
      } else {
        await pipeline(body, sent.counter, inflated.counter, copy);
      }
    } catch (error) {
      // A gzip stream that does not inflate is the chunk's fault, not the session's.
      const code = (error as { code?: string }).code;
      if (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR") {
        throw Object.assign(
          badRequest("The chunk is not gzip: send it gzipped, or without Content-Encoding."),
          {
            chunkOnly: true,
          },
        );
      }
      throw error;
    }
    const rows = Number(copy.rowCount ?? 0);
    const bytes = inflated.seen();
    const totals = await client.query<{ rows: string; bytes: string }>(
      "select coalesce(sum(rows), 0) as rows, coalesce(sum(bytes), 0) as bytes from vx_landing.chunk where session = $1 and sequence <> $2",
      [session.id, sequence],
    );
    const allRows = Number(totals.rows[0]?.rows ?? 0) + rows;
    const allBytes = Number(totals.rows[0]?.bytes ?? 0) + bytes;
    if (allRows > most) {
      throw Object.assign(
        new HttpError(
          413,
          "payload_too_large",
          `The run gave more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written.`,
        ),
        { code: "too_many_rows" },
      );
    }
    if (allBytes > mostBytes) {
      throw Object.assign(
        new HttpError(
          413,
          "payload_too_large",
          `The run gave more than ${kernel.config.limits.landingSessionMbMost.toLocaleString("en-US")} MB of rows, the most one run may land (LANDING_SESSION_MB_MOST). Nothing was written.`,
        ),
        { code: "too_much_data" },
      );
    }
    await client.query(
      "update vx_landing.chunk set rows = $3, bytes = $4 where session = $1 and sequence = $2",
      [session.id, sequence, rows, bytes],
    );
    await client.query("commit");
    await recount(kernel, store, session.id);
    return { taken: true, rows };
  } catch (error) {
    await client.query("rollback").catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    if ((error as { chunkOnly?: boolean }).chunkOnly) throw error;
    if (error instanceof HttpError) {
      // Past a limit of the session's: it fails, before anything is written.
      await failLanding(kernel, session, {
        code: (error as { code?: string }).code ?? "too_many_rows",
        message: error.message,
      });
      throw error;
    }
    const pg = error as { code?: string; message?: string; where?: string };
    if (aboutValues(pg.code) || pg.code === "22P04") {
      const said = valueError(sequence, pg, options.firstRow);
      await failLanding(kernel, session, { code: "bad_value", message: said });
      throw badRequest(said);
    }
    throw error;
  } finally {
    lent.release(broken);
  }
}

/**
 * Postgres's words for a value a chunk's copy refused, with where it was: the column, the chunk,
 * its line, and the row's number in the run when the worker said where the chunk starts.
 */
function valueError(
  sequence: number,
  error: { message?: string; where?: string },
  firstRow?: number,
): string {
  const where = /line (\d+)(?:, column ([^:]+))?/.exec(error.where ?? "");
  const line = where ? Number(where[1]) : undefined;
  const column = where?.[2];
  // Line 1 is the header.
  const row =
    line !== undefined && line > 1 && firstRow !== undefined ? firstRow + line - 2 : undefined;
  const place = [
    row !== undefined ? `row ${row.toLocaleString("en-US")}` : undefined,
    column ? `column "${column}"` : undefined,
    `chunk ${sequence}${line !== undefined ? `, line ${line}` : ""}`,
  ]
    .filter(Boolean)
    .join(", ");
  return `A value the run gave does not fit its column (${place}): ${error.message ?? "refused"}. Nothing was written.`;
}

/** The platform's counts of a session, from its ledger: a chunk whose answer was lost still counts. */
async function recount(kernel: Kernel, store: DataStore, sessionId: string) {
  const found = await sql<{ chunks: string; rows: string; bytes: string }>`
    select count(*) as chunks, coalesce(sum(rows), 0) as rows, coalesce(sum(bytes), 0) as bytes
    from vx_landing.chunk where session = ${sessionId}
  `.execute(store.owner);
  const row = found.rows[0];
  if (!row) return;
  await kernel.db
    .updateTable("landing_session")
    .set({
      chunks: sql`greatest(chunks, ${Number(row.chunks)})`,
      rows: sql`greatest(rows, ${Number(row.rows)})`,
      bytes: sql`greatest(bytes, ${Number(row.bytes)})`,
    })
    .where("id", "=", sessionId)
    .execute();
}

/**
 * Commits a session (decision 0016 §1, §5): every chunk from 1 to `chunks` taken, and the rows the
 * worker counted staged. Its write is then put on the `models` queue, and the worker is done.
 */
export async function commitLanding(
  kernel: Kernel,
  session: LandedRows,
  said: { chunks: number; rows: number },
): Promise<LandedRows> {
  const store = await storeAt(kernel, session.location);
  const ledger = await sql<{ sequence: number; rows: number; bytes: string }>`
    select sequence, rows, bytes from vx_landing.chunk where session = ${session.id} order by sequence
  `.execute(store.owner);
  const now = (await kernel.db
    .selectFrom("landing_session")
    .selectAll()
    .where("id", "=", session.id)
    .executeTakeFirstOrThrow()) as LandedRows;
  // An unlogged table, and its ledger, are emptied when Postgres restarts after a crash (§2).
  if (ledger.rows.length < now.chunks) {
    const lost = {
      code: "landing_lost",
      message:
        "The rows landed for this run were lost when the database restarted. Nothing was written. Run it again.",
    };
    await failLanding(kernel, now, lost);
    throw conflict(lost.message);
  }
  const taken = new Set(ledger.rows.map((row) => Number(row.sequence)));
  const missing: number[] = [];
  for (let at = 1; at <= said.chunks && missing.length < 5; at += 1) {
    if (!taken.has(at)) missing.push(at);
  }
  if (missing.length > 0 || taken.size !== said.chunks) {
    throw badRequest(
      missing.length > 0
        ? `Chunk${missing.length === 1 ? "" : "s"} ${missing.join(", ")} of ${said.chunks} ${missing.length === 1 ? "was" : "were"} not taken. Send ${missing.length === 1 ? "it" : "them"}, then commit again.`
        : `${taken.size} chunks were taken, not ${said.chunks}.`,
    );
  }
  const rows = ledger.rows.reduce((sum, row) => sum + Number(row.rows), 0);
  const bytes = ledger.rows.reduce((sum, row) => sum + Number(row.bytes), 0);
  if (rows !== said.rows) {
    throw badRequest(
      `${rows.toLocaleString("en-US")} rows were staged, not the ${said.rows.toLocaleString("en-US")} the worker counted.`,
    );
  }
  const most = kernel.config.limits.modelRowsMost;
  if (rows > most) {
    const over = {
      code: "too_many_rows",
      message: `The run gave more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written.`,
    };
    await failLanding(kernel, now, over);
    throw new HttpError(413, "payload_too_large", over.message);
  }
  const { MODELS_QUEUE, JOB_SECONDS, runsAtOnce } = await import("../pipelines.js");
  const committed = await kernel.db.transaction().execute(async (trx) => {
    const run = await openRun(
      trx,
      session.model_run_id,
      "This model run has ended, so its rows are not written.",
    );
    const other = await landedOf(
      trx,
      {
        tenantId: session.tenant_id,
        workspaceId: session.workspace_id,
        modelRunId: session.model_run_id,
      },
      session.id,
    );
    if (other) throw conflict(TWICE.message);
    const done = (await trx
      .updateTable("landing_session")
      .set({ status: "committed", chunks: said.chunks, rows, bytes })
      .where("id", "=", session.id)
      .where("status", "=", "open")
      .returningAll()
      .executeTakeFirst()) as LandedRows | undefined;
    if (!done) return undefined;
    // As a SQL model's run is queued (decision 0014 §3), under the workspace's limit.
    const job = await kernel.queue.enqueue(
      MODELS_QUEUE,
      { modelRunId: session.model_run_id, session: session.id },
      {
        group: { id: run.workspace_id, limit: await runsAtOnce(kernel, trx, run.workspace_id) },
        timeoutSeconds: JOB_SECONDS,
      },
      trx,
    );
    await trx
      .updateTable("landing_session")
      .set({ job_id: job })
      .where("id", "=", session.id)
      .execute();
    await trx
      .updateTable("model_run")
      .set({ job_id: job })
      .where("id", "=", session.model_run_id)
      .execute();
    return { ...done, job_id: job };
  });
  if (!committed) {
    // Ended since it was read above: by a copy of this commit, or a cancel. It says which.
    throw ended(
      await kernel.db
        .selectFrom("landing_session")
        .selectAll()
        .where("id", "=", session.id)
        .executeTakeFirstOrThrow(),
    );
  }
  return committed;
}

/** Drops a session at the worker's word: its code stopped before its rows ended. */
export async function abortLanding(kernel: Kernel, session: LandedRows, reason: string) {
  await endSession(kernel, session, "dropped", {
    code: "aborted",
    message: `The run's work stopped before its rows were committed: ${reason.trim() || "no reason was given"}. Nothing was written.`,
  });
  await clearLanding(kernel, session, "dropped").catch((error) =>
    kernel.log.warn({ err: error }, "a landing session could not be cleared"),
  );
}

/** Ends a session that is open, saying why. False when it had already ended. */
async function endSession(
  kernel: Kernel,
  session: { id: string },
  status: "failed" | "dropped",
  error: { code: string; message: string },
): Promise<boolean> {
  const done = await kernel.db
    .updateTable("landing_session")
    .set({ status, ended_at: new Date(), error: JSON.stringify(error) })
    .where("id", "=", session.id)
    .where("status", "=", "open")
    .executeTakeFirst();
  return Number(done.numUpdatedRows) > 0;
}

/**
 * Fails a session and its model run, in the same words (decision 0016 §1: "the session fails …
 * and the model run fails with them"). The derived table was never touched.
 */
export async function failLanding(
  kernel: Kernel,
  session: LandedRows,
  error: { code: string; message: string },
): Promise<void> {
  await endSession(kernel, session, "failed", error);
  await clearLanding(kernel, session, "failed").catch((cleared) =>
    kernel.log.warn({ err: cleared }, "a landing session could not be cleared"),
  );
  const { endLandedModelRun } = await import("../pipelines.js");
  await endLandedModelRun(kernel, session.model_run_id, "failed", error);
}

/**
 * Drops what a session staged, and records that it is gone. With a status, the session is ended
 * with it first, if it is not already (a write that ended, a cancel).
 */
export async function clearLanding(
  kernel: Kernel,
  session: Pick<LandedRows, "id" | "location">,
  status?: "written" | "failed" | "dropped",
  error?: { code: string; message: string },
): Promise<void> {
  if (status) {
    await kernel.db
      .updateTable("landing_session")
      .set({
        status,
        ended_at: new Date(),
        ...(error ? { error: JSON.stringify(error) } : {}),
      })
      .where("id", "=", session.id)
      .where("status", "in", ["open", "committed", "writing"])
      .execute();
  }
  const store = await storeAt(kernel, session.location);
  await dropStaged(store, session.id);
  await kernel.db
    .updateTable("landing_session")
    .set({ cleared_at: new Date() })
    .where("id", "=", session.id)
    .where("cleared_at", "is", null)
    .execute();
}

async function dropStaged(store: DataStore, sessionId: string) {
  await store.owner.transaction().execute(async (trx) => {
    await sql`drop table if exists ${sql.id("vx_landing", stagingName(sessionId))}`.execute(trx);
    await sql`delete from vx_landing.chunk where session = ${sessionId}`.execute(trx);
  });
}

/** Whether each holder's attempt is still going, and how each that is over ended. */
async function holders(
  kernel: Kernel,
  sessions: Pick<LandedRows, "holder_kind" | "holder_id">[],
): Promise<Map<string, { status: string; attempt: number; error: string | null }>> {
  const found = new Map<string, { status: string; attempt: number; error: string | null }>();
  const tasks = sessions.filter((one) => one.holder_kind === "task").map((one) => one.holder_id);
  const runs = sessions.filter((one) => one.holder_kind === "run").map((one) => one.holder_id);
  if (tasks.length > 0) {
    const rows = await kernel.db
      .selectFrom("task")
      .select(["id", "status", "attempt", "error"])
      .where("id", "in", tasks)
      .execute();
    for (const row of rows) {
      found.set(`task:${row.id}`, {
        status: row.status,
        attempt: row.attempt,
        error: (row.error as { message?: string } | null)?.message ?? null,
      });
    }
  }
  if (runs.length > 0) {
    const rows = await kernel.db
      .selectFrom("run")
      .select(["id", "status", "attempt", "error"])
      .where("id", "in", runs)
      .execute();
    for (const row of rows) {
      found.set(`run:${row.id}`, {
        status: row.status,
        attempt: row.attempt,
        error: row.error?.message ?? null,
      });
    }
  }
  return found;
}

/** What a session that lapsed says: its attempt ended before it committed its rows. */
function lapsed(error: string | null): { code: string; message: string } {
  return {
    code: "lapsed",
    message: `The worker's attempt ended before it committed its rows${error ? `: ${error.replace(/\.$/, "")}` : ""}. Nothing was written.`,
  };
}

/**
 * Ends what an attempt that is over left of its landing: its session, if still open, is dropped,
 * and its model run, if nothing else of it is landing or writing and no later attempt will come,
 * fails in the session's words. The job's own ending calls it (#517, #521); the `landing` step
 * finds the rest.
 */
export async function afterLandingAttempt(kernel: Kernel, holder: LandingHolder): Promise<void> {
  const session = await sessionOf(kernel.db, holder);
  if (!session) return;
  await settle(kernel, [session]);
}

/** Sessions whose attempt may be over: each is ended, and its model run with it when it should. */
async function settle(kernel: Kernel, sessions: LandedRows[]): Promise<number> {
  if (sessions.length === 0) return 0;
  const known = await holders(kernel, sessions);
  let ended = 0;
  for (const session of sessions) {
    const holder = known.get(`${session.holder_kind}:${session.holder_id}`);
    const going =
      !!holder &&
      holder.attempt === session.attempt &&
      (holder.status === "running" || holder.status === "queued");
    const run = await kernel.db
      .selectFrom("model_run")
      .select(["status"])
      .where("id", "=", session.model_run_id)
      .executeTakeFirst();
    const runGoing = !!run && ["queued", "running"].includes(run.status);
    let error = session.error;
    if (session.status === "open") {
      if (going && runGoing) continue;
      error = runGoing
        ? lapsed(holder?.error ?? null)
        : {
            code: "run_ended",
            message: "The model run ended while its rows were landing. Nothing was written.",
          };
      if (await endSession(kernel, session, "dropped", error)) ended += 1;
    }
    // The model run fails with the session only once nothing more of it will come: the job is
    // over for good, not waiting for another attempt, and no other session of it is landing or
    // being written.
    const overForGood = !holder || !["queued", "running"].includes(holder.status);
    if (!runGoing || !overForGood) continue;
    const later = await kernel.db
      .selectFrom("landing_session")
      .select("id")
      .where("model_run_id", "=", session.model_run_id)
      .where("id", "<>", session.id)
      .where((eb) =>
        eb.or([
          eb("status", "in", ["open", "committed", "writing", "written"]),
          eb("id", ">", session.id),
        ]),
      )
      .executeTakeFirst();
    if (later) continue;
    const { endLandedModelRun } = await import("../pipelines.js");
    await endLandedModelRun(kernel, session.model_run_id, "failed", error ?? lapsed(null));
  }
  return ended;
}

/**
 * The background step `landing` (decision 0016 §7), each minute on every replica: ends the
 * sessions whose attempt is over, drops what every ended session staged, and drops any staging
 * table no session names that is more than an hour old, on every data store, one replica at a
 * time on each.
 */
export async function sweepLanding(kernel: Kernel): Promise<number> {
  const open = (await kernel.db
    .selectFrom("landing_session")
    .selectAll()
    .where("status", "=", "open")
    .orderBy("id")
    .limit(500)
    .execute()) as LandedRows[];
  // And the last session of each model run still under way that ended without its rows being
  // written (an abort, a lapse): once its job is over for good, the run fails in its words.
  const stopped = (
    await sql<LandedRows>`
    select distinct on (s.model_run_id) s.* from landing_session s
    join model_run m on m.id = s.model_run_id and m.status in ('queued', 'running')
    where s.created_at > now() - interval '2 days'
    order by s.model_run_id, s.id desc
    limit 500
  `.execute(kernel.db)
  ).rows.filter((one) => one.status === "failed" || one.status === "dropped");
  let done = await settle(kernel, [...open, ...stopped]);
  // Ended, or committed for a run that ended without writing them (a write lost with its replica).
  const over = await sql<{ id: string; location: string | null }>`
    select s.id, s.location from landing_session s
    where s.cleared_at is null and (
      s.status in ('written', 'failed', 'dropped')
      or (s.status in ('committed', 'writing') and exists (
        select 1 from model_run m where m.id = s.model_run_id
          and m.status not in ('waiting', 'queued', 'running')
      ))
    )
    order by s.id limit 500
  `.execute(kernel.db);
  for (const session of over.rows) {
    try {
      await clearLanding(kernel, session, "dropped");
      done += 1;
    } catch (error) {
      kernel.log.warn(
        { err: error, session: session.id },
        "a landing session could not be cleared",
      );
    }
  }
  const located = await kernel.db
    .selectFrom("tenant")
    .select(sql<string>`data_location ->> 'ref'`.as("name"))
    .where(sql`data_location ->> 'kind'`, "=", "dedicated")
    .distinct()
    .execute();
  for (const name of [null, ...located.map((row) => row.name)]) {
    try {
      done += await sweepOrphans(kernel, name);
    } catch (error) {
      kernel.log.debug({ err: error }, "a data store's landing tables could not be swept");
    }
  }
  return done;
}

/** When a UUIDv7 was made, from its first 48 bits. */
const madeAt = (id: string) => Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);

/** Drops the staging tables in one store that no session names, or whose session is cleared. */
async function sweepOrphans(kernel: Kernel, location: string | null): Promise<number> {
  const store = await storeAt(kernel, location);
  return store.owner.connection().execute(async (db) => {
    const locked = await sql<{ ok: boolean }>`
      select pg_try_advisory_lock(hashtextextended(${SWEEP_LOCK}, 0)) as ok
    `.execute(db);
    if (!locked.rows[0]?.ok) return 0;
    try {
      const tables = await sql<{ name: string }>`
        select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'vx_landing' and c.relkind = 'r' and c.relname ~ '^s_[0-9a-f]{32}$'
      `.execute(db);
      const ids = tables.rows.map(({ name }) => {
        const hex = name.slice(2);
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      });
      const live = new Set(
        ids.length === 0
          ? []
          : (
              await kernel.db
                .selectFrom("landing_session")
                .select("id")
                .where("id", "in", ids)
                .where("cleared_at", "is", null)
                .execute()
            ).map((row) => row.id),
      );
      let dropped = 0;
      for (const id of ids) {
        if (live.has(id) || Date.now() - madeAt(id) < ORPHAN_MS) continue;
        await dropStaged(store, id);
        dropped += 1;
      }
      // Ledger rows whose table is gone: a sweep that stopped between the two.
      await sql`
        delete from vx_landing.chunk c where not exists (
          select 1 from pg_class t join pg_namespace n on n.oid = t.relnamespace
          where n.nspname = 'vx_landing' and t.relname = 's_' || replace(c.session::text, '-', '')
        )
      `.execute(db);
      return dropped;
    } finally {
      await sql`select pg_advisory_unlock(hashtextextended(${SWEEP_LOCK}, 0))`.execute(db);
    }
  });
}
