import { createHash, randomUUID } from "node:crypto";
import { newId, type RunTable, type Selectable, sql } from "@volvel/db";
import {
  keyOf,
  MODEL_CODE_DEFAULTS,
  MODEL_KIND,
  type ModelBody,
  type PlatformEventName,
  type StepRetries,
  stepLimits,
  validateJson,
} from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { observe } from "../metrics.js";
import { formerPaths, resolveResource } from "../resolve.js";
import { storable, storedText, unstorable } from "../storable.js";
import { traceFor, traceRun } from "../trace.js";
import { bundleManifest, payloadSchemas } from "./bundles.js";
import { summarize } from "./redact.js";
import { servedValues } from "./served.js";
import {
  type MachineClaim,
  machineHasRoom,
  machineShortOfMemory,
  mustHold,
  notePeak,
  noteStarted,
  onMachine,
  peakKnown,
  recallPeaks,
  runEnded,
} from "./workers.js";

/** Input and output above this size go to file storage, and the run keeps a reference. */
export const INLINE_PAYLOAD_BYTES = 256 * 1024;

/** Each workspace has a queue for the default pool, and one more for each named pool its scripts ask for. */
export const queueName = (workspaceId: string, pool?: string | null) =>
  `ws_${workspaceId.replaceAll("-", "")}${pool ? `_p_${pool.replaceAll("-", "_")}` : ""}`;

/** What a script's memory is remembered under: the script of one workspace. */
const scriptKey = (run: { workspace_id: string; script_path: string }) =>
  `${run.workspace_id}:${run.script_path}`;

/** How many of a workspace's latest runs are looked through for what a script held before. */
const PEAK_LOOKBACK_RUNS = 500;

/**
 * What a script held in its last runs, read once for each script after a start: what was known
 * of it is in this process's memory, and a restart forgets that.
 */
async function rememberPeaks(kernel: Kernel, run: { workspace_id: string; script_path: string }) {
  const key = scriptKey(run);
  if (peakKnown(key)) return;
  try {
    const rows = await kernel.db
      .selectFrom(
        kernel.db
          .selectFrom("run")
          .select(["id", "script_path", "peak_memory_mb"])
          .where("workspace_id", "=", run.workspace_id)
          .orderBy("id", "desc")
          .limit(PEAK_LOOKBACK_RUNS)
          .as("recent"),
      )
      .select("peak_memory_mb")
      .where("script_path", "=", run.script_path)
      .where("peak_memory_mb", "is not", null)
      .orderBy("id", "desc")
      .limit(4)
      .execute();
    recallPeaks(key, rows.map((row) => row.peak_memory_mb as number).reverse());
  } catch (error) {
    // Not worth a claim: the script is planned at the flat figure, as one never seen is.
    kernel.log.warn({ err: error }, "what a script held before could not be read");
  }
}

/** Keeps what a run's script held at most, for this process and for the next. */
async function keepPeak(
  kernel: Kernel,
  run: { id: string; tenant_id?: string; workspace_id: string; script_path: string },
  peakMb: number | undefined,
) {
  if (peakMb === undefined || !Number.isFinite(peakMb) || peakMb <= 0) return;
  notePeak(scriptKey(run), peakMb);
  const tenantId = (run as { tenant_id?: string }).tenant_id;
  if (tenantId) {
    kernel.figures.add(tenantId, run.workspace_id, "memory.mb", peakMb);
    kernel.figures.add(tenantId, run.workspace_id, "memory.count");
    kernel.figures.add(tenantId, run.workspace_id, "memory.mb.max", peakMb);
  }
  await kernel.db
    .updateTable("run")
    .set({ peak_memory_mb: Math.min(Math.ceil(peakMb), 1_000_000) })
    .where("id", "=", run.id)
    .execute()
    .catch((error) => kernel.log.warn({ err: error }, "what a script held could not be kept"));
}

export interface ScriptBody {
  entry: string;
  input: object;
  output: object;
  timeoutSeconds: number;
  /** The most memory the script may use, in MB. */
  memoryMb?: number;
  retries: { limit: number; delaySeconds: number; backoff: boolean };
  /** A number for the script as a whole, or a limit for each value of a key in the input. */
  concurrency?: number | { key: string; limit: number };
  /** The worker pool the script runs on. */
  worker?: string;
  uses: {
    connections: string[];
    connectionGroups?: string[];
    secrets: string[];
    variables: string[];
    events?: string[];
    tables?: string[];
    sources?: string[];
  };
  onFailure?: { script?: string; notify?: string };
}

/**
 * A trigger source runs on a worker as a script does: queued, claimed, held to
 * a time limit, and given only what it declared. This is its manifest in a
 * script's shape. It takes any input and is never retried: what it is handed
 * is a request or a tick, and the sender or the next tick is the retry.
 */
export function asScript(manifest: { kind: string; body: unknown }): ScriptBody {
  if (manifest.kind === MODEL_KIND) return modelAsScript(manifest.body as ModelBody);
  if (manifest.kind !== "trigger_source") return manifest.body as ScriptBody;
  const body = manifest.body as {
    entry: string;
    timeoutSeconds?: number;
    worker?: string;
    uses?: { connections?: string[]; secrets?: string[]; variables?: string[] };
  };
  return {
    entry: body.entry,
    input: {},
    output: {},
    timeoutSeconds: body.timeoutSeconds ?? 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    ...(body.worker ? { worker: body.worker } : {}),
    uses: {
      connections: body.uses?.connections ?? [],
      secrets: body.uses?.secrets ?? [],
      variables: body.uses?.variables ?? [],
    },
  };
}

/**
 * A code model in a script's shape (decision 0017 §4): its entry, its limits with the defaults a
 * code model has, its retries (none by default), its pool, and what it may reach. The tables it
 * may read are those in `reads`; it publishes no event.
 */
export function modelAsScript(body: ModelBody): ScriptBody {
  const retries = body.retries;
  return {
    entry: body.entry ?? "",
    input: {},
    output: {},
    timeoutSeconds: body.timeoutSeconds ?? MODEL_CODE_DEFAULTS.timeoutSeconds,
    memoryMb: body.memoryMb ?? MODEL_CODE_DEFAULTS.memoryMb,
    retries: {
      limit: retries?.limit ?? MODEL_CODE_DEFAULTS.retries.limit,
      delaySeconds: retries?.delaySeconds ?? MODEL_CODE_DEFAULTS.retries.delaySeconds,
      backoff: retries?.backoff ?? MODEL_CODE_DEFAULTS.retries.backoff,
    },
    ...(body.worker ? { worker: body.worker } : {}),
    uses: {
      connections: body.uses?.connections ?? [],
      connectionGroups: body.uses?.connectionGroups ?? [],
      secrets: body.uses?.secrets ?? [],
      variables: body.uses?.variables ?? [],
      sources: body.uses?.sources ?? [],
      tables: body.reads ?? [],
      events: [],
    },
  };
}

/** The trigger of a run that previews a code model's draft (decision 0017 §8). */
export const PREVIEW_TRIGGER = "preview";

/** What a preview gives back at most (decision 0017 §8): rows, and their bytes as JSON. */
export const PREVIEW_CAPS = { rows: 100, bytes: 1024 * 1024 } as const;

