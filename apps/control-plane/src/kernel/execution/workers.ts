import { randomBytes } from "node:crypto";
import { newId, sql } from "@volvel/db";
import { noSourceReaderWords, READ_BY_EVERY_WORKER } from "@volvel/manifest";
import {
  type MachineProbe,
  machineName,
  PLANNED_START_MB,
  procProbe,
  Reservations,
} from "@volvel/worker";
import type { FastifyRequest } from "fastify";
import type { Db, Trx } from "../audit.js";
import { badRequest, conflict, unauthenticated } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { hashApiKey } from "../principal.js";
import type { WorkerScope } from "./runs.js";

export const WORKER_TOKEN_PREFIX = "vxw_";

export interface NewCredential {
  tenantId: string;
  workspaceId?: string | null;
  name: string;
  managed?: boolean;
  /** The pool the credential's workers serve. */
  pool?: string | null;
  expiresAt?: Date | null;
}

/** Creates a worker credential. The token is returned once and only its hash is stored. */
export async function createWorkerCredential(db: Db | Trx, input: NewCredential) {
  const token = `${WORKER_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const row = await db
    .insertInto("worker_credential")
    .values({
      id: newId(),
      tenant_id: input.tenantId,
      workspace_id: input.workspaceId ?? null,
      name: input.name,
      prefix: token.slice(0, 12),
      token_hash: hashApiKey(token),
      managed: input.managed ?? false,
      pool: input.pool ?? null,
      expires_at: input.expiresAt ?? null,
      revoked_at: null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { row, token };
}

/** Works out which worker is calling, from its credential. */
export async function resolveWorker(kernel: Kernel, request: FastifyRequest): Promise<WorkerScope> {
  const [scheme, token] = (request.headers.authorization ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token?.startsWith(WORKER_TOKEN_PREFIX)) {
    throw unauthenticated("Send a worker credential: Authorization: Bearer <credential>.");
  }
  const credential = await kernel.db
    .selectFrom("worker_credential")
    .select(["id", "tenant_id", "workspace_id", "pool", "managed", "revoked_at", "expires_at"])
    .where("token_hash", "=", hashApiKey(token))
    .executeTakeFirst();
  if (
    !credential ||
    credential.revoked_at ||
    (credential.expires_at && credential.expires_at <= new Date())
  ) {
    throw unauthenticated("The worker credential is not valid.");
  }
  return {
    credentialId: credential.id,
    tenantId: credential.tenant_id,
    workspaceId: credential.workspace_id,
    pool: credential.pool,
    managed: credential.managed,
  };
}

/**
 * The machine a worker names, as the control plane keeps it. A worker that was started by the
 * control plane or a worker host was told its machine's name and is believed. Any other
 * worker's word is kept apart under its tenant, so that it can only ever speak of machines
 * of its own tenant: it cannot fill, mark full or reserve the memory of one that is shared.
 */
export function machineOf(scope: WorkerScope, machine: MachineClaim): MachineClaim;
export function machineOf(scope: WorkerScope, machine?: MachineClaim): MachineClaim | undefined;
export function machineOf(scope: WorkerScope, machine?: MachineClaim): MachineClaim | undefined {
  if (!machine || scope.managed) return machine;
  // A tenant's own worker can name a new machine in every claim. A tenant keeps a few names; the
  // rest are one more name of its own, so what is kept for machines cannot be grown without end.
  let names = namesOf.get(scope.tenantId);
  if (!names) {
    names = new Set();
    namesOf.set(scope.tenantId, names);
  }
  let name = machine.name;
  if (!names.has(name)) {
    if (names.size >= MACHINES_PER_TENANT) name = "(others)";
    else names.add(name);
  }
  return { ...machine, name: `tenant:${scope.tenantId}/${name}` };
}

/** How many machine names one tenant's own workers may speak of. */
const MACHINES_PER_TENANT = 32;
const namesOf = new Map<string, Set<string>>();

/**
 * Refuses a worker credential that does not hold the job. A job is handed to one worker, and
 * only the credential that worker called with may report on it: another credential of the
 * same tenant cannot finish, fail or read what it was not given. A job whose worker is no
 * longer known is left to whoever the tenant check lets through.
 */
export async function mustHold(db: Db | Trx, scope: WorkerScope, workerId: string | null) {
  if (!workerId) return;
  const holder = await db
    .selectFrom("worker")
    .select("credential_id")
    .where("id", "=", workerId)
    .executeTakeFirst();
  if (holder && holder.credential_id !== scope.credentialId) {
    throw conflict("This job was given to another worker. Its result is not recorded.");
  }
}

/**
 * Records that a worker is alive, and the connectors it said it reads (decision 0023 §9): kept as
 * its claim last said them, null when it never said. The kinds of job it takes are kept too: each
 * of its places asks for its own, so they are what its claims said together.
 */
export async function seeWorker(
  kernel: Kernel,
  scope: WorkerScope,
  workerId: string,
  version?: string,
  machine?: MachineClaim,
  connectors?: readonly string[],
  kinds?: readonly string[],
) {
  const now = new Date();
  const reads = connectors ? [...new Set(connectors)].sort() : null;
  await kernel.db
    .insertInto("worker")
    .values({
      id: workerId,
      credential_id: scope.credentialId,
      tenant_id: scope.tenantId,
      version: version ?? null,
      machine: machine?.name ?? null,
      connectors: reads,
      kinds: kinds ? [...new Set(kinds)].sort() : null,
      last_seen_at: now,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        last_seen_at: now,
        // A heartbeat says nothing of them: what the worker's claim said stands.
        ...(reads ? { connectors: reads } : {}),
        ...(kinds
          ? {
              kinds: sql<string[]>`array(
                select distinct unnest(coalesce(worker.kinds, '{}') || excluded.kinds) order by 1)`,
            }
          : {}),
        ...(machine ? { machine: machine.name } : {}),
      }),
    )
    .execute();
}

/** The connectors a worker reads, from what it said: Postgres only when it said nothing. */
export const readsOf = (connectors: readonly string[] | null | undefined): readonly string[] =>
  connectors ?? READ_BY_EVERY_WORKER;

/**
 * Whether a worker that could take a task of a pool is online, and whether one of them reads the
 * connector: a task waits for the one, and says why when only the other is true (decision 0023 §9).
 */
export async function readersOf(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string; pool: string | null },
  connector: string,
): Promise<{ online: number; reading: number }> {
  const found = await sql<{ online: string; reading: string }>`
    select count(*) as online,
      count(*) filter (
        where coalesce(w.connectors, ${sql.val([...READ_BY_EVERY_WORKER])}::text[])
          @> array[${connector}::text]
      ) as reading
    from worker w join worker_credential c on c.id = w.credential_id
    where w.tenant_id = ${at.tenantId}
      and w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
      and c.revoked_at is null
      and (c.workspace_id is null or c.workspace_id = ${at.workspaceId})
      and c.pool is not distinct from ${at.pool}
  `.execute(db);
  const row = found.rows[0];
  return { online: Number(row?.online ?? 0), reading: Number(row?.reading ?? 0) };
}

/** What a model waits for a worker to do: the read of a data source, or its code. */
export type ModelWork = "extract" | "run";

/** What a run says when workers of its pool are connected, and none of them takes its work. */
export const noTakerWords = (pool: string | null, work: ModelWork) =>
  `The connected workers of the ${pool ? `pool "${pool}"` : "default pool"} do not ${work === "extract" ? "copy tables from data sources" : "run code"}. Upgrade them, or start another worker.`;

/** Whether workers of a pool are connected, and whether one of them takes a kind of work. */
async function takersOf(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string; pool: string | null },
  work: ModelWork,
): Promise<{ online: boolean; taking: boolean }> {
  const found = await sql<{ online: boolean; taking: boolean }>`
    select count(*) > 0 as online,
      coalesce(bool_or(w.kinds is null or ${work} = any(w.kinds)), false) as taking
    from worker w join worker_credential c on c.id = w.credential_id
    where w.tenant_id = ${at.tenantId}
      and w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
      and c.revoked_at is null
      and (c.workspace_id is null or c.workspace_id = ${at.workspaceId})
      and c.pool is not distinct from ${at.pool}
  `.execute(db);
  return found.rows[0] ?? { online: false, taking: false };
}

/** `noTakerWords`, when that is why nobody takes the work. */
export async function noTaker(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string; pool: string | null },
  work: ModelWork,
): Promise<string | undefined> {
  const { online, taking } = await takersOf(db, at, work);
  return online && !taking ? noTakerWords(at.pool, work) : undefined;
}

/** Why work that waits for a worker of a pool has not started, for the page of its run (#1206). */
export async function waitsForWorker(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string; pool: string | null; connector: string | null },
  work: ModelWork,
): Promise<string> {
  const pool = at.pool ? `pool "${at.pool}"` : "default pool";
  const fails = "If no such worker comes in 10 minutes, the run fails.";
  const { online, taking } = await takersOf(db, at, work);
  if (!online) return `No worker of the ${pool} is connected now. ${fails}`;
  if (!taking) return `${noTakerWords(at.pool, work)} ${fails}`;
  if (at.connector && (await readersOf(db, at, at.connector)).reading === 0)
    return `${noSourceReaderWords(at.pool, at.connector)} ${fails}`;
  return `${busyWords(at.pool)} It starts when one of them can take it.`;
}

/** What is known of workers that are there, take such work and have not taken this. */
export const busyWords = (pool: string | null) =>
  `The workers of the ${pool ? `pool "${pool}"` : "default pool"} are busy, their machine has little free memory, or a limit on runs is reached.`;

/**
 * In SQL, whether a worker that takes the work of a row's pool was heard from since a time, for a
 * row of `run` or `task`. A worker that is busy, or that a limit keeps from the row, is heard from:
 * the row waits for its turn. A task that reads a data source waits for one that reads its connector.
 */
export function workerHeardSince(table: "run" | "task", since: Date) {
  const row = sql.ref(table);
  return sql<boolean>`exists (
    select 1 from worker w join worker_credential c on c.id = w.credential_id
    where w.tenant_id = ${row}.tenant_id and w.last_seen_at > ${since} and c.revoked_at is null
      and (c.workspace_id is null or c.workspace_id = ${row}.workspace_id)
      and c.pool is not distinct from ${row}.pool
      and (w.kinds is null or ${table === "task" ? sql`task.kind` : sql`'run'`} = any(w.kinds))
      ${
        table === "task"
          ? sql`and (task.connector is null or coalesce(w.connectors,
              ${sql.val([...READ_BY_EVERY_WORKER])}::text[]) @> array[task.connector])`
          : sql``
      }
  )`;
}

/** The machine a worker says it shares with others, and how many scripts it takes at once. */
export interface MachineClaim {
  name: string;
  slots: number;
  /** Free memory as the worker read it when it asked, and the floor it keeps. */
  availableMb?: number | undefined;
  floorMb?: number | undefined;
  /** What each script the worker is running holds now. */
  scripts?: readonly { runId: string; rssMb: number }[] | undefined;
}

/** What was started on each machine a moment ago, script or worker, whose memory does not show yet. */
const starting = new Map<string, Reservations>();
const OWN_MACHINE = machineName();
/**
 * A script nobody says anything about is counted until it ends, or for this long: by then what
 * it holds can mostly be seen in the machine's free memory.
 */
const SCRIPT_HOLD_MS = 8000;
/**
 * One whose worker says what it holds is counted for what it has yet to take, this long after it
 * was last said: two heartbeats and a little.
 */
const SEEN_HOLD_MS = 25_000;
const WORKER_HOLD_MS = 10_000;

/**
 * Lets go of what is kept for a machine that holds nothing now: no memory spoken for, not found
 * full, no share to wait out. Each is made again when it is next needed. Called when the lists
 * have grown, so the work is paid for by the growth.
 */
function pruneMachines(now = Date.now()): void {
  for (const [name, held] of starting) if (held.mb(now) === 0) starting.delete(name);
  for (const [name, until] of fullUntil) if (until <= now) fullUntil.delete(name);
  for (const [key, until] of shareUntil) if (until <= now) shareUntil.delete(key);
}
const PRUNE_ABOVE = 256;

/** How many entries are kept for machines (for the tests). */
export const machineStateSize = (): number =>
  starting.size + fullUntil.size + shareUntil.size + turns.size;

function startingOn(name: string, now = Date.now()): Reservations {
  if (starting.size > PRUNE_ABOVE && !starting.has(name)) pruneMachines(now);
  let held = starting.get(name);
  if (!held) {
    held = new Reservations(SCRIPT_HOLD_MS);
    starting.set(name, held);
  }
  return held;
}

/** Memory on a machine spoken for by what has just started there. */
export function machineReservedMb(name: string, now = Date.now()): number {
  return starting.get(name)?.mb(now) ?? 0;
}

/**
 * Whether one more script would take the machine below its memory floor, counting what was
 * started there in the last seconds. Every worker of a machine reads the same free memory, so
 * without the count a burst of claims was all granted on the same reading. On the control
 * plane's own machine the memory is read now; elsewhere it is what the worker said.
 */
export function machineShortOfMemory(
  machine: MachineClaim,
  probe: MachineProbe = procProbe,
  now = Date.now(),
): boolean {
  if (machine.floorMb === undefined) return false;
  const own = machine.name === OWN_MACHINE ? probe.memory()?.availableMb : undefined;
  const available = own ?? machine.availableMb;
  if (available === undefined) return false;
  return available - machineReservedMb(machine.name, now) < machine.floorMb;
}

/** The least a script is planned at: a Node process that does nothing holds about this much. */
const LEAST_START_MB = 48;
/** How many scripts' memory is remembered. The oldest is forgotten first. */
const PEAKS_KEPT = 5000;
/** What each script's process held at most in its last runs, as its workers reported it. */
const peaks = new Map<string, number[]>();

/**
 * A script's process held this much at most. A flat 160 MB for every start let two or three
 * scripts run on a machine that had room for six: in the soak of phase 35 a script that slept
 * five seconds in 50 MB was counted at 160 for all five.
 */
export function notePeak(script: string, mb: number | undefined): void {
  if (mb === undefined || !Number.isFinite(mb) || mb <= 0) return;
  const seen = peaks.get(script) ?? [];
  peaks.delete(script);
  peaks.set(script, [...seen.slice(-3), mb]);
  if (peaks.size > PEAKS_KEPT) peaks.delete(peaks.keys().next().value as string);
}

/** Forgets what every script held, as a restart does. For tests. */
export function forgetPeaks(): void {
  peaks.clear();
}

/** Whether anything is remembered of a script: one that is not is looked up among its past runs. */
export function peakKnown(script: string): boolean {
  return peaks.has(script);
}

/** What past runs of a script held, oldest first, as the database kept it. None is remembered as none. */
export function recallPeaks(script: string, mbs: readonly number[]): void {
  if (peaks.has(script)) return;
  peaks.set(script, mbs.filter((mb) => Number.isFinite(mb) && mb > 0).slice(-4));
  if (peaks.size > PEAKS_KEPT) peaks.delete(peaks.keys().next().value as string);
}

/**
 * What one more start of a script is planned at: a quarter over the most its last four runs
 * held, and `PLANNED_START_MB` for one never seen. A worker's word can only lower it to
 * `LEAST_START_MB`, and the memory floor and the guard stand whatever was planned.
 */
export function plannedStartMb(script: string | undefined): number {
  const seen = script === undefined ? undefined : peaks.get(script);
  if (!seen?.length) return PLANNED_START_MB;
  return Math.max(LEAST_START_MB, Math.ceil(Math.max(...seen) * 1.25));
}

/** What each script in progress was planned at, and where, so that what it is seen to hold can be taken off. */
const planned = new Map<
  string,
  { machine: string; mb: number; script?: string; worker?: string }
>();

/** A script was handed to this machine. It is counted until `runEnded`, or until it shows. */
export function noteStarted(
  machine: MachineClaim,
  runId?: string,
  now = Date.now(),
  script?: string,
  workerId?: string,
): void {
  const mb = plannedStartMb(script);
  startingOn(machine.name, now).add(mb, now, runId);
  if (runId) {
    planned.set(runId, {
      machine: machine.name,
      mb,
      ...(script ? { script } : {}),
      ...(workerId ? { worker: workerId } : {}),
    });
  }
}

/**
 * A worker says what its scripts hold now. What a script holds already shows in the machine's
 * free memory, so only the rest of its plan stays counted: counting all of it for a fixed time
 * was too long for a script that sleeps in 50 MB, which kept others waiting, and too short for
 * one that takes ten seconds to reach 300 MB, whose room was given away while it grew (phase 35:
 * fifteen of 24 such scripts were stopped for the machine's memory). One that holds more than
 * its plan raises what the next start of that script is planned at, at once.
 */
export function noteScriptsSeen(
  workerId: string,
  scripts: readonly { runId: string; rssMb: number }[] | undefined,
  now = Date.now(),
): void {
  for (const seen of scripts ?? []) {
    const plan = planned.get(seen.runId);
    // Only the worker a run was handed to speaks for it.
    if (!plan || plan.worker !== workerId || !Number.isFinite(seen.rssMb) || seen.rssMb < 0) {
      continue;
    }
    if (plan.script && seen.rssMb * 1.25 > plan.mb) notePeak(plan.script, seen.rssMb);
    const held = startingOn(plan.machine);
    held.release(seen.runId);
    const left = plan.mb - seen.rssMb;
    if (left > 0) held.add(left, now, seen.runId, SEEN_HOLD_MS);
  }
}

/** A run ended: what was held for it is free again. A script that ends at once holds nothing back. */
export function runEnded(runId: string): void {
  for (const held of starting.values()) held.release(runId);
  planned.delete(runId);
  slotFreed();
}

/** A worker was started on this machine by the control plane. */
export function noteWorkerStarted(name: string, mb: number, now = Date.now()): void {
  startingOn(name).add(mb, now, undefined, WORKER_HOLD_MS);
}

/** A worker that has not been heard from for this long no longer counts as on its machine. */
const MACHINE_PRESENCE = "60 seconds";

/**
 * Whether a machine has room for another job: `room`; `full`, its slots all taken;
 * or `share`, this tenant has had its share while others wait.
 */
export type MachineRoom = "room" | "full" | "share";

/** How long a machine found full is not asked again. A slot freed meanwhile waits that long. */
const FULL_FOR_MS = 250;
/** Claims for each machine in this process, one after another. */
const turns = new Map<string, Promise<void>>();
/** Until when each machine was last found full. */
const fullUntil = new Map<string, number>();

/**
 * How long a tenant found to have had its share of a machine is not asked about again, unless a
 * run ends first. Each of a worker's claims looks once a second, and each look took the machine's
 * turn and a transaction to be told the same: in the soak of phase 35 twelve tenants' workers
 * kept a claim that had room waiting about six seconds behind those that had none.
 */
const SHARE_FOR_MS = 500;
/** Until when each tenant was last found to have had its share of each machine. */
const shareUntil = new Map<string, number>();
const shareKey = (machine: MachineClaim, tenantId: string) => `${machine.name}\n${tenantId}`;

/** Whether this machine was found full a moment ago, so a claim need not ask the database. */
export function machineFull(machine: MachineClaim | undefined, tenantId?: string): boolean {
  return fullBecause(machine, tenantId) !== null;
}

/** Why the machine was lately found to have no room for the tenant, or null: what a claim is spared asking again. */
export function fullBecause(
  machine: MachineClaim | undefined,
  tenantId?: string,
): "slots" | "share" | null {
  if (machine === undefined) return null;
  const now = Date.now();
  if ((fullUntil.get(machine.name) ?? 0) > now) return "slots";
  if (tenantId === undefined) return null;
  const key = shareKey(machine, tenantId);
  const until = shareUntil.get(key);
  if (until === undefined) return null;
  if (until > now) return "share";
  shareUntil.delete(key);
  return null;
}

/** A slot came free somewhere: who had had their share may have room again. */
export function slotFreed(): void {
  shareUntil.clear();
}

/**
 * Runs a claim for a machine once the claims before it in this process are done.
 * A machine's claims are decided one at a time under a database lock; waiting for
 * that lock holds a connection, so dozens of workers waiting for it at once would
 * take every connection the control plane has. Waiting here holds none. A claim
 * that finds the machine full says so, and those after it return without asking;
 * one that finds its tenant has had its share says that, and that tenant's claims do.
 */
export async function onMachine<T>(
  machine: MachineClaim | undefined,
  claim: (noteFull: () => void, noteShare: () => void) => Promise<T>,
  tenantId?: string,
  /** Told when the claim is turned away by what was lately found, without asking again. */
  turnedAway: (reason: "slots" | "share") => Promise<void> | void = () => {},
): Promise<T | undefined> {
  const noteFull = () => {
    if (machine) {
      if (fullUntil.size > PRUNE_ABOVE) pruneMachines();
      fullUntil.set(machine.name, Date.now() + FULL_FOR_MS);
    }
  };
  const noteShare = () => {
    if (machine && tenantId) {
      if (shareUntil.size > PRUNE_ABOVE) pruneMachines();
      shareUntil.set(shareKey(machine, tenantId), Date.now() + SHARE_FOR_MS);
    }
  };
  if (!machine) return claim(noteFull, noteShare);
  const known = fullBecause(machine, tenantId);
  if (known) {
    await turnedAway(known);
    return undefined;
  }
  const previous = turns.get(machine.name) ?? Promise.resolve();
  let release = () => {};
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => mine);
  turns.set(machine.name, tail);
  await previous;
  try {
    const lately = fullBecause(machine, tenantId);
    if (lately) {
      await turnedAway(lately);
      return undefined;
    }
    return await claim(noteFull, noteShare);
  } finally {
    release();
    if (turns.get(machine.name) === tail) turns.delete(machine.name);
  }
}

/**
 * Whether a worker on this machine may take another job for this tenant. Workers
 * on one machine share its slots: the scripts running there, across all of them,
 * never go past it. While others on the machine have work waiting, a tenant takes
 * no more than its fair share, so one busy tenant cannot keep the rest waiting.
 * Decided under a lock per machine, inside the claim's own transaction.
 */
export async function machineHasRoom(
  trx: Trx,
  machine: MachineClaim,
  tenantId: string,
): Promise<MachineRoom> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`machine:${machine.name}`}, 0))`.execute(
    trx,
  );
  const busy = await sql<{ tenant_id: string; n: number }>`
    select w.tenant_id, count(*)::int as n
    from (
      select worker_id from run where status = 'running'
      union all
      select worker_id from task where status = 'running'
    ) busy
    join worker w on w.id = busy.worker_id
    where w.machine = ${machine.name}
    group by w.tenant_id
  `.execute(trx);
  const total = busy.rows.reduce((sum, row) => sum + row.n, 0);
  if (total >= machine.slots) return "full";
  const mine = busy.rows.find((row) => row.tenant_id === tenantId)?.n ?? 0;
  const present = await sql<{ n: number }>`
    select count(distinct tenant_id)::int as n from worker
    where machine = ${machine.name}
      and last_seen_at > now() - ${sql.lit(MACHINE_PRESENCE)}::interval
  `.execute(trx);
  const share = Math.max(1, Math.floor(machine.slots / Math.max(1, present.rows[0]?.n ?? 1)));
  if (mine < share) return "room";
  // Past its share, a tenant may still take a free slot nobody else here is waiting for.
  const othersWaiting = await sql<{ waiting: boolean }>`
    select exists (
      select 1 from worker w
      where w.machine = ${machine.name} and w.tenant_id <> ${tenantId}
        and w.last_seen_at > now() - ${sql.lit(MACHINE_PRESENCE)}::interval
        and (
          exists (
            select 1 from run r
            where r.tenant_id = w.tenant_id and r.status = 'queued'
              and coalesce(r.scheduled_for, r.created_at) <= now()
          )
          or exists (select 1 from task t where t.tenant_id = w.tenant_id and t.status = 'queued')
        )
    ) as waiting
  `.execute(trx);
  return othersWaiting.rows[0]?.waiting ? "share" : "room";
}

/** A worker not heard from for this long is no longer listed. */
export const WORKER_STALE_SECONDS = 90;

/** The queue of scripts that name no pool is shown as this. A pool of that name would look the same. */
export const DEFAULT_POOL_NAME = "default";

/** Whether a pool may be called this: `default` is the pool that is not a record. */
export function assertPoolNameFree(name: string) {
  if (name === DEFAULT_POOL_NAME) {
    throw badRequest(
      `A pool cannot be called ${DEFAULT_POOL_NAME}: that is the name of the queue for scripts that name no pool. Choose another name.`,
    );
  }
}