/** Whether a run is a code model's work: a model run's, or a preview of a model's draft. */
export const isModelWork = (run: {
  model_run_id?: string | null | undefined;
  trigger_type?: string | undefined;
}) => !!run.model_run_id || run.trigger_type === PREVIEW_TRIGGER;

/**
 * What a run executes, from a stored bundle: a script, a trigger source in a script's shape, or,
 * for a model's work (`model`), a code model in a script's shape.
 */
export async function runnable(
  kernel: Kernel,
  bundle: { id: string; storage_key: string },
  path: string,
  model = false,
): Promise<ScriptBody | undefined> {
  if (model) {
    const found = await bundleManifest(kernel, bundle, MODEL_KIND, path);
    return found ? asScript(found) : undefined;
  }
  const found =
    (await bundleManifest(kernel, bundle, "script", path)) ??
    (await bundleManifest(kernel, bundle, "trigger_source", path));
  return found ? asScript(found) : undefined;
}

/** Which trigger a run of a trigger source was started for, and so where its answer goes. */
export interface Relay {
  resourceId: string;
  node: string;
  mode: "webhook" | "poll";
}

/** The most tags one run or flow run carries. */
export const MAX_TAGS = 10;
/** What a tag may look like: short, lower case, no spaces. */
export const TAG_PATTERN = /^[a-z0-9_.:-]{1,64}$/;

export interface StartRun {
  tenantId: string;
  workspaceId: string;
  script: string;
  input: unknown;
  trigger: { type: string; detail?: Record<string, unknown> };
  startedBy: { type: string; id: string | null };
  idempotencyKey?: string | undefined;
  priority?: number | undefined;
  /** Do not start before this time. */
  startAfter?: Date | undefined;
  /** Run the script from this bundle, not the workspace's active one. For steps of a flow run. */
  bundleId?: string | undefined;
  /** The flow step this run belongs to. */
  step?: { flowRunId: string; node: string; item: string } | undefined;
  /**
   * What the step sets of the run's retries and time limit, in place of the script's own. A step's
   * run records the limits it was queued with, and where each came from, in `trigger_detail.limits`.
   */
  limits?: { retries?: StepRetries | undefined; timeoutSeconds?: number | undefined } | undefined;
  /** Tags the run starts with, from its trigger, the run it repeats, or its flow run. */
  tags?: string[] | undefined;
  /**
   * Set when the run is of a trigger source, for a trigger. Only then may a
   * trigger source be run: nobody starts one by hand.
   */
  relay?: Relay | undefined;
  /**
   * For a rerun: the resource of the run it repeats. The start is refused when the path now
   * names another script.
   */
  sameResource?: string | undefined;
  /**
   * For a step: the key it starts under when an earlier run that is not this step's has
   * `idempotencyKey`. Such a run was kept before the keys of callers had a space of their own.
   */
  keyIfTaken?: string | undefined;
}

/** Refuses an input that cannot be stored, naming where, so that a start answers 400 and not 500. */
export function refuseUnstorable(input: unknown): void {
  const found = unstorable(input);
  if (found) {
    throw badRequest(
      `The input has text Volvel cannot store, at ${found}: a null character, or half of a character. Remove it and send again.`,
    );
  }
}

/** Keeps a small payload for the row, and puts a large one in file storage. */
export async function storePayload(
  kernel: Kernel,
  runId: string,
  name: string,
  value: unknown,
  folder = "runs",
) {
  const text = JSON.stringify(storable(value ?? null));
  if (Buffer.byteLength(text) <= INLINE_PAYLOAD_BYTES) return { inline: text, ref: null };
  const ref = `${folder}/${runId}/${name}.json`;
  await kernel.storage.put(ref, text, "application/json");
  return { inline: null, ref };
}

/** A run's input or output, wherever it is stored. */
export async function readPayload(
  kernel: Kernel,
  inline: unknown,
  ref: string | null,
): Promise<unknown> {
  if (ref === null) return inline ?? null;
  return JSON.parse((await kernel.storage.get(ref)).toString("utf8"));
}

/**
 * Creates a run and queues it, in the caller's transaction. Starting again
 * with the same idempotency key returns the first run.
 */
/** A key value longer than this is replaced by its hash: a lane is a name, not a payload. */
const MAX_KEY_LENGTH = 200;

/**
 * Which lane a run waits in, when its script limits how many run at once: the
 * script's own, or the script's for one value of a key in the input. The key's
 * value is kept on the run, to be shown; a missing one is the empty key, a lane
 * shared by every run without one.
 */
export function laneOf(
  resourceId: string,
  concurrency: ScriptBody["concurrency"],
  input: unknown,
): { group: string; limit: number; key?: string } | undefined {
  if (!concurrency) return undefined;
  if (typeof concurrency === "number") return { group: resourceId, limit: concurrency };
  let value: unknown = { input };
  for (const field of concurrency.key.split(".")) {
    value =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)[field]
        : undefined;
  }
  let key =
    value === undefined || value === null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (key.length > MAX_KEY_LENGTH) {
    key = `sha256:${createHash("sha256").update(key).digest("hex")}`;
  }
  return { group: `${resourceId}:${key}`, limit: concurrency.limit, key };
}

/**
 * What starting a script would refuse, found out without starting it: it is in the bundle, and the
 * input is what its schema takes. A page's action asks this before its data is saved, and a start
 * asks it again.
 */
export async function checkRunStart(kernel: Kernel, trx: Trx | Kernel["db"], request: StartRun) {
  const workspace = await trx
    .selectFrom("workspace")
    .select(["id", "active_bundle_id"])
    .where("id", "=", request.workspaceId)
    .where("tenant_id", "=", request.tenantId)
    .executeTakeFirst();
  if (!workspace) throw notFound("The workspace");
  const bundleId = request.bundleId ?? workspace.active_bundle_id;
  // Asked for by a path it had before it was renamed, it still runs while the alias lasts.
  const found = request.bundleId
    ? undefined
    : await resolveResource(trx, request.workspaceId, request.script, {
        kind: request.relay ? "trigger_source" : "script",
      });
  const alias = found?.alias;
  if (found?.via === "alias") request = { ...request, script: found.resource.path };
  const script =
    found?.resource ??
    (await trx
      .selectFrom("resource")
      .select(["id", "body"])
      .where("workspace_id", "=", request.workspaceId)
      .where("kind", "=", request.relay ? "trigger_source" : "script")
      .where("path", "=", request.script)
      .executeTakeFirst());
  let resource: { id: string } | undefined = script;
  let body = script
    ? asScript({ kind: request.relay ? "trigger_source" : "script", body: script.body })
    : undefined;
  if (request.bundleId) {
    // A step of a flow run uses the script as it was in the flow run's own bundle.
    const bundle = await trx
      .selectFrom("bundle")
      .select(["id", "storage_key"])
      .where("id", "=", request.bundleId)
      .where("workspace_id", "=", request.workspaceId)
      .executeTakeFirst();
    const pinned = bundle
      ? await bundleManifest(kernel, bundle, "script", request.script)
      : undefined;
    body = pinned?.body as unknown as ScriptBody | undefined;
    // The script may have been renamed since that bundle, or its path given to another:
    // the key in the bundle says which resource it is.
    if (pinned) {
      resource = await trx
        .selectFrom("resource")
        .select("id")
        .where("workspace_id", "=", request.workspaceId)
        .where("kind", "=", "script")
        .where("key", "=", keyOf(pinned))
        .executeTakeFirst();
    }
  }
  if (!body || !bundleId) {
    throw notFound(`The script ${request.script}`);
  }
  // A script that is no longer in the registry still runs, from its bundle, and waits in a lane of its own.
  const resourceId = resource?.id ?? null;

  const issues = validateJson(body.input, request.input ?? {}, "/input");
  if (issues.length > 0) throw badRequest("The input does not match the script's schema.", issues);
  return { request, body, bundleId, resourceId, alias };
}

/**
 * The prefixes of the keys Volvel starts runs with itself: a flow's step, a schedule, a poll, an
 * event, a trigger source's output, a form, an alert, and the keys of callers by their source.
 */
export const KEY_PREFIXES = [
  "flow:",
  "schedule:",
  "poll:",
  "event:",
  "source:",
  "form:",
  "alert:",
  "mcp:",
  "assistant:",
  "api:",
  "hook:",
] as const;

/**
 * The key a run is kept by, for a key a caller sent: in a space of its own for each source and
 * caller (`api:<who>:<key>`, `hook:<trigger>:<node>:<key>`), so the same key from someone else, or
 * from another webhook, starts its own run, and no caller's key is one Volvel uses for its own
 * starts. A key that begins as Volvel's own keys do is refused.
 */
export function callerKey(
  source: "api" | "hook",
  owner: string,
  key: string | undefined,
): string | undefined {
  if (key === undefined) return undefined;
  const lower = key.toLowerCase();
  const taken = KEY_PREFIXES.find((prefix) => lower.startsWith(prefix));
  if (taken) {
    throw badRequest(
      `An idempotency key cannot begin with "${taken}": Volvel reserves that prefix.`,
      [{ path: "/idempotencyKey", message: `may not begin with "${taken}"` }],
    );
  }
  return `${source}:${owner}:${key}`;
}

/**
 * The key a caller sees for a run: the key as the caller sent it, without the space Volvel keeps it
 * in (`api:<who>:`, `hook:<trigger>:<node>:`, `mcp:<who>:`). A key Volvel made for its own start
 * (`flow:`, `schedule:` and the others in `KEY_PREFIXES`) is shown as it is kept. A caller's key can
 * never begin with one of those prefixes, so a shown key that does was made by Volvel.
 */
export function shownKey(kept: string): string {
  const parts = kept.split(":");
  if ((parts[0] === "api" || parts[0] === "mcp") && parts.length >= 3) {
    return parts.slice(2).join(":");
  }
  if (parts[0] === "hook" && parts.length >= 4) return parts.slice(3).join(":");
  return kept;
}

/**
 * Whether an earlier run or flow run with the same key was started for the same thing: for a step,
 * by the same flow run, step and item; otherwise by no flow run and the same kind of trigger. A key
 * is reused only then, so no other start can stand in for a step or a trigger's run.
 */
export function sameStart(
  earlier: {
    flowRunId: string | null;
    node: string | null;
    item: string | null;
    triggerType: string;
  },
  wanted: {
    step?: { flowRunId: string; node: string; item: string } | undefined;
    triggerType: string;
  },
): boolean {
  if (wanted.step) {
    return (
      earlier.flowRunId === wanted.step.flowRunId &&
      earlier.node === wanted.step.node &&
      earlier.item === wanted.step.item
    );
  }
  return earlier.flowRunId === null && earlier.triggerType === wanted.triggerType;
}

/**
 * Makes a start with a key wait for another with the same key in the same workspace, until that one
 * commits. Without it, two that came at once both found no earlier run, and the second was refused
 * by the database in place of being answered with the first (#1031). Taken before looking for the
 * earlier run, and held until the transaction ends. A start with no key takes none.
 */
export async function holdKey(trx: Trx, workspaceId: string, key: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`start:${workspaceId}:${key}`}, 0))`.execute(
    trx,
  );
}

/** The keys a start may be kept by, in the order they are tried, each held before it is looked for. */
export async function* heldKeys(
  trx: Trx,
  request: {
    workspaceId: string;
    idempotencyKey?: string | undefined;
    keyIfTaken?: string | undefined;
  },
) {
  if (request.idempotencyKey === undefined) return;
  for (const key of [request.idempotencyKey, request.keyIfTaken]) {
    if (!key) continue;
    await holdKey(trx, request.workspaceId, key);
    yield key;
  }
}

export async function startRun(kernel: Kernel, trx: Trx, startRequest: StartRun) {
  const { request, body, bundleId, resourceId, alias } = await checkRunStart(
    kernel,
    trx,
    startRequest,
  );
  // A rerun starts the script that ran: not another that has its path now.
  if (request.sameResource !== undefined && request.sameResource !== resourceId) {
    throw conflict(
      `The script that ran is no longer at ${request.script}: another script has that path now. Start the script by its new path.`,
    );
  }
  let key = request.idempotencyKey ?? randomUUID();
  const formerScripts =
    request.idempotencyKey !== undefined && resourceId ? await formerPaths(trx, resourceId) : [];
  for await (const candidate of heldKeys(trx, request)) {
    key = candidate;
    const earlier = await trx
      .selectFrom("run")
      .selectAll()
      .where("workspace_id", "=", request.workspaceId)
      // The same request sent again after the script was renamed finds its first run.
      .where("script_path", "in", [request.script, ...formerScripts])
      .where("idempotency_key", "=", key)
      .executeTakeFirst();
    if (!earlier) break;
    const same = sameStart(
      {
        flowRunId: earlier.flow_run_id,
        node: earlier.step_node,
        item: earlier.step_item,
        triggerType: earlier.trigger_type,
      },
      { step: request.step, triggerType: request.trigger.type },
    );
    if (same) return { created: false, run: earlier, alias };
    // A step whose key an older run has starts under its other key.
    if (candidate === request.keyIfTaken || !request.keyIfTaken) {
      throw conflict(
        `Another run of ${request.script} was started with the same idempotency key. This one was not started.`,
      );
    }
  }

  const lane = laneOf(resourceId ?? bundleId, body.concurrency, request.input ?? {});
  // A step may set its own retries and time limit; what it leaves is the script's.
  const limits = stepLimits(request.limits ?? {}, {
    retries: body.retries,
    timeoutSeconds: body.timeoutSeconds,
  });
  const id = newId();
  // A step's run is part of its flow run's trace; any other, of the request that asked for it.
  const flowRun = request.step
    ? await trx
        .selectFrom("flow_run")
        .select("trace_id")
        .where("id", "=", request.step.flowRunId)
        .executeTakeFirst()
    : undefined;
  const trace = traceFor(
    request.step ? { traceId: flowRun?.trace_id ?? null, ...request.step } : undefined,
  );
  refuseUnstorable(request.input);
  const input = await storePayload(kernel, id, "input", request.input ?? {});
  const jobId = await kernel.queue.enqueue(
    queueName(request.workspaceId, body.worker),
    { runId: id, limitSeconds: limits.timeoutSeconds },
    {
      priority: request.priority ?? 0,
      retryLimit: limits.retries,
      retryDelaySeconds: limits.delaySeconds,
      backoff: limits.backoff,
      // The worker ends a run at its limit and says so. The queue gives up on the job only later,
      // for a worker that is gone: had it given up at the limit itself, the two raced, and when the
      // queue won the worker's report was refused and the run was failed for a reason not its own.
      timeoutSeconds: limits.timeoutSeconds + LIMIT_GRACE_SECONDS,
      ...(request.startAfter ? { startAfter: request.startAfter } : {}),
      ...(lane ? { group: { id: lane.group, limit: lane.limit } } : {}),
    },
    trx,
  );
  const run = await trx
    .insertInto("run")
    .values({
      id,
      tenant_id: request.tenantId,
      workspace_id: request.workspaceId,
      resource_id: resourceId,
      pool: body.worker ?? null,
      script_path: request.script,
      bundle_id: bundleId,
      flow_run_id: request.step?.flowRunId ?? null,
      step_node: request.step?.node ?? null,
      step_item: request.step?.item ?? null,
      status: "queued",
      max_attempts: limits.retries + 1,
      queue_job_id: jobId,
      priority: request.priority ?? 0,
      trigger_type: request.trigger.type,
      trigger_detail: JSON.stringify({
        ...(request.trigger.detail ?? {}),
        ...(request.relay ? { relay: request.relay } : {}),
        // A step's run says what it was held to, and whether the step or the script said so.
        ...(request.step ? { limits } : {}),
      }),
      started_by_type: request.startedBy.type,
      started_by_id: request.startedBy.id,
      idempotency_key: key,
      input: input.inline,
      input_ref: input.ref,
      scheduled_for: request.startAfter ?? null,
      tags: [...new Set(request.tags ?? [])].slice(0, MAX_TAGS),
      concurrency_key: lane?.key ?? null,
      ...trace,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { created: true, run, alias };
}

export interface WorkerScope {
  credentialId: string;
  tenantId: string;
  workspaceId: string | null;
  /** The pool this worker serves. Null for the default pool. */
  pool: string | null;
  /** Whether the control plane or a worker host started this worker and named its machine. */
  managed?: boolean;
}

class ClaimAbandoned extends Error {}

let rotation = 0;

/**
 * Gives a worker the next job it may run, or null. Each workspace's limit is
 * checked and the job taken under one lock, so two workers cannot both take
 * the last slot. If the worker disconnects while waiting, nothing is claimed.
 */
export async function claimRun(
  kernel: Kernel,
  scope: WorkerScope,
  workerId: string,
  /** Says whether the worker has gone away. A job is never handed to a worker that has. */
  abandoned: () => boolean = () => false,
  /** The machine the worker shares with others, whose slots it must keep within. */
  machine?: MachineClaim,
) {
  // A machine that says what memory it has is handed a script only where one more fits.
  if (machine && machineShortOfMemory(machine)) {
    if (await runDue(kernel.db, scope.tenantId, scope.workspaceId ?? null, scope.pool)) {
      kernel.figures.add(scope.tenantId, scope.workspaceId ?? null, "wait.memory");
    }
    return null;
  }
  const run =
    (await onMachine(
      machine,
      async (noteFull, noteShare) => {
        if (machine && machineShortOfMemory(machine)) return undefined;
        const claimed = await claimNext(
          kernel,
          scope,
          workerId,
          abandoned,
          machine,
          noteFull,
          noteShare,
        );
        if (machine && claimed) {
          await rememberPeaks(kernel, claimed.run);
          noteStarted(machine, claimed.run.id, Date.now(), scriptKey(claimed.run), workerId);
        }
        return claimed;
      },
      scope.tenantId,
      // Turned away by what was lately found of the machine: a wait all the same, if one was due.
      async (reason) => {
        if (await runDue(kernel.db, scope.tenantId, scope.workspaceId ?? null, scope.pool)) {
          kernel.figures.add(
            scope.tenantId,
            scope.workspaceId ?? null,
            reason === "share" ? "wait.share" : "wait.slots",
          );
        }
      },
    )) ?? null;
  return run;
}

/**
 * How much longer than a run's limit the queue holds its job: the worker's own ending of the run
 * (a signal, three seconds before it is killed, its logs, its report) comes first.
 */
export const LIMIT_GRACE_SECONDS = 30;

/**
 * Whether a run is due and not taken, in the workspace or (with none) anywhere in the tenant, for
 * the worker's pool: a claim turned away counts as a wait only when something was waiting (#30).
 */
async function runDue(
  db: Db | Trx,
  tenantId: string,
  workspaceId: string | null,
  pool: string | null | undefined,
): Promise<boolean> {
  let query = db
    .selectFrom("run")
    .select(sql`1`.as("one"))
    .where("tenant_id", "=", tenantId)
    .where("status", "=", "queued")
    .where(sql<boolean>`coalesce(scheduled_for, created_at) <= now()`)
    .where(sql<boolean>`pool is not distinct from ${pool ?? null}`);
  if (workspaceId) query = query.where("workspace_id", "=", workspaceId);
  return (await query.limit(1).executeTakeFirst()) !== undefined;
}

async function claimNext(
  kernel: Kernel,
  scope: WorkerScope,
  workerId: string,
  abandoned: () => boolean,
  machine: MachineClaim | undefined,
  noteFull: () => void,
  noteShare: () => void = () => {},
) {
  let query = kernel.db
    .selectFrom("workspace")
    .select(["id", "concurrency_limit"])
    .where("tenant_id", "=", scope.tenantId)
    // A workspace runs what it deployed; one with nothing deployed yet may still have test
    // runs of drafts or of a local build, which run from a bundle of their own.
    .where((eb) =>
      eb.or([
        eb("active_bundle_id", "is not", null),
        eb.exists(
          eb
            .selectFrom("run")
            .select(sql`1`.as("one"))
            .whereRef("run.workspace_id", "=", "workspace.id")
            .where("run.status", "=", "queued"),
        ),
      ]),
    );
  if (scope.workspaceId) query = query.where("id", "=", scope.workspaceId);
  const workspaces = await query.orderBy("id").execute();
  // Start from a different workspace each time, so none waits behind a busy one.
  rotation += 1;
  const start = workspaces.length > 0 ? rotation % workspaces.length : 0;
  const ordered = [...workspaces.slice(start), ...workspaces.slice(0, start)];

  for (const workspace of ordered) {
    for (;;) {
      const outcome = await kernel.db
        .transaction()
        .execute(async (trx) => {
          // A claim holds its machine's turn while it waits. Whatever it waits for, it does
          // not wait for long: one that could not get a lock is asked again by its worker.
          await sql`set local lock_timeout = '15s'`.execute(trx);
          await sql`select pg_advisory_xact_lock(hashtextextended(${workspace.id}, 0))`.execute(
            trx,
          );
          const running = await trx
            .selectFrom("run")
            .select((eb) => eb.fn.countAll<string>().as("n"))
            .where("workspace_id", "=", workspace.id)
            .where("status", "=", "running")
            .executeTakeFirstOrThrow();
          if (Number(running.n) >= workspace.concurrency_limit) {
            if (await runDue(trx, scope.tenantId, workspace.id, scope.pool)) {
              kernel.figures.add(scope.tenantId, workspace.id, "wait.workspace_limit");
            }
            return "full" as const;
          }
          if (machine) {
            const room = await machineHasRoom(trx, machine, scope.tenantId);
            if (room === "full") noteFull();
            if (room === "share") noteShare();
            if (room !== "room") {
              if (await runDue(trx, scope.tenantId, workspace.id, scope.pool)) {
                kernel.figures.add(
                  scope.tenantId,
                  workspace.id,
                  room === "share" ? "wait.share" : "wait.slots",
                );
              }
              return "machine" as const;
            }
          }

          const queue = queueName(workspace.id, scope.pool);
          const job = await kernel.queue.claim<{ runId: string; limitSeconds?: number }>(
            queue,
            trx,
          );
          if (!job) return "empty" as const;
          const run = await trx
            .selectFrom("run")
            .selectAll()
            .where("id", "=", job.data.runId)
            .forUpdate()
            .executeTakeFirst();
          if (
            !run ||
            run.status === "succeeded" ||
            run.status === "failed" ||
            run.status === "cancelled"
          ) {
            // The run ended some other way. Drop the job and look again.
            await kernel.queue.complete(queue, job.id, undefined, trx);
            return "stale" as const;
          }
          const now = new Date();
          const updated = await trx
            .updateTable("run")
            .set({
              status: "running",
              attempt: job.attempt,
              queue_job_id: job.id,
              worker_id: workerId,
              started_at: run.started_at ?? now,
              last_heartbeat_at: now,
            })
            .where("id", "=", run.id)
            .returningAll()
            .executeTakeFirstOrThrow();
          // A code model's run is taken by a worker: its model run is running from now
          // (decision 0017 §4). Each attempt starts from nothing, so what it read is counted again.
          if (run.model_run_id) {
            await trx
              .updateTable("model_run")
              .set({
                status: "running",
                started_at: sql`coalesce(started_at, now())`,
                rows_read: null,
              })
              .where("id", "=", run.model_run_id)
              .where("status", "in", ["queued", "running"])
              .execute();
          }
          // Checked last, inside the transaction: rolling back leaves the job unclaimed.
          if (abandoned()) throw new ClaimAbandoned();
          return {
            run: updated,
            // A job queued before its limit was carried in its data has its limit as its expiry.
            timeoutSeconds: job.data.limitSeconds ?? job.timeoutSeconds,
            before: { attempt: run.attempt, started_at: run.started_at },
          };
        })
        .catch((error) => {
          if (error instanceof ClaimAbandoned) return "abandoned" as const;
          // lock_not_available: nothing is handed out this time.
          if ((error as { code?: string }).code === "55P03") {
            kernel.log.warn({ workspaceId: workspace.id }, "a claim gave up waiting for a lock");
            return "empty" as const;
          }
          throw error;
        });
      if (outcome === "abandoned") return null;
      // The machine is full whichever workspace the job would come from.
      if (outcome === "machine") return null;
      if (outcome === "stale") continue;
      if (outcome === "full" || outcome === "empty") break;
      if (outcome.run.model_run_id) {
        const { markTakenModelRun } = await import("../code-models.js");
        await markTakenModelRun(kernel, outcome.run);
      }
      return outcome;
    }
  }
  return null;
}

/** A run that was claimed, and what the claim changed of it. */
export type ClaimedRun = NonNullable<Awaited<ReturnType<typeof claimRun>>>;

/** Counts a claimed run as started. Called once the worker is given all it needs to run it. */
export function countStarted(kernel: Kernel, { run, before }: ClaimedRun): void {
  kernel.figures.add(run.tenant_id, run.workspace_id, "runs.started");
  // A first attempt waited from when it was due; a retry's wait is its backoff.
  if (before.started_at) return;
  const due = run.scheduled_for ?? run.created_at;
  observe.runClaimed(kernel.metrics, { workspace_id: run.workspace_id, due });
  const waited = Math.max(0, Date.now() - due.getTime());
  kernel.figures.add(run.tenant_id, run.workspace_id, "queue_wait.ms", waited);
  kernel.figures.add(run.tenant_id, run.workspace_id, "queue_wait.count");
  kernel.figures.add(run.tenant_id, run.workspace_id, "queue_wait.ms.max", waited);
}

/** How long a run waits that was put back, so that runs behind it are handed out before it. */
const PUT_BACK_SECONDS = 30;

/** What a run says that was put back in line. */
export const STORAGE_SILENT = "The file storage did not answer. The run waits and is tried again.";

/**
 * Puts a claimed run back in line because the file storage does not answer. No worker was given
 * it, so the attempt does not count. Nothing changes when the run is not this claim's any more: it
 * was canceled in the meantime, or the queue took it back.
 */
export async function putBackRun(kernel: Kernel, { run, before }: ClaimedRun): Promise<void> {
  runEnded(run.id);
  const back = kernel.db.transaction().execute(async (trx) => {
    // The job first and then the run, as a claim, a report and a cancel take them.
    const queue = queueName(run.workspace_id, run.pool);
    const job = { id: run.queue_job_id as string, attempt: run.attempt };
    if (!(await kernel.queue.putBack(queue, job, PUT_BACK_SECONDS, trx))) throw attemptOver();
    const { numUpdatedRows } = await trx
      .updateTable("run")
      .set({
        status: "queued",
        worker_id: null,
        ...before,
        error: JSON.stringify({ message: STORAGE_SILENT }),
      })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .where("attempt", "=", run.attempt)
      .where("worker_id", "=", run.worker_id)
      .executeTakeFirst();
    if (numUpdatedRows === 0n) throw attemptOver();
    // A model whose first claim was taken back waits for a worker again, and its page says so.
    if (run.model_run_id && !before.started_at) {
      await trx
        .updateTable("model_run")
        .set({ status: "queued", started_at: null })
        .where("id", "=", run.model_run_id)
        .where("status", "=", "running")
        .execute();
    }
  });
  await back.catch((error) => {
    if (!(error instanceof HttpError)) throw error;
  });
}

/** The run a worker is reporting on, if it is still that worker's to report on. */
export async function activeRun(db: Db | Trx, scope: WorkerScope, runId: string, attempt: number) {
  let query = db
    .selectFrom("run")
    .selectAll()
    .where("id", "=", runId)
    .where("tenant_id", "=", scope.tenantId);
  if (scope.workspaceId) query = query.where("workspace_id", "=", scope.workspaceId);
  const run = await query.executeTakeFirst();
  if (!run) throw notFound("The run");
  if (run.status !== "running" || run.attempt !== attempt) {
    throw attemptOver();
  }
  await mustHold(db, scope, run.worker_id);
  return run;
}

const attemptOver = () =>
  conflict("This attempt is no longer in progress. Its result is not recorded.");

/**
 * Ends an attempt that succeeded. The run and its job end in one transaction, and only while the
 * run is running on this attempt: a report that was cut off anywhere before can be sent again, and
 * one that comes after a cancel or a next attempt changes nothing. The transaction takes the job
 * first and then the run, as a claim and a cancel do.
 */
export async function completeRun(
  kernel: Kernel,
  scope: WorkerScope,
  runId: string,
  attempt: number,
  output: unknown,
  peakMb?: number,
) {
  const run = await activeRun(kernel.db, scope, runId, attempt);
  runEnded(runId);
  await keepPeak(kernel, run, peakMb);
  // Stored before the transaction, which is not held open while a large output is sent. Each
  // attempt has a name of its own: a late report does not write over the output of the next one.
  const stored = await storePayload(kernel, run.id, `output-${attempt}`, output);
  const schemas = await payloadSchemas(kernel, run.bundle_id, run.script_path);
  const known = await servedValues(kernel, kernel.db, run);
  const finishedAt = new Date();
  const ending = kernel.db.transaction().execute(async (trx) => {
    const taken = await kernel.queue.complete(
      queueName(run.workspace_id, run.pool),
      run.queue_job_id as string,
      undefined,
      trx,
    );
    if (!taken) throw attemptOver();
    const { numUpdatedRows } = await trx
      .updateTable("run")
      .set({
        status: "succeeded",
        output: stored.inline,
        output_ref: stored.ref,
        output_summary: summarize(output, schemas.output, 200, known),
        error: null,
        finished_at: finishedAt,
        // Cleared by the transaction that starts what the answer asks for (`relaySource`).
        ...(run.trigger_detail?.relay ? { relay_pending_since: finishedAt } : {}),
      })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .where("attempt", "=", attempt)
      .executeTakeFirst();
    // The job is another attempt's: it goes on.
    if (numUpdatedRows === 0n) throw attemptOver();
  });
  await ending.catch(async (error) => {
    if (error instanceof HttpError) await dropRefused(kernel, run.id, stored.ref);
    throw error;
  });
  await afterSucceeded(kernel, { ...run, finished_at: finishedAt }, output);
}

/** What follows a run that succeeded. Called once its transaction committed. */
async function afterSucceeded(kernel: Kernel, run: Selectable<RunTable>, output: unknown) {
  // Passing a trigger source's answer on may fail the run, so what it came to is counted and
  // traced once that is known: never "succeeded" for a run that then failed.
  await afterRun(kernel, run, "succeeded", output, (status, message) => {
    observe.runEnded(kernel.metrics, run, status);
    countEnded(kernel, run, status === "succeeded" ? "runs.succeeded" : "runs.failed");
    traceRun(kernel, run, status, message);
  });
}

/** How long an answer waits before a sweep passes it on: the replica that has it comes first. */
const ANSWER_WAIT_MS = 30_000;
/** How long an answer is tried before its source's run fails and says so. */
const ANSWER_TRIED_MS = 60 * 60_000;

/**
 * Passes on the answers of trigger sources that were not passed on as their runs ended, because the
 * database failed or the replica stopped at that moment (#1040). Safe on every replica at once: an
 * answer is taken by one of them. Returns how many it passed on, or gave up on.
 */
export async function passOnAnswers(kernel: Kernel, now = Date.now()): Promise<number> {
  const waiting = await kernel.db
    .selectFrom("run")
    .selectAll()
    .where("relay_pending_since", "<", new Date(now - ANSWER_WAIT_MS))
    .orderBy("relay_pending_since")
    .limit(50)
    .execute();
  let settled = 0;
  for (const run of waiting) {
    try {
      await afterSucceeded(kernel, run, await readPayload(kernel, run.output, run.output_ref));
    } catch (error) {
      kernel.log.warn({ err: error, run: run.id }, "a trigger source's answer still waits");
    }
    const { relay_pending_since: since } = (await kernel.db
      .selectFrom("run")
      .select("relay_pending_since")
      .where("id", "=", run.id)
      .executeTakeFirst()) ?? { relay_pending_since: null };
    if (since && since.getTime() < now - ANSWER_TRIED_MS) {
      const { failSourceRun } = await import("./triggers.js");
      const message =
        "Volvel could not pass on what the source gave, and stopped trying after an hour. Nothing was started.";
      if (!(await failSourceRun(kernel, run.id, message))) continue;
      await announceEnd(kernel, run, "failed", { message }, (status, said) => {
        observe.runEnded(kernel.metrics, run, status);
        countEnded(kernel, run, "runs.failed");
        traceRun(kernel, run, status, said);
      });
    } else if (since) continue;
    settled += 1;
  }
  return settled;
}

/** Removes the output stored for a report that was refused, unless the run ended with it. */
async function dropRefused(kernel: Kernel, runId: string, ref: string | null) {
  if (!ref) return;
  const run = await kernel.db
    .selectFrom("run")
    .select("output_ref")
    .where("id", "=", runId)
    .executeTakeFirst();
  if (run?.output_ref !== ref) await kernel.storage.remove(ref).catch(() => {});
}

export interface EndedRun {
  id: string;
  tenant_id: string;
  workspace_id: string;
  script_path: string;
  flow_run_id: string | null;
  trigger_detail: Record<string, unknown>;
  trigger_type?: string;
  attempt?: number;
  /** A code model's run: its end ends its model run, not a script's (decision 0017 §4). */
  model_run_id?: string | null;
}

/** What follows a run reaching its end: its flow moves on, and the platform says so. */
async function afterRun(
  kernel: Kernel,
  run: EndedRun,
  reportedStatus: "succeeded" | "failed",
  reportedDetail: unknown,
  /** Called once the run's end is known, after a trigger source's answer was passed on. */
  settled?: (status: "succeeded" | "failed", message?: string) => void,
  /** Failed by the dead-letter path: nobody reported how it ended. */
  lost = false,
) {
  let status = reportedStatus;
  let detail = reportedDetail;
  // A model's work is not a script's run: its end ends its model run (decision 0017 §4), and it
  // sends none of a script run's events.
  if (isModelWork({ trigger_type: run.trigger_type ?? "", model_run_id: run.model_run_id })) {
    const failure = status === "failed" ? (detail as RunFailure) : undefined;
    settled?.(status, failure?.message);
    const { afterModelWork } = await import("../code-models.js");
    await afterModelWork(kernel, run, status, failure, lost);
    return;
  }
  const { kickFlow } = await import("../flows/engine.js");
  if (run.flow_run_id) kickFlow(kernel, run.flow_run_id);
  // What a trigger source gave back is what starts the trigger's script or flow. It is passed on
  // before the run is announced, because passing it on may fail the run, and the platform says
  // what the run came to, not what it was a moment before.
  if (status === "succeeded" && run.trigger_detail?.relay) {
    const { relaySource } = await import("./triggers.js");
    const took = await relaySource(kernel, run, detail).catch((error: Error) => {
      kernel.log.warn(
        { run: run.id, reason: error.message },
        "a trigger source's answer could not be passed on",
      );
      return undefined;
    });
    const now = await kernel.db
      .selectFrom("run")
      .select(["status", "error", "relay_pending_since"])
      .where("id", "=", run.id)
      .executeTakeFirst();
    // Another replica passed it on and says what the run came to, or it still waits, and whoever
    // passes it on (`passOnAnswers`) says so.
    if (took === false || (took === undefined && now?.relay_pending_since)) return;
    if (now?.status === "failed") {
      status = "failed";
      detail = {
        message: (now.error as { message?: string } | null)?.message ?? "The run failed.",
      };
    }
  }
  await announceEnd(kernel, run, status, detail, settled);
}

/** Counts a script's run that ended, and publishes the platform's events for it. */
async function announceEnd(
  kernel: Kernel,
  run: EndedRun,
  status: "succeeded" | "failed",
  detail: unknown,
  settled?: (status: "succeeded" | "failed", message?: string) => void,
) {
  settled?.(status, status === "failed" ? (detail as { message?: string }).message : undefined);
  const error = status === "failed" ? { error: (detail as { message: string }).message } : {};
  // The two events for a run that ended well or badly stay. The third says how any run ended,
  // including one that was canceled.
  await publishRunEvent(
    kernel,
    run,
    status === "succeeded" ? "platform/run-succeeded" : "platform/run-failed",
    error,
  );
  await publishRunEvent(kernel, run, "platform/run-finished", { status, ...error });
}

async function publishRunEvent(
  kernel: Kernel,
  run: EndedRun,
  name: PlatformEventName,
  more: Record<string, unknown>,
) {
  const { publishPlatformEvent } = await import("../flows/events.js");
  await publishPlatformEvent(kernel, {
    tenantId: run.tenant_id,
    workspaceId: run.workspace_id,
    name,
    payload: { runId: run.id, script: run.script_path, ...more },
    sourceId: run.id,
    depth: Number(run.trigger_detail.depth ?? 0),
  }).catch((error) =>
    kernel.log.error({ err: error, runId: run.id }, "a platform event could not be published"),
  );
}

/** Runs canceled inside a transaction, kept until it has committed and they can be announced. */
const canceledIn = new WeakMap<object, EndedRun[]>();

/** The runs this transaction canceled so far, handed over once, to be announced after it commits. */
export function takeCanceled(trx: Trx): EndedRun[] {
  const runs = canceledIn.get(trx) ?? [];
  canceledIn.delete(trx);
  return runs;
}

/** Says that runs ended as canceled: `platform/run-finished` with `status: "cancelled"`. */
export async function announceCanceled(kernel: Kernel, runs: EndedRun[]) {
  for (const run of runs) {
    if (isModelWork({ trigger_type: run.trigger_type ?? "", model_run_id: run.model_run_id })) {
      const { afterModelWork } = await import("../code-models.js");
      await afterModelWork(kernel, run, "cancelled");
      continue;
    }
    await publishRunEvent(kernel, run, "platform/run-finished", { status: "cancelled" });
  }
}

export interface RunFailure {
  message: string;
  stack?: string;
}

/** What is kept of a failure's message and stack, in characters, after they are masked. */
export const KEPT_FAILURE_MESSAGE = 8000;
export const KEPT_FAILURE_STACK = 32_000;

export async function failRun(
  kernel: Kernel,
  scope: WorkerScope,
  runId: string,
  attempt: number,
  reported: RunFailure,
  /** False when another attempt would repeat work that was done: the run ends here. */
  retry = true,
  peakMb?: number,
) {
  const run = await activeRun(kernel.db, scope, runId, attempt);
  runEnded(runId);
  await keepPeak(kernel, run, peakMb);
  // What the script was given never reaches the record, the alerts or the handler: an error
  // that quotes a URL with its key, or a header, is stored without it.
  const known = await servedValues(kernel, kernel.db, run);
  const error: RunFailure = {
    message: storedText(reported.message, known, KEPT_FAILURE_MESSAGE),
    ...(reported.stack ? { stack: storedText(reported.stack, known, KEPT_FAILURE_STACK) } : {}),
  };
  const queue = queueName(run.workspace_id, run.pool);
  // The job and the run change together, as in `completeRun`: a report that was cut off can be sent
  // again, and a retry that is due at once cannot be claimed before the run is back in line (#304).
  const failed = await kernel.db.transaction().execute(async (trx) => {
    // A failure that must not be retried ends the job as done, and the run as failed.
    const jobId = run.queue_job_id as string;
    const taken = retry
      ? await kernel.queue.fail(queue, jobId, { message: error.message }, trx)
      : await kernel.queue.complete(queue, jobId, undefined, trx);
    if (!taken) throw attemptOver();
    const again = retry && (await kernel.queue.state(queue, jobId, trx)) === "retry";
    const updated = await trx
      .updateTable("run")
      .set({
        error: JSON.stringify(error),
        ...(again
          ? { status: "queued" as const, worker_id: null }
          : { status: "failed" as const, finished_at: new Date() }),
      })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .where("attempt", "=", attempt)
      .returningAll()
      .executeTakeFirst();
    if (!updated) throw attemptOver();
    return again ? undefined : updated;
  });
  if (!failed) {
    // A code model's attempt that will be tried again: what it landed is dropped now, and the
    // next attempt starts from nothing with a session of its own (decision 0017 §5).
    if (run.model_run_id) {
      const { afterLandingAttempt } = await import("../data/landing.js");
      await afterLandingAttempt(kernel, { kind: "run", id: run.id, attempt }).catch((failure) =>
        kernel.log.warn(
          { err: failure, run: run.id },
          "a model run's landing could not be settled",
        ),
      );
    }
    return { final: false };
  }
  await afterFailed(kernel, failed, error);
  return { final: true };
}

/** The worker's words for a run stopped at its time limit (packages/worker, worker.ts). */
const TIME_LIMIT = /^The run took longer than its limit of \d+ seconds\.$/;

/** Counts a run's end in its tenant's figures, with the time it took. */
function countEnded(
  kernel: Kernel,
  run: {
    tenant_id: string;
    workspace_id: string;
    started_at: Date | null;
    finished_at: Date | null;
  },
  name: "runs.succeeded" | "runs.failed" | "runs.timed_out" | "runs.lost" | "runs.cancelled",
) {
  kernel.figures.add(run.tenant_id, run.workspace_id, name);
  if (run.started_at && run.finished_at) {
    kernel.figures.add(
      run.tenant_id,
      run.workspace_id,
      "runs.ms",
      Math.max(0, run.finished_at.getTime() - run.started_at.getTime()),
    );
  }
}

/**
 * Marks a run as failed for good and fires its alerts. Safe to call twice. `lost` when nobody
 * reported it: its worker stopped answering and no retry was left.
 */
export async function finishFailed(kernel: Kernel, runId: string, error: RunFailure, lost = false) {
  const run = await kernel.db
    .updateTable("run")
    .set({ status: "failed", error: JSON.stringify(error), finished_at: new Date() })
    .where("id", "=", runId)
    .where("status", "in", ["queued", "running"])
    .returningAll()
    .executeTakeFirst();
  if (run) await afterFailed(kernel, run, error, lost);
}

/** What follows a run that was marked as failed for good. Called once its transaction committed. */
async function afterFailed(
  kernel: Kernel,
  run: Selectable<RunTable>,
  error: RunFailure,
  lost = false,
) {
  observe.runEnded(kernel.metrics, run, "failed");
  countEnded(
    kernel,
    run,
    lost ? "runs.lost" : TIME_LIMIT.test(error.message) ? "runs.timed_out" : "runs.failed",
  );
  traceRun(kernel, run, "failed", error.message);
  await afterRun(kernel, run, "failed", error, undefined, lost);
  // Inside a flow, the flow decides what a failed step means. A model's work is told of by its
  // pipeline run's alert.
  if (run.flow_run_id || isModelWork(run)) return;
  const { sendAlerts } = await import("./alerts.js");
  await sendAlerts(kernel, run).catch((failure) =>
    kernel.log.error({ err: failure, runId: run.id }, "failure alert could not be sent"),
  );
}

/** What cancel says of a run or flow run that has ended: a sentence, in American spelling. */
export function alreadyEnded(what: "run" | "flow run", status: string): string {
  const said = status === "cancelled" ? "was already canceled" : `already ${status}`;
  return `This ${what} ${said}.`;
}

/** Stops a run that is waiting or in progress. A running script hears on its next heartbeat. */
export async function cancelRun(kernel: Kernel, trx: Trx, workspaceId: string, runId: string) {
  // The job first, then the run: the order a claim takes them in. A cancel that held the run
  // and then asked for the job, on a connection of the queue's own, waited for a claim that
  // held the job and waited for the run. Postgres saw no deadlock, the claim kept its
  // machine's turn, and no run on the instance was claimed again (STR-06 of phase 35).
  const seen = await trx
    .selectFrom("run")
    .select(["status", "pool", "queue_job_id"])
    .where("id", "=", runId)
    .where("workspace_id", "=", workspaceId)
    .executeTakeFirst();
  if (!seen) throw notFound("The run");
  if (seen.status !== "queued" && seen.status !== "running") {
    throw conflict(alreadyEnded("run", seen.status));
  }
  if (seen.queue_job_id) {
    await kernel.queue.cancel(queueName(workspaceId, seen.pool), seen.queue_job_id, trx);
  }
  const run = await trx
    .selectFrom("run")
    .selectAll()
    .where("id", "=", runId)
    .where("workspace_id", "=", workspaceId)
    .forUpdate()
    .executeTakeFirst();
  if (!run) throw notFound("The run");
  if (run.status !== "queued" && run.status !== "running") {
    throw conflict(alreadyEnded("run", run.status));
  }
  // A job the run took on between the two reads. Rare, and still in this transaction.
  if (run.queue_job_id && run.queue_job_id !== seen.queue_job_id) {
    await kernel.queue.cancel(queueName(workspaceId, run.pool), run.queue_job_id, trx);
  }
  const cancelled = await trx
    .updateTable("run")
    .set({ status: "cancelled", finished_at: new Date() })
    .where("id", "=", runId)
    .returningAll()
    .executeTakeFirstOrThrow();
  observe.runEnded(kernel.metrics, cancelled, "cancelled");
  countEnded(kernel, cancelled, "runs.cancelled");
  traceRun(kernel, cancelled, "cancelled");
  canceledIn.set(trx, [...(canceledIn.get(trx) ?? []), cancelled]);
  return cancelled;
}

/**
 * Records the final failure of runs whose retries ran out without the worker
 * saying so: a timeout, or a worker that vanished. Returns how many it closed.
 */
export async function reapDeadRuns(kernel: Kernel): Promise<number> {
  let closed = 0;
  const { finishLostModelRun, takeDeadJob } = await import("../pipelines.js");
  const next = () => takeDeadJob<{ runId?: string; modelRunId?: string }>(kernel);
  for (let job = await next(); job; job = await next()) {
    // A model's job: no worker ran it, a replica of the control plane did (decision 0014 §3).
    if (job.data.modelRunId) {
      await finishLostModelRun(kernel, job.data.modelRunId);
      closed += 1;
      continue;
    }
    if (!job.data.runId) continue;
    await finishFailed(
      kernel,
      job.data.runId,
      {
        message: "The run timed out, or its worker stopped responding, and it had no retries left.",
      },
      true,
    );
    closed += 1;
  }
  return closed;
}

/**
 * Counts every run in progress as heard from now. Called before the queue is supervised again
 * after a time in which nothing could be written, a database that took no writes or was away:
 * the workers' heartbeats were refused all that time. Without it, the scripts in progress when
 * a disk filled were failed as not heard from eight seconds after it was freed, each with its
 * worker waiting to say it had ended (phase 35).
 */
export async function forgiveSilentRuns(kernel: Kernel): Promise<void> {
  await kernel.queue.forgiveSilence();
  await kernel.db
    .updateTable("run")
    .set({ last_heartbeat_at: new Date() })
    .where("status", "=", "running")
    .execute();
}

/**
 * Puts back in line the runs whose worker went silent. The queue takes such a
 * job back by itself. This brings the run record in step, so the run shows as
 * waiting and a worker is started for it. Returns how many it put back.
 */
export async function requeueLostRuns(kernel: Kernel): Promise<number> {
  const silentSince = new Date(Date.now() - kernel.queue.heartbeatSeconds * 1000);
  const silent = await kernel.db
    .selectFrom("run")
    .select(["id", "workspace_id", "queue_job_id", "pool"])
    .where("status", "=", "running")
    .where("last_heartbeat_at", "<", silentSince)
    .limit(100)
    .execute();
  let requeued = 0;
  for (const run of silent) {
    if (!run.queue_job_id) continue;
    const state = await kernel.queue.state(queueName(run.workspace_id, run.pool), run.queue_job_id);
    // Still "active" means the queue has not given up on the worker yet.
    if (state !== "retry" && state !== "created") continue;
    const updated = await kernel.db
      .updateTable("run")
      .set({
        status: "queued",
        worker_id: null,
        error: JSON.stringify({
          message: "The worker stopped responding. The run is being retried.",
        }),
      })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .where("last_heartbeat_at", "<", silentSince)
      .executeTakeFirst();
    requeued += Number(updated.numUpdatedRows);
  }
  return requeued;
}

/** How long a run whose job has ended may still be running before it is taken as left behind. */
const LEFT_BEHIND_MS = 5 * 60_000;

/**
 * Fails the runs that are running with a job that has ended or is gone. Nothing leaves one now: a
 * run and its job end in one transaction. Before 0.15.0 they did not, and a run whose end was cut
 * off between the two stayed running, held one of the workspace's runs, and no report or sweep
 * could end it (#1039). A run that is really going has a job in progress, or one that waits to be
 * tried again, and is left alone; one heard from lately may be ended by a replica of an older
 * version at this moment, and is left for later. Returns how many it ended.
 */
export async function endRunsWithoutJob(kernel: Kernel): Promise<number> {
  const before = new Date(Date.now() - LEFT_BEHIND_MS);
  const silent = await kernel.db
    .selectFrom("run")
    .select(["id", "workspace_id", "queue_job_id", "pool", "attempt"])
    .where("status", "=", "running")
    .where("last_heartbeat_at", "<", before)
    .orderBy("last_heartbeat_at")
    .limit(100)
    .execute();
  let ended = 0;
  for (const run of silent) {
    const state = run.queue_job_id
      ? await kernel.queue.state(queueName(run.workspace_id, run.pool), run.queue_job_id)
      : null;
    if (state === "active" || state === "retry" || state === "created") continue;
    // A job that has ended does not start again, so what was read of it stands. The run is
    // checked again as it is changed: it may have ended, or be on another attempt.
    const error = {
      message:
        "The run stopped, but Volvel did not save how it ended or what it returned. Its script can have done its work. Check that before you start it again.",
    };
    const failed = await kernel.db
      .updateTable("run")
      .set({ status: "failed", error: JSON.stringify(error), finished_at: new Date() })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .where("attempt", "=", run.attempt)
      .where("queue_job_id", "is not distinct from", run.queue_job_id)
      .where("last_heartbeat_at", "<", before)
      .returningAll()
      .executeTakeFirst();
    if (!failed) continue;
    await afterFailed(kernel, failed, error, true);
    ended += 1;
  }
  return ended;
}
