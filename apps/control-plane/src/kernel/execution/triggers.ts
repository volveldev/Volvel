import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { newId, sql } from "@volvel/db";
import {
  type FlowBody,
  type FlowTrigger,
  type FormTrigger,
  MODEL_INPUTS_LONGEST_WAIT_SECONDS,
  MODEL_INPUTS_QUIET_SECONDS,
  MODEL_KIND,
  type ModelBody,
  type WebhookVerify,
} from "@volvel/manifest";
import type { TriggerSource } from "@volvel/sdk";
import { readJson } from "@volvel/widgets/internal/json";
import type { Db, Trx } from "../audit.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import type { Kernel } from "../kernel.js";
import type { AppliedResource, KindHook } from "../kinds.js";
import { observe } from "../metrics.js";
import { revealSecret } from "../secrets.js";
import { storable } from "../storable.js";
import { decryptFor, encryptFor } from "./bindings.js";
import { instanceTriggersPaused } from "./control.js";
import { isTimeZone, nextCronTime, zoneOffset } from "./cron-times.js";
import { maskFor, redactText, secretStrings } from "./redact.js";
import { roundedInValue } from "./rounded-input.js";
import { callerKey, type Relay, startRun, TAG_PATTERN } from "./runs.js";

export interface ScheduleConfig {
  cron: string;
  timezone?: string;
  input?: Record<string, unknown>;
  /** A trigger source that is run on each tick, and gives back what is new. */
  source?: string | undefined;
  /** `skip` passes over a time while the last run it started is still going. */
  overlap?: "allow" | "skip" | undefined;
  /**
   * What fixes the value an `H` in the cron line stands for (`scheduleSeed`). Never kept with the
   * schedule's settings: it is worked out from what names the schedule each time.
   */
  seed?: string | undefined;
}
interface ScheduleBody extends ScheduleConfig {
  script?: string;
  flow?: string;
  enabled?: boolean;
  tags?: string[];
}
type TriggerBody =
  | {
      type: "webhook";
      script: string;
      enabled?: boolean;
      input?: "body" | "request";
      verify?: WebhookVerify;
      source?: string;
      tags?: string[];
    }
  | {
      type: "event";
      script: string;
      event: string;
      filter?: string;
      enabled?: boolean;
      tags?: string[];
    }
  | ({ type: "form"; script: string; enabled?: boolean } & FormTrigger);

/** The built-in trigger sources, written against the SDK's extension interface. */

/**
 * A condition on a `trigger_state` row joined to its `resource`: the trigger is
 * not paused on its own. A workspace's pause is checked separately.
 */
export const notPausedAlone = sql<boolean>`not exists (
  select 1 from trigger_pause p
  where p.workspace_id = trigger_state.workspace_id and (
    (p.path = resource.path and p.node_id = trigger_state.node_id)
    -- A model's pause, or its folder's, holds each of its triggers (decision 0014 §6).
    or (trigger_state.target_kind = 'model' and p.node_id = ''
      and (p.path = resource.path or starts_with(resource.path, p.path || '/')))
  )
)`;

/** Whether one trigger is paused on its own, apart from its workspace. */
export async function pausedAlone(
  kernel: Kernel,
  state: { workspace_id: string; path: string; node_id: string; target_kind?: string },
): Promise<boolean> {
  const model = state.target_kind === "model";
  const found = await kernel.db
    .selectFrom("trigger_pause")
    .select("path")
    .where("workspace_id", "=", state.workspace_id)
    .where((eb) =>
      eb.or([
        eb.and([eb("path", "=", state.path), eb("node_id", "=", state.node_id)]),
        ...(model
          ? [
              eb.and([
                eb("node_id", "=", ""),
                eb.or([
                  eb("path", "=", state.path),
                  sql<boolean>`starts_with(${state.path}, path || '/')`,
                ]),
              ]),
            ]
          : []),
      ]),
    )
    .executeTakeFirst();
  return found !== undefined;
}

/** How many refused requests are kept for one trigger. */
const REFUSALS_KEPT = 20;

/** Why a trigger did not start what it was asked to. */
export type RefusalReason =
  | "signature"
  | "body"
  | "paused"
  /** What it was given does not fit what it starts. */
  | "input"
  /** An event's filter could not be worked out. */
  | "filter"
  /** Its source was still looking, so this time was passed over. */
  | "busy"
  /** Its source failed, or its answer could not be passed on. */
  | "error";

/**
 * Keeps a refusal's reason, never the request's body, and only the latest few. Every type of
 * trigger records here, so that one notice shows why a trigger is not starting anything.
 */
export async function recordRefusal(
  kernel: Kernel,
  state: { tenant_id: string; workspace_id: string; path: string; node_id: string },
  reason: RefusalReason,
  problem = "",
) {
  observe.webhookRefused(kernel.metrics, reason);
  kernel.figures.add(state.tenant_id, state.workspace_id, "refused.webhook");
  await kernel.db
    .insertInto("webhook_refusal")
    .values({
      id: newId(),
      tenant_id: state.tenant_id,
      workspace_id: state.workspace_id,
      path: state.path,
      node_id: state.node_id,
      reason,
      problem: storable(problem.slice(0, 500)),
    })
    .execute();
  await sql`
    delete from webhook_refusal where id in (
      select id from webhook_refusal
      where workspace_id = ${state.workspace_id} and path = ${state.path} and node_id = ${state.node_id}
      order by occurred_at desc offset ${REFUSALS_KEPT}
    )
  `.execute(kernel.db);
}

export const scheduleSource: TriggerSource<ScheduleConfig> = {
  type: "schedule",
  script: () => "",
  nextFire(config, after) {
    // An `H` stands for one value per schedule, the same each time its times are worked out,
    // so that what a deploy checked is what then runs. Without a name, the line itself fixes it.
    const zone = config.timezone ?? "UTC";
    const next = nextCronTime(config.cron, zone, after, config.seed || `${config.cron} ${zone}`);
    if (!(next.getTime() > after.getTime())) throw new Error("its next time does not go forward");
    return next;
  },
};

/**
 * What fixes a registered schedule's `H`: its resource and the key of its start. The same at every
 * deploy and every run, so a schedule keeps its minute; two schedules seldom share one.
 */
export const scheduleSeed = (resourceId: string, key: string) => `${resourceId}:${key}`;

export const webhookSource: TriggerSource<unknown> = {
  type: "webhook",
  script: () => "",
  toInput: (_body, request) => request.body ?? {},
};

export const eventSource: TriggerSource<unknown> = {
  type: "event",
  script: () => "",
  toInput: (_body, request) => request.body ?? {},
};

export const manualSource: TriggerSource<unknown> = { type: "manual", script: () => "" };

export const WEBHOOK_TOKEN_PREFIX = "vxh_";
/** A form's address ends in a token of its own kind, so that neither opens the other. */
export const FORM_TOKEN_PREFIX = "vxf_";
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** One trigger as it should be registered: a trigger resource, or a trigger node of a flow. */
interface Registration {
  node: string;
  type: "schedule" | "webhook" | "event" | "form" | "inputs";
  target: { kind: "script" | "flow" | "model"; path: string };
  enabled: boolean;
  schedule?: ScheduleConfig;
  /** A model's wait for its inputs to be quiet (decision 0014 §5). */
  inputs?: { quietSeconds?: number | undefined; longestWaitSeconds?: number | undefined };
  event?: { name: string; filter?: string | undefined };
  webhook?: WebhookConfig;
  form?: FormTrigger;
  /** CEL expressions that tag each run the trigger starts. */
  tags?: string[] | undefined;
  /** What names the start through a rename of its step: its address and its pause follow it. */
  key?: string | undefined;
}

/** What a webhook does with a request, as its trigger said. Kept with the registered trigger. */
export interface WebhookConfig {
  input?: "body" | "request" | undefined;
  verify?: WebhookVerify | undefined;
  /** A trigger source that is handed each request first. */
  source?: string | undefined;
  /** `flow` holds the request open for the flow to answer. */
  respond?: "now" | "flow" | undefined;
}

/** A request to a webhook's address, as it arrived. */
export interface WebhookRequest {
  method: string;
  /** Lower-case names. A header sent twice is joined with a comma. */
  headers: Record<string, string>;
  query: Record<string, string>;
  /** The body exactly as it was sent. A signature is over these bytes. */
  raw: Buffer;
}

/** Headers that carry a credential of the sender's own, and are not handed to a script or stored. */
const NOT_PASSED_ON = new Set(["authorization", "cookie", "proxy-authorization"]);

/**
 * Checks a request's signature. The comparison takes the same time whatever
 * differs, and a request with a timestamp too old is refused, so a captured
 * request cannot be sent again later.
 */
export function signatureProblem(
  verify: WebhookVerify,
  secret: string,
  request: WebhookRequest,
  now = Date.now(),
): string | undefined {
  const sent = request.headers[verify.header.toLowerCase()];
  if (!sent) return `The ${verify.header} header is missing.`;
  let timestamp = "";
  if (verify.timestampHeader) {
    timestamp = request.headers[verify.timestampHeader.toLowerCase()] ?? "";
    const seconds = Number(timestamp);
    if (!timestamp || !Number.isFinite(seconds)) {
      return `The ${verify.timestampHeader} header is missing or is not a time.`;
    }
    if (Math.abs(now / 1000 - seconds) > (verify.toleranceSeconds ?? 300)) {
      return "The request's timestamp is too far from now.";
    }
  }
  const prefix = verify.prefix ?? "";
  if (!sent.startsWith(prefix)) return "The signature does not match.";
  const signed = Buffer.concat(
    (verify.signed ?? "{body}")
      .split(/(\{body\}|\{timestamp\})/)
      .map((part) =>
        part === "{body}" ? request.raw : Buffer.from(part === "{timestamp}" ? timestamp : part),
      ),
  );
  const expected = createHmac(verify.scheme === "hmac-sha1" ? "sha1" : "sha256", secret)
    .update(signed)
    .digest();
  const given = Buffer.from(sent.slice(prefix.length), verify.encoding ?? "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return "The signature does not match.";
  }
  return undefined;
}

/** A request's body as a value: JSON, a form's fields, or text. Throws on JSON that does not parse. */
export function parseWebhookBody(request: WebhookRequest): unknown {
  const type = (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (request.raw.length === 0) return {};
  const text = request.raw.toString("utf8");
  if (type === "application/x-www-form-urlencoded") {
    // Each field is the form's own, so a field named `constructor` or `__proto__` arrives as sent.
    const fields: Record<string, string | string[]> = Object.create(null);
    for (const [name, value] of new URLSearchParams(text)) {
      const before = Object.hasOwn(fields, name) ? fields[name] : undefined;
      fields[name] =
        before === undefined ? value : Array.isArray(before) ? [...before, value] : [before, value];
    }
    return fields;
  }
  if (type === "application/json" || type.endsWith("+json") || type === "") return readJson(text);
  return text;
}

/** How far ahead a schedule's times are worked out before it is taken. */
const CHECKED_AHEAD_MS = 366 * 24 * 3_600_000;
/** Around a change of the clocks, a schedule is checked from every this often... */
const CHECKED_STEP_MS = 60 * 60_000;
/** ...from this long before the change to this long after it. */
const CHECKED_AROUND_MS = 2 * 24 * 3_600_000;

/** About when a zone's clocks change between two times. Each is found to within six hours. */
function clockChanges(zone: string, from: number, until: number): number[] {
  const changes: number[] = [];
  const step = 6 * 3_600_000;
  let before = zoneOffset(zone, from);
  for (let at = from + step; at <= until + step; at += step) {
    const now = zoneOffset(zone, at);
    if (now !== before) changes.push(at);
    before = now;
  }
  return changes;
}

const dayAndTime = (at: Date) =>
  `${at.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} ${at.toISOString().slice(11, 16)} UTC`;

/** Why a cron line cannot be read, in plain words where cron-parser's are not. */
function lineProblem(cron: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const twice = /duplicate values found: (\S+)/.exec(message);
  if (twice) {
    const value = twice[1];
    return /H/.test(cron)
      ? `"${cron}" is not a usable cron expression: H stands for ${value} for this schedule, and the line already has ${value}. Use another value, or H on its own.`
      : `"${cron}" is not a usable cron expression: it has ${value} twice in one field.`;
  }
  return `"${cron}" is not a usable cron expression: ${message}`;
}

/**
 * Why the scheduler refuses a schedule, in the words a deploy uses. Undefined for a usable one.
 * A usable one has a next time, later than the time it is worked out from, from any moment in
 * the coming year: its first time is worked out, then its next time from every hour around each
 * change of its zone's clocks in that year. Give `seed` to check a registered schedule's `H`.
 */
export function scheduleProblem(schedule: ScheduleConfig, after = new Date()): string | undefined {
  const cron = schedule.cron;
  const zone = schedule.timezone ?? "UTC";
  if (!isTimeZone(zone))
    return `"${zone}" is not a time zone. Use a name such as Europe/Berlin or UTC.`;
  try {
    if (cron.trim().split(/\s+/).length !== 5) throw new Error("it must have five fields");
    scheduleSource.nextFire?.(schedule, after);
  } catch (error) {
    return lineProblem(cron, error);
  }
  const until = after.getTime() + CHECKED_AHEAD_MS;
  const refused = (one: number) =>
    `"${cron}" is not a usable cron expression in ${zone}: ` +
    `its next time after ${dayAndTime(new Date(one))} cannot be worked out. Choose another time.`;
  // A next time is later than the time it is worked out from by design (`nextCronTime`): what is
  // left to check is the hours around each change of the clocks.
  for (const change of clockChanges(zone, after.getTime(), until)) {
    const start = Math.max(after.getTime(), change - CHECKED_AROUND_MS);
    for (let one = start; one <= change + CHECKED_AROUND_MS; one += CHECKED_STEP_MS) {
      try {
        scheduleSource.nextFire?.(schedule, new Date(one));
      } catch {
        return refused(one);
      }
    }
  }
  return undefined;
}

/** How long a schedule's check is remembered. */
const CHECK_KEPT_MS = 60_000;
/** The most checks remembered at once. */
const CHECKS_KEPT = 2_000;
const checks = new Map<string, { problem: string | undefined; until: number }>();

/**
 * `scheduleProblem` from now, remembered for a minute by the line, the zone, and the seed when
 * the line has an `H`: a deploy of many schedules with the same line, or a preview asked for as
 * the line is typed, checks it once.
 */
export function checkedSchedule(schedule: ScheduleConfig): string | undefined {
  const zone = schedule.timezone ?? "UTC";
  const key = JSON.stringify([
    schedule.cron,
    zone,
    schedule.cron.includes("H") ? (schedule.seed ?? "") : "",
  ]);
  const now = Date.now();
  const kept = checks.get(key);
  if (kept && kept.until > now) return kept.problem;
  const problem = scheduleProblem(schedule);
  if (checks.size >= CHECKS_KEPT) {
    for (const [one, value] of checks) if (value.until <= now) checks.delete(one);
    if (checks.size >= CHECKS_KEPT) checks.clear();
  }
  checks.set(key, { problem, until: now + CHECK_KEPT_MS });
  return problem;
}

function firstFire(schedule: ScheduleConfig, field: string): Date | null {
  const problem = checkedSchedule(schedule);
  if (problem) throw badRequest("The schedule is not valid.", [{ path: field, message: problem }]);
  return scheduleSource.nextFire?.(schedule, new Date()) ?? null;
}

/** The most next runs asked for at once. */
export const NEXT_RUNS_MOST = 10;

/**
 * The next times one of several schedules fires, merged: sorted, a time two of them share given
 * once, the first `count`. Each starts at its `from` when it is given (a registered schedule's
 * next time, which may be one held while paused), and goes on as the scheduler works it out.
 * A schedule with no `timezone` fires in UTC, as the scheduler fires it.
 */
export function mergedNextRuns(
  schedules: (ScheduleConfig & { from?: Date | undefined })[],
  count: number,
  after = new Date(),
): Date[] {
  const times = new Map<number, Date>();
  for (const schedule of schedules) {
    const config = {
      cron: schedule.cron,
      ...(schedule.timezone ? { timezone: schedule.timezone } : {}),
      ...(schedule.seed ? { seed: schedule.seed } : {}),
    };
    let next = schedule.from ?? scheduleSource.nextFire?.(config, after) ?? undefined;
    for (let i = 0; i < count && next; i += 1) {
      times.set(next.getTime(), next);
      next = scheduleSource.nextFire?.(config, next) ?? undefined;
    }
  }
  return [...times.keys()]
    .sort((a, b) => a - b)
    .slice(0, count)
    .map((at) => times.get(at) as Date);
}

/** What names a registered start: its key if it was given one, else its step's name. */
const keyOfRow = (row: { node_id: string; config: unknown }): string => {
  const config = typeof row.config === "string" ? JSON.parse(row.config) : row.config;
  const key = (config as { key?: unknown } | null)?.key;
  return typeof key === "string" && key ? key : row.node_id;
};

/**
 * A start whose step was renamed keeps its row, its address, its pause and when it last
 * fired, when its key is the one the row has. `existing` is changed to say where each row is.
 */
async function carryRenamed(
  kernel: Kernel,
  trx: Trx,
  resource: AppliedResource,
  wanted: Registration[],
  existing: {
    node_id: string;
    type: string;
    config: unknown;
    token_encrypted: Buffer | null;
  }[],
) {
  const named = new Set(wanted.map((registration) => registration.node));
  const moves: { from: string; to: string; token: Buffer | null; row: { node_id: string } }[] = [];
  for (const registration of wanted) {
    if (existing.some((row) => row.node_id === registration.node && row.type === registration.type))
      continue;
    const identity = registration.key ?? registration.node;
    const row = existing.find(
      (one) =>
        one.type === registration.type &&
        !named.has(one.node_id) &&
        !moves.some((move) => move.from === one.node_id) &&
        keyOfRow(one) === identity,
    );
    if (row)
      moves.push({ from: row.node_id, to: registration.node, token: row.token_encrypted, row });
  }
  if (moves.length === 0) return;
  // Through a name of their own, so that two steps may swap names.
  const away = (from: string) => `~moving~${from}`;
  const pause = (node: string, to: string) =>
    sql`update trigger_pause set node_id = ${to}
        where workspace_id = ${resource.workspaceId} and path = ${resource.path} and node_id = ${node}`.execute(
      trx,
    );
  const refusals = (node: string, to: string) =>
    sql`update webhook_refusal set node_id = ${to}
        where workspace_id = ${resource.workspaceId} and path = ${resource.path} and node_id = ${node}`.execute(
      trx,
    );
  const tokens = new Map<string, Buffer>();
  for (const move of moves) {
    if (!move.token) continue;
    const token = await webhookToken(kernel, {
      resource_id: resource.id,
      node_id: move.from,
      tenant_id: resource.tenantId,
      workspace_id: resource.workspaceId,
      token_encrypted: move.token,
    });
    if (token)
      tokens.set(
        move.to,
        await encryptFor(
          kernel,
          trx,
          resource.tenantId,
          resource.workspaceId,
          `webhook:${resource.id}:${move.to}`,
          token,
        ),
      );
  }
  for (const move of moves) {
    await trx
      .updateTable("trigger_state")
      .set({ node_id: away(move.from) })
      .where("resource_id", "=", resource.id)
      .where("node_id", "=", move.from)
      .execute();
    await pause(move.from, away(move.from));
    await refusals(move.from, away(move.from));
  }
  for (const move of moves) {
    const token = tokens.get(move.to);
    await trx
      .updateTable("trigger_state")
      .set({ node_id: move.to, ...(token ? { token_encrypted: token } : {}) })
      .where("resource_id", "=", resource.id)
      .where("node_id", "=", away(move.from))
      .execute();
    await pause(away(move.from), move.to);
    await refusals(away(move.from), move.to);
    move.row.node_id = move.to;
  }
}

/**
 * Makes a resource's registered triggers match what its manifest says. A
 * webhook keeps its address for as long as its trigger exists.
 */
async function register(
  kernel: Kernel,
  trx: Trx,
  resource: AppliedResource,
  wanted: Registration[],
) {
  const existing = await trx
    .selectFrom("trigger_state")
    .select(["node_id", "type", "config", "next_fire_at", "token_encrypted"])
    .where("resource_id", "=", resource.id)
    .execute();
  await carryRenamed(kernel, trx, resource, wanted, existing);
  const keep = new Set(wanted.map((registration) => registration.node));
  for (const row of existing) {
    const still = wanted.find((registration) => registration.node === row.node_id);
    if (!keep.has(row.node_id) || still?.type !== row.type) {
      await trx
        .deleteFrom("trigger_state")
        .where("resource_id", "=", resource.id)
        .where("node_id", "=", row.node_id)
        .execute();
    }
  }

  for (const registration of wanted) {
    const field =
      registration.target.kind === "model"
        ? "/body/triggers"
        : registration.node
          ? `/body/nodes/${registration.node}/trigger/cron`
          : "/body/cron";
    const current = existing.find(
      (row) => row.node_id === registration.node && row.type === registration.type,
    );
    // An edit that leaves the time alone leaves the schedule's place in time alone: what it was
    // holding, such as a firing due while it was paused, and why it last skipped, stay.
    const before = current?.config as
      | { cron?: string; timezone?: string; lastSkippedAt?: string; lastSkipReason?: string }
      | undefined;
    // What fixes its `H`. A new key gives a new value, which is checked as a new time is.
    const seed = scheduleSeed(resource.id, registration.key || registration.node);
    const sameTime =
      registration.schedule !== undefined &&
      current?.next_fire_at != null &&
      before?.cron === registration.schedule.cron &&
      (before.timezone ?? "UTC") === (registration.schedule.timezone ?? "UTC") &&
      (!registration.schedule.cron.includes("H") ||
        scheduleSeed(resource.id, keyOfRow(current)) === seed);
    const common = {
      target_kind: registration.target.kind,
      target_path: registration.target.path,
      enabled: registration.enabled,
      // One that is turned off has no next time: it is worked out afresh when it is turned on.
      next_fire_at: registration.schedule
        ? !registration.enabled
          ? null
          : sameTime && current?.next_fire_at
            ? current.next_fire_at
            : firstFire({ ...registration.schedule, seed }, field)
        : null,
      event_name: registration.event?.name ?? null,
      filter: registration.event?.filter ?? null,
      config: JSON.stringify({
        ...(registration.schedule ??
          registration.inputs ??
          registration.webhook ??
          registration.form ??
          {}),
        ...(registration.tags?.length ? { tags: registration.tags } : {}),
        ...(sameTime && before?.lastSkippedAt
          ? { lastSkippedAt: before.lastSkippedAt, lastSkipReason: before.lastSkipReason }
          : {}),
        ...(registration.key ? { key: registration.key } : {}),
      }),
    };
    if (current) {
      await trx
        .updateTable("trigger_state")
        .set(common)
        .where("resource_id", "=", resource.id)
        .where("node_id", "=", registration.node)
        .execute();
      continue;
    }
    let token: string | undefined;
    if (registration.type === "webhook") {
      token = `${WEBHOOK_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    }
    if (registration.type === "form") {
      token = `${FORM_TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
    }
    await trx
      .insertInto("trigger_state")
      .values({
        resource_id: resource.id,
        node_id: registration.node,
        tenant_id: resource.tenantId,
        workspace_id: resource.workspaceId,
        type: registration.type,
        last_fired_at: null,
        token_hash: token ? hashToken(token) : null,
        token_encrypted: token
          ? await encryptFor(
              kernel,
              trx,
              resource.tenantId,
              resource.workspaceId,
              `webhook:${resource.id}:${registration.node}`,
              token,
            )
          : null,
        ...common,
      })
      .execute();
  }
}

/** The form alone, without what says where it sits and what it starts. */
function formOf(body: FormTrigger): FormTrigger {
  return {
    title: body.title,
    fields: body.fields,
    ...(body.description ? { description: body.description } : {}),
    ...(body.submitLabel ? { submitLabel: body.submitLabel } : {}),
    ...(body.success ? { success: body.success } : {}),
    ...(body.access ? { access: body.access } : {}),
  };
}

/** The flow a schedule starts: it must be there, and have a manual trigger to start from. */
async function needFlow(trx: Trx, resource: AppliedResource, flow: string) {
  const found = await trx
    .selectFrom("resource")
    .select("body")
    .where("workspace_id", "=", resource.workspaceId)
    .where("kind", "=", "flow")
    .where("path", "=", flow)
    .executeTakeFirst();
  if (!found) {
    throw badRequest("The schedule refers to a flow that does not exist.", [
      { path: "/body/flow", message: `no flow has the path "${flow}" in this workspace` },
    ]);
  }
  const nodes = (found.body as unknown as FlowBody).nodes ?? {};
  const manual = Object.values(nodes).some(
    (node) => node.type === "trigger" && node.trigger.type === "manual",
  );
  if (!manual) {
    throw badRequest("The schedule's flow cannot be started by a schedule.", [
      {
        path: "/body/flow",
        message: `the flow "${flow}" has no manual trigger, which is what a schedule starts it from`,
      },
    ]);
  }
}

async function needScript(trx: Trx, resource: AppliedResource, script: string) {
  const found = await trx
    .selectFrom("resource")
    .select("id")
    .where("workspace_id", "=", resource.workspaceId)
    .where("kind", "=", "script")
    .where("path", "=", script)
    .executeTakeFirst();
  if (!found) {
    throw badRequest("The trigger refers to a script that does not exist.", [
      { path: "/body/script", message: `no script has the path "${script}" in this workspace` },
    ]);
  }
}

export function registerExecutionHooks(kernel: Kernel) {
  const hooks: Record<string, KindHook> = {
    schedule: {
      async apply(trx, resource) {
        const body = resource.body as unknown as ScheduleBody;
        const target = body.flow
          ? { kind: "flow" as const, path: body.flow }
          : { kind: "script" as const, path: body.script as string };
        if (target.kind === "flow") await needFlow(trx, resource, target.path);
        else await needScript(trx, resource, target.path);
        await register(kernel, trx, resource, [
          {
            node: "",
            type: "schedule",
            target,
            enabled: body.enabled ?? true,
            tags: body.tags,
            schedule: {
              cron: body.cron,
              ...(body.timezone ? { timezone: body.timezone } : {}),
              ...(body.input ? { input: body.input } : {}),
              ...(body.source ? { source: body.source } : {}),
              ...(body.overlap === "skip" ? { overlap: "skip" as const } : {}),
            },
          },
        ]);
      },
    },
    trigger: {
      async apply(trx, resource) {
        const body = resource.body as unknown as TriggerBody;
        await needScript(trx, resource, body.script);
        await register(kernel, trx, resource, [
          {
            node: "",
            type: body.type,
            target: { kind: "script", path: body.script },
            enabled: body.enabled ?? true,
            tags: body.type === "form" ? undefined : body.tags,
            ...(body.type === "event" ? { event: { name: body.event, filter: body.filter } } : {}),
            ...(body.type === "webhook"
              ? { webhook: { input: body.input, verify: body.verify, source: body.source } }
              : {}),
            ...(body.type === "form" ? { form: formOf(body) } : {}),
          },
        ]);
      },
    },
    flow: {
      // A flow's trigger nodes are registered like any other trigger, one per node.
      async apply(trx, resource) {
        const body = resource.body as unknown as FlowBody;
        const wanted: Registration[] = [];
        for (const [node, definition] of Object.entries(body.nodes)) {
          if (definition.type !== "trigger" || definition.trigger.type === "manual") continue;
          const trigger: Exclude<FlowTrigger, { type: "manual" }> = definition.trigger;
          wanted.push({
            node,
            ...(definition.key ? { key: definition.key } : {}),
            type: trigger.type,
            target: { kind: "flow", path: resource.path },
            enabled: true,
            tags: trigger.type === "form" ? undefined : trigger.tags,
            ...(trigger.type === "schedule"
              ? {
                  schedule: {
                    cron: trigger.cron,
                    ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
                    ...(trigger.source ? { source: trigger.source } : {}),
                    // A flow that is still going when its time comes again is passed over
                    // unless it says otherwise: one that takes longer than its interval
                    // would otherwise pile up without end.
                    ...((trigger.overlap ?? "skip") === "skip" ? { overlap: "skip" as const } : {}),
                  },
                }
              : {}),
            ...(trigger.type === "event"
              ? { event: { name: trigger.event, filter: trigger.filter } }
              : {}),
            ...(trigger.type === "form" ? { form: formOf(trigger) } : {}),
            ...(trigger.type === "webhook"
              ? {
                  webhook: {
                    input: trigger.input,
                    verify: trigger.verify,
                    source: trigger.source,
                    respond: trigger.respond,
                  },
                }
              : {}),
          });
        }
        await register(kernel, trx, resource, wanted);
      },
    },
  };
  for (const [kind, hook] of Object.entries(hooks)) kernel.hooks.set(kind, hook);
  // A model's schedule and its "inputs changed" are triggers like any other (decision 0014 §6),
  // registered once its derived table is in place.
  const model = kernel.hooks.get(MODEL_KIND);
  kernel.hooks.set(MODEL_KIND, {
    ...model,
    async apply(trx, resource) {
      await model?.apply(trx, resource);
      const body = resource.body as unknown as ModelBody;
      const wanted: Registration[] = [];
      let schedules = 0;
      for (const trigger of body.triggers ?? []) {
        if (trigger.type === "schedule") {
          schedules += 1;
          wanted.push({
            node: schedules === 1 ? "schedule" : `schedule-${schedules}`,
            type: "schedule",
            target: { kind: "model", path: resource.path },
            enabled: true,
            schedule: {
              cron: trigger.cron,
              ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
              overlap: "skip",
            },
          });
        }
        if (trigger.type === "inputs") {
          wanted.push({
            node: "inputs",
            type: "inputs",
            target: { kind: "model", path: resource.path },
            enabled: true,
            inputs: {
              quietSeconds: trigger.quietSeconds ?? MODEL_INPUTS_QUIET_SECONDS,
              longestWaitSeconds: trigger.longestWaitSeconds ?? MODEL_INPUTS_LONGEST_WAIT_SECONDS,
            },
          });
        }
      }
      await register(kernel, trx, resource, wanted);
    },
  });
}

export interface TriggerRow {
  resource_id: string;
  node_id: string;
  tenant_id: string;
  workspace_id: string;
  target_kind: "script" | "flow" | "model";
  target_path: string;
}

export interface Firing {
  input: unknown;
  trigger: { type: string; detail?: Record<string, unknown> };
  idempotencyKey?: string | undefined;
}

/** What a start was registered with. */
async function startConfig(trx: Trx, state: TriggerRow): Promise<unknown> {
  const row = await trx
    .selectFrom("trigger_state")
    .select("config")
    .where("resource_id", "=", state.resource_id)
    .where("node_id", "=", state.node_id)
    .executeTakeFirst();
  return row?.config;
}

/**
 * Which start a run came from, whatever its flow, its schedule or its step is called now: the
 * resource's ID and the start's key. A label (`<path>#<step>`) changes with a move or a rename.
 */
const startOf = (state: TriggerRow & { config: unknown }) =>
  scheduleSeed(state.resource_id, keyOfRow(state));

const markedStart = (state: TriggerRow & { config: unknown }, trigger: Firing["trigger"]) => ({
  ...trigger,
  detail: { ...trigger.detail, start: startOf(state) },
});

/** Starts what a trigger points at: a run of its script, or a run of its flow from its node. */
export async function startTarget(kernel: Kernel, trx: Trx, state: TriggerRow, firing: Firing) {
  const config = await startConfig(trx, state);
  // What a schedule started says which start that was, by what stays when it is moved or renamed.
  if (firing.trigger.type === "schedule") {
    firing = { ...firing, trigger: markedStart({ ...state, config }, firing.trigger) };
  }
  const common = {
    tenantId: state.tenant_id,
    workspaceId: state.workspace_id,
    input: firing.input,
    trigger: firing.trigger,
    startedBy: { type: "trigger", id: null },
    idempotencyKey: firing.idempotencyKey,
    tags: await triggerTags(kernel, state, config, firing.input),
  };
  if (state.target_kind === "model") {
    // A model's schedule runs what reads it too (owner's decision, 2026-12-03).
    const { startPipelineRun } = await import("../pipelines.js");
    const made = await startPipelineRun(kernel, trx, {
      workspaceId: state.workspace_id,
      models: [state.target_path],
      downstream: true,
      trigger: {
        type: firing.trigger.type === "schedule" ? "schedule" : "manual",
        ...(firing.trigger.detail ? { detail: firing.trigger.detail } : {}),
      },
      startedBy: { type: "trigger", id: null },
      from: "trigger",
      idempotencyKey: firing.idempotencyKey,
      tags: common.tags,
    });
    if ("skipped" in made) return { kind: "none" as const, id: "" };
    return { kind: "model" as const, id: made.id };
  }
  if (state.target_kind === "flow") {
    const { startFlowRun } = await import("../flows/engine.js");
    const started = await startFlowRun(kernel, trx, {
      ...common,
      flow: state.target_path,
      // A schedule resource is no node of the flow: the flow starts from its manual trigger.
      triggerNode: state.node_id || undefined,
    });
    return { kind: "flow" as const, id: started.flowRun.id };
  }
  const started = await startRun(kernel, trx, { ...common, script: state.target_path });
  return { kind: "script" as const, id: started.run.id };
}

/**
 * The tags a trigger gives the run it starts: each of its expressions worked
 * out over what it was given. One that fails, or gives something that is not a
 * tag, is left out and logged; it never stops the run.
 */
async function triggerTags(
  kernel: Kernel,
  state: TriggerRow,
  config: unknown,
  input: unknown,
): Promise<string[]> {
  const expressions = (config as { tags?: unknown } | undefined)?.tags;
  if (!Array.isArray(expressions)) return [];
  const tags: string[] = [];
  for (const expression of expressions) {
    try {
      const value = await kernel.expressions.evaluate(
        String(expression),
        { trigger: input },
        state.tenant_id,
      );
      const tag = String(value);
      if (TAG_PATTERN.test(tag)) tags.push(tag);
      else kernel.log.warn({ expression, tag }, "a trigger's tag is not a usable tag; left out");
    } catch (error) {
      kernel.log.warn({ err: error, expression }, "a trigger's tag could not be worked out");
    }
  }
  return tags;
}

/** The most runs one answer of a trigger source may start. */
export const MAX_RELAYED = 100;

/** Says on a source's run that what it gave could not be passed on, and tells who is alerted to failed runs. */
export async function failSourceRun(kernel: Kernel, runId: string, message: string) {
  const failed = await kernel.db
    .updateTable("run")
    .set({
      status: "failed",
      error: JSON.stringify(storable({ message })),
      relay_pending_since: null,
    })
    .where("id", "=", runId)
    .where("status", "=", "succeeded")
    .where("relay_pending_since", "is not", null)
    .returningAll()
    .executeTakeFirst();
  if (!failed) return false;
  const { sendAlerts } = await import("./alerts.js");
  await sendAlerts(kernel, failed).catch((failure) =>
    kernel.log.error({ err: failure, runId }, "failure alert could not be sent"),
  );
  return true;
}

/**
 * Takes a source's answer to pass it on: true for whoever takes it first. In the transaction that
 * starts what the answer asks for, the answer waits again if that transaction does not commit.
 */
async function takeAnswer(db: Db | Trx, runId: string): Promise<boolean> {
  const taken = await db
    .updateTable("run")
    .set({ relay_pending_since: null })
    .where("id", "=", runId)
    .where("relay_pending_since", "is not", null)
    .executeTakeFirst();
  return taken.numUpdatedRows > 0n;
}

/** Keeps what a source gave and nothing took in its run's own output, under `refused`. */
async function keepRefused(
  kernel: Kernel,
  runId: string,
  refused: { index: number; reason: string }[],
): Promise<void> {
  await kernel.db
    .updateTable("run")
    .set({ output: sql`output || ${JSON.stringify(storable({ refused }))}::jsonb` })
    .where("id", "=", runId)
    .where("output_ref", "is", null)
    .where(sql<boolean>`jsonb_typeof(output) = 'object'`)
    .execute();
}

/**
 * Passes on what a trigger source gave back: starts the trigger's script or
 * flow once for each input, and keeps a polling source's place.
 *
 * A webhook source answers `{ accept: false }` to start nothing, `{ input }`
 * to start one run, or `{ inputs: [...] }` to start several. A polling source
 * answers `{ items: [...], cursor }`.
 *
 * What is given is passed on whole or not at all. An answer that cannot be
 * passed on (more than `MAX_RELAYED`, or items that are no list) fails the
 * source's run, starts nothing and leaves the cursor where it was, so that the
 * next tick is handed the same place. An item that does not fit what it starts
 * is refused alone and recorded on the source's run: the others start, and the
 * cursor moves, because the same item would be refused again. A failure
 * anywhere else undoes the whole answer, cursor included: the answer waits, and
 * is tried again for an hour (`passOnAnswers`).
 * Each run started has the key `source:<source run>:<position>`, so passing on
 * the same answer twice starts nothing twice.
 *
 * An answer is passed on once: it is taken in the transaction that starts its runs. Gives false
 * when it was passed on already. Where this throws and the answer was not taken, it still waits,
 * and `passOnAnswers` passes it on.
 */
export async function relaySource(
  kernel: Kernel,
  run: { id: string; script_path: string; trigger_detail: Record<string, unknown> },
  output: unknown,
): Promise<boolean> {
  const relay = run.trigger_detail.relay as Relay;
  const states = await kernel.db
    .selectFrom("trigger_state")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .innerJoin("workspace", "workspace.id", "trigger_state.workspace_id")
    .selectAll("trigger_state")
    .select(["resource.path", "workspace.triggers_paused"])
    .where("trigger_state.resource_id", "=", relay.resourceId)
    .execute();
  // Its step may have another name by now. Its old name finds it only when the run knows it by no
  // more than that name, as before the step had a key: another start may have taken the name.
  const start = run.trigger_detail.start;
  const byName = start === undefined || start === scheduleSeed(relay.resourceId, relay.node);
  const state =
    states.find((one) => startOf(one) === start) ??
    (byName ? states.find((one) => one.node_id === relay.node) : undefined);
  // The trigger was removed or turned off while its source was running: there is nothing left to
  // show it on but the source's run.
  if (!state?.enabled) {
    if (!(await takeAnswer(kernel.db, run.id))) return false;
    await keepRefused(kernel, run.id, [
      {
        index: 0,
        reason:
          "The start that this run looked for was removed or turned off while it ran, so nothing was started.",
      },
    ]);
    return true;
  }
  // It was paused: what the source gave is not started, and the pause says so where refusals are shown.
  if (
    state.triggers_paused ||
    (await instanceTriggersPaused(kernel)) ||
    (await pausedAlone(kernel, state))
  ) {
    if (!(await takeAnswer(kernel.db, run.id))) return false;
    await recordRefusal(
      kernel,
      state,
      "paused",
      "The trigger was paused while its source was running, so what the source gave was not started.",
    );
    return true;
  }
  const fail = async (message: string) => {
    if (!(await failSourceRun(kernel, run.id, message))) return false;
    await recordRefusal(kernel, state, "error", message);
    return true;
  };
  const answer = (typeof output === "object" && output !== null ? output : {}) as {
    accept?: unknown;
    input?: unknown;
    inputs?: unknown;
    items?: unknown;
    cursor?: unknown;
  };
  let inputs: unknown[] = [];
  if (relay.mode === "poll") {
    if (!Array.isArray(answer.items)) {
      return fail(
        "The source did not give a list of items. A polling source answers { items: [...], cursor }. Nothing was started, and the cursor stays where it was.",
      );
    }
    inputs = answer.items;
  } else if (answer.accept === false) inputs = [];
  else if (Array.isArray(answer.inputs)) inputs = answer.inputs;
  else if ("input" in answer) inputs = [answer.input];
  if (inputs.length > MAX_RELAYED) {
    return fail(
      `The source gave ${inputs.length} items, and one tick may start at most ${MAX_RELAYED}. Nothing was started, and the cursor stays where it was. Give fewer items, with the cursor of the last one.`,
    );
  }
  const label = state.node_id ? `${state.path}#${state.node_id}` : state.path;
  const refused: { index: number; reason: string }[] = [];
  // Where this fails, nothing was started and the cursor did not move: the answer still waits.
  const started = await kernel.db.transaction().execute(async (trx) => {
    refused.length = 0;
    if (!(await takeAnswer(trx, run.id))) return undefined;
    if (relay.mode === "poll" && "cursor" in answer) {
      await trx
        .updateTable("trigger_state")
        .set({ cursor: JSON.stringify(answer.cursor ?? null) })
        .where("resource_id", "=", relay.resourceId)
        .where("node_id", "=", state.node_id)
        .execute();
    }
    const made: { kind: string; id: string }[] = [];
    for (const [index, input] of inputs.entries()) {
      try {
        made.push(
          await startTarget(kernel, trx, state, {
            input,
            trigger: {
              type: relay.mode === "poll" ? "schedule" : "webhook",
              detail: { trigger: label, source: run.script_path, sourceRun: run.id },
            },
            idempotencyKey: `source:${run.id}:${index}`,
          }),
        );
      } catch (error) {
        // One input that does not fit what it starts must not stop the others.
        if (!(error instanceof HttpError)) throw error;
        refused.push({ index, reason: error.message });
      }
    }
    if (made.length > 0) {
      await trx
        .updateTable("trigger_state")
        .set({ last_fired_at: new Date() })
        .where("resource_id", "=", relay.resourceId)
        .where("node_id", "=", state.node_id)
        .execute();
    }
    return made;
  });
  if (!started) return false;
  const [first] = refused;
  if (first) {
    const said = `${refused.length} of ${inputs.length} could not start a run. The ${ordinal(first.index + 1)}: ${first.reason}`;
    await recordRefusal(
      kernel,
      state,
      "input",
      `${said} Each is kept in the output of the source's run ${run.id}, under "refused", by its place in "items".`,
    );
    // The run's own output names each one, by its place in the list the source gave.
    await keepRefused(kernel, run.id, refused);
    // Told once for the whole pass, through the alert people have set for failed runs.
    const row = await kernel.db
      .selectFrom("run")
      .selectAll()
      .where("id", "=", run.id)
      .executeTakeFirst();
    if (row) {
      const { sendAlerts } = await import("./alerts.js");
      await sendAlerts(kernel, {
        ...row,
        error: {
          message: `${said} They are kept in the output of this run, under "refused". The others were started.`,
        },
      }).catch((failure) =>
        kernel.log.error({ err: failure, runId: run.id }, "failure alert could not be sent"),
      );
    }
  }
  await kickStarted(kernel, started);
  return true;
}

const ordinal = (n: number) => {
  const tail = n % 100;
  if (tail >= 11 && tail <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
};

/** Lets the flow runs a trigger just started take their first step. Call after the transaction commits. */
export async function kickStarted(kernel: Kernel, started: { kind: string; id: string }[]) {
  const models = started.filter((item) => item.kind === "model");
  if (models.length > 0) {
    const { advancePipelineRun } = await import("../pipelines.js");
    for (const one of models) await advancePipelineRun(kernel, one.id);
  }
  const flows = started.filter((item) => item.kind === "flow");
  if (flows.length === 0) return;
  const { kickFlow } = await import("../flows/engine.js");
  for (const flow of flows) kickFlow(kernel, flow.id);
}

/** A webhook's token, for showing its address to someone allowed to see it. */
export function webhookToken(
  kernel: Kernel,
  state: {
    resource_id: string;
    node_id: string;
    tenant_id: string;
    workspace_id: string;
    token_encrypted: Buffer | null;
  },
) {
  if (!state.token_encrypted) return undefined;
  return decryptFor(
    kernel,
    kernel.db,
    state.tenant_id,
    state.workspace_id,
    `webhook:${state.resource_id}:${state.node_id}`,
    state.token_encrypted,
  ).catch(() =>
    // Tokens issued before triggers could belong to flows were stored under the shorter name.
    decryptFor(
      kernel,
      kernel.db,
      state.tenant_id,
      state.workspace_id,
      `webhook:${state.resource_id}`,
      state.token_encrypted as Buffer,
    ),
  );
}

/**
 * Starts a run for every schedule that is due. A schedule that missed several
 * times while the instance was down runs once, then waits for its next time.
 */
export async function fireDueSchedules(kernel: Kernel, now = new Date()): Promise<number> {
  // Paused for the whole instance: every schedule keeps its due time, and fires once on resuming.
  if (await instanceTriggersPaused(kernel)) return 0;
  const backlogLimit = kernel.config.limits.scheduleBacklogLimit;
  // A tick looks at each schedule once, and ends in time: what is left is due at the next tick.
  const picked: string[] = [];
  const ends = Date.now() + TICK_MS;
  let fired = 0;
  for (;;) {
    if (Date.now() > ends) {
      kernel.log.warn({ fired }, "the scheduler's tick ran out of time: the rest fire at the next");
      return fired;
    }
    const last: Passed = {};
    let started: Awaited<ReturnType<typeof fireOneDue>>;
    try {
      started = await fireOneDue(last);
    } catch (error) {
      if (!(error instanceof ScheduleStartFailed)) throw error;
      // The start is rolled back with all it did. The schedule moves on to its next time in
      // a transaction of its own, so that it is not the first due one again at every tick
      // and the schedules behind it still fire.
      const next = nextFireFrom(error.config, now);
      kernel.log.error(
        { schedule: error.label, err: error.cause, next: next?.toISOString() ?? null },
        "a schedule could not start its run, and was moved on to its next time",
      );
      await recordRefusal(kernel, error.due, "error", error.message);
      await kernel.db
        .updateTable("trigger_state")
        .set({ next_fire_at: next })
        .where("resource_id", "=", error.due.resource_id)
        .where("node_id", "=", error.due.node_id)
        .execute();
      if (last.timeProblem) await recordRefusal(kernel, error.due, "error", last.timeProblem);
      continue;
    }
    if (!started) return fired;
    if (last.timeProblem && last.state) {
      await recordRefusal(kernel, last.state, "error", last.timeProblem);
    }
    // "Last fired" is when something started: not a time that was passed over or refused.
    if (started.kind !== "none" && last.which) {
      await kernel.db
        .updateTable("trigger_state")
        .set({ last_fired_at: now })
        .where("resource_id", "=", last.which.resourceId)
        .where("node_id", "=", last.which.nodeId)
        .execute();
    }
    try {
      await kickStarted(kernel, [started]);
    } catch (error) {
      // The run is started and queued: a worker takes it as it takes any other.
      kernel.log.error({ err: error, run: started.id }, "a started run could not be moved on");
    }
    fired += 1;
  }

  function fireOneDue(last: Passed) {
    return kernel.db.transaction().execute(async (trx) => {
      const due = await trx
        .selectFrom("trigger_state")
        .innerJoin("resource", "resource.id", "trigger_state.resource_id")
        .innerJoin("workspace", "workspace.id", "trigger_state.workspace_id")
        .selectAll("trigger_state")
        .select(["resource.body", "resource.path"])
        .where("trigger_state.type", "=", "schedule")
        .where("trigger_state.enabled", "=", true)
        // A paused workspace keeps its due time. It fires once when resumed.
        .where("workspace.triggers_paused", "=", false)
        // A trigger paused on its own keeps its due time too.
        .where(notPausedAlone)
        .where("trigger_state.next_fire_at", "<=", now)
        .where(
          sql<boolean>`not (trigger_state.resource_id::text || '#' || trigger_state.node_id = any(${picked}::text[]))`,
        )
        .orderBy("trigger_state.next_fire_at")
        .limit(1)
        .forUpdate("trigger_state")
        .skipLocked()
        .executeTakeFirst();
      if (!due) return undefined;
      picked.push(`${due.resource_id}#${due.node_id}`);
      last.which = { resourceId: due.resource_id, nodeId: due.node_id };
      last.state = due;
      // Schedules registered before flows existed keep their settings on the resource.
      const config = (typeof due.config.cron === "string"
        ? due.config
        : due.body) as unknown as ScheduleConfig;
      const label = due.node_id ? `${due.path}#${due.node_id}` : due.path;
      // Its `H` is fixed by what names it, as it was when it was deployed.
      const timing = { ...config, seed: scheduleSeed(due.resource_id, keyOfRow(due)) };
      // Whatever goes wrong with one schedule is that schedule's own: it is kept on it, and the
      // schedules behind it, of any tenant, still fire.
      try {
        const fireTime = due.next_fire_at as Date;
        // The time that is due fires even when the one after it cannot be worked out: the
        // schedule then moves on to the first time that can, and says so.
        let next: Date | null;
        try {
          next = scheduleSource.nextFire?.(timing, now) ?? null;
        } catch (error) {
          next = nextFireFrom(timing, now);
          kernel.log.error(
            { schedule: label, err: error, next: next?.toISOString() ?? null },
            "a schedule's next time could not be worked out",
          );
          const why = lineProblem(String(timing.cron), error);
          last.timeProblem = `${/[.!?]$/.test(why) ? why : `${why}.`} ${
            next
              ? `The scheduler moved its next start to ${next.toISOString()}, the first time it could calculate.`
              : "It does not start again until you deploy it with a cron line the scheduler can calculate."
          }`;
        }
        await trx
          .updateTable("trigger_state")
          .set({ next_fire_at: next })
          .where("resource_id", "=", due.resource_id)
          .where("node_id", "=", due.node_id)
          .execute();
        /** Passes over this time, and says why on the trigger. */
        const skip = async (reason: "overlap" | "backlog") => {
          await trx
            .updateTable("trigger_state")
            .set({
              config: sql`config || jsonb_build_object('lastSkippedAt', ${fireTime.toISOString()}::text, 'lastSkipReason', ${reason}::text)`,
            })
            .where("resource_id", "=", due.resource_id)
            .where("node_id", "=", due.node_id)
            .execute();
          return { kind: "none" as const, id: "" };
        };
        // A workspace whose queue is already long gains nothing from more: the time is passed
        // over, so that a backlog, such as one left by an outage, cannot grow without end.
        if (backlogLimit > 0 && (await queuedAtLeast(trx, due.workspace_id, backlogLimit))) {
          return skip("backlog");
        }
        try {
          // "Skip a time while its last run goes" holds for a schedule with a source too: the runs
          // it started carry the schedule's name as the trigger, not as the schedule.
          if (config.source && config.overlap === "skip" && (await stillGoing(trx, due, label))) {
            return skip("overlap");
          }
          if (config.source) {
            const made = await startSourceRun(kernel, trx, due, config, fireTime);
            if (made === "busy") return { kind: "none" as const, id: "" };
            return { kind: "script" as const, id: made.run.id };
          }
          if (config.overlap === "skip" && (await stillGoing(trx, due, label))) {
            return skip("overlap");
          }
          return await startTarget(kernel, trx, due, {
            input: scheduleInput(due, config, fireTime),
            trigger: {
              type: "schedule",
              detail: {
                trigger: due.node_id ? `${due.path}#${due.node_id}` : due.path,
                scheduledFor: fireTime.toISOString(),
              },
            },
            idempotencyKey: `schedule:${due.resource_id}:${due.node_id}:${fireTime.toISOString()}`,
          });
        } catch (error) {
          // A schedule that cannot start, such as one whose input no longer fits, must not block the rest.
          if (!(error instanceof HttpError)) {
            throw new ScheduleStartFailed(error, due, label, timing);
          }
          kernel.log.warn(
            { schedule: due.path, reason: error.message },
            "a schedule could not start its run",
          );
          await recordRefusal(kernel, due, "input", error.message);
          return { kind: "none" as const, id: "" };
        }
      } catch (error) {
        if (error instanceof ScheduleStartFailed) throw error;
        throw new ScheduleStartFailed(error, due, label, timing);
      }
    });
  }
}

/**
 * Starts the run of a schedule's source, which finds what is new and hands it on once it ends
 * (`relaySource`). Shared by a time that is due and by Fire now, so that both start the same
 * thing. One at a time: a tick that comes while the last is still looking is passed over, so
 * that two never start from the same place, and says so where refusals are shown.
 */
async function startSourceRun(
  kernel: Kernel,
  trx: Trx,
  state: TriggerRow & { path: string; cursor: unknown; config: unknown },
  config: ScheduleConfig & { source?: string | undefined },
  fireTime: Date,
  manual = false,
) {
  // A source whose answer still waits to be passed on counts too: its cursor has not moved, and
  // another look from the same place would give the same items again.
  const of = sql`workspace_id = ${state.workspace_id}
      and trigger_detail->'relay'->>'resourceId' = ${state.resource_id}
      and (trigger_detail->>'start' = ${startOf(state)}
        or trigger_detail->'relay'->>'node' = ${state.node_id})`;
  const busy = await sql<{ id: string }>`
    (select id from run where ${of} and status in ('queued', 'running') limit 1)
    union all
    (select id from run where ${of} and relay_pending_since is not null limit 1)
  `.execute(trx);
  if (busy.rows.length > 0) {
    // Someone who asked for it is told so, and needs no record of a time passed over.
    if (!manual) {
      await recordRefusal(
        kernel,
        state,
        "busy",
        "The source was still looking from the last tick, so this time was passed over.",
      );
    }
    return "busy" as const;
  }
  return startRun(kernel, trx, {
    tenantId: state.tenant_id,
    workspaceId: state.workspace_id,
    script: config.source as string,
    input: { cursor: state.cursor ?? null, scheduledFor: fireTime.toISOString() },
    trigger: markedStart(state, {
      type: "schedule",
      detail: {
        trigger: state.node_id ? `${state.path}#${state.node_id}` : state.path,
        scheduledFor: fireTime.toISOString(),
        ...(manual ? { manual: true } : {}),
      },
    }),
    startedBy: { type: "trigger", id: null },
    ...(manual
      ? {}
      : {
          idempotencyKey: `poll:${state.resource_id}:${state.node_id}:${fireTime.toISOString()}`,
        }),
    relay: { resourceId: state.resource_id, node: state.node_id, mode: "poll" },
  });
}

/** The schedule a pass took up, for what is written once its start is done. */
interface Passed {
  which?: { resourceId: string; nodeId: string };
  /** The schedule that was due. */
  state?: TriggerRow & { path: string };
  /** Why its next time could not be worked out, in words for its tenant. */
  timeProblem?: string;
}

/** How long one tick of the scheduler goes on firing what is due. */
const TICK_MS = 20_000;

/** What went wrong that is not the schedule's own to fix, such as a bundle that cannot be read. */
class ScheduleStartFailed extends Error {
  constructor(
    override readonly cause: unknown,
    readonly due: TriggerRow & { path: string },
    readonly label: string,
    readonly config: ScheduleConfig,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

/** How far on a schedule whose next time cannot be worked out is looked at again, in hours. */
const LOOKED_ON_HOURS = [0, 1, 6, 24, 48, 96, 192, 384, 768, 1536, 3072, 6144, 8784];
/** The most time spent looking for one schedule's next time, so that one cannot hold up a tick. */
const LOOKING_MS = 200;

/**
 * The next time of a schedule after `now`, or, when that cannot be worked out, the first that
 * can from ever further on, up to a year. Null when there is none: it waits for a new deploy.
 */
function nextFireFrom(config: ScheduleConfig, now: Date): Date | null {
  const ends = performance.now() + LOOKING_MS;
  for (const hours of LOOKED_ON_HOURS) {
    if (performance.now() > ends) break;
    try {
      const next = scheduleSource.nextFire?.(config, new Date(now.getTime() + hours * 3_600_000));
      if (next && next.getTime() > now.getTime()) return next;
    } catch {
      // Further on, then.
    }
  }
  return null;
}

/** Whether a workspace has at least `limit` runs waiting. Counts no further than that. */
async function queuedAtLeast(trx: Trx, workspaceId: string, limit: number): Promise<boolean> {
  const found = await sql<{ n: number }>`
    select count(*)::int as n from (
      select 1 from run where workspace_id = ${workspaceId} and status = 'queued' limit ${limit}
    ) waiting
  `.execute(trx);
  return (found.rows[0]?.n ?? 0) >= limit;
}

/**
 * Whether the last run a schedule started is still queued or going. Found by the start it came
 * from, so that a move or a rename meanwhile does not hide it (#1038). A run started before that
 * was kept is found by its label.
 */
async function stillGoing(
  trx: Trx,
  state: TriggerRow & { config: unknown },
  label: string,
): Promise<boolean> {
  if (state.target_kind === "model") {
    // A model's run that has not started will read the newest rows anyway (decision 0014 §4).
    // The trigger is registered under its model's resource.
    const { wholeRunsOf } = await import("../pipelines.js");
    return (await wholeRunsOf(trx, [state.resource_id], ["waiting", "queued"])).size > 0;
  }
  const table = state.target_kind === "flow" ? "flow_run" : "run";
  const going =
    state.target_kind === "flow" ? sql`status = 'running'` : sql`status in ('queued', 'running')`;
  const found = await sql<{ id: string }>`
    select id from ${sql.table(table)}
    where workspace_id = ${state.workspace_id} and trigger_type = 'schedule'
      and case when trigger_detail ? 'start' then trigger_detail->>'start' = ${startOf(state)}
        else coalesce(trigger_detail->>'trigger', trigger_detail->>'schedule') = ${label} end
      and ${going}
    limit 1
  `.execute(trx);
  return found.rows.length > 0;
}

/**
 * Starts one run of a schedule now, as its next time would, without moving
 * that time. The run says it was started by hand.
 */
export async function fireScheduleNow(
  kernel: Kernel,
  trx: Trx,
  workspaceId: string,
  path: string,
  /** A flow's own schedule trigger, by its node. Empty for a schedule resource. */
  node = "",
) {
  const state = await trx
    .selectFrom("trigger_state")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .selectAll("trigger_state")
    .where("trigger_state.workspace_id", "=", workspaceId)
    .where("trigger_state.type", "=", "schedule")
    .where("trigger_state.node_id", "=", node)
    .where("resource.path", "=", path)
    .executeTakeFirst();
  if (!state) throw notFound(node ? `The schedule ${node} of ${path}` : `The schedule ${path}`);
  // A schedule that is turned off may be fired, to try it. One that is paused may not: the
  // pause says nothing is to start, and a person who paused it is owed that.
  const workspace = await trx
    .selectFrom("workspace")
    .select("triggers_paused")
    .where("id", "=", workspaceId)
    .executeTakeFirst();
  if (await instanceTriggersPaused(kernel, trx))
    throw conflict(
      "Every trigger in this instance is paused, so this schedule cannot be fired now.",
    );
  if (workspace?.triggers_paused)
    throw conflict("This workspace's triggers are paused, so this schedule cannot be fired now.");
  if (await pausedAlone(kernel, { ...state, path }))
    throw conflict("This schedule is paused, so it cannot be fired now. Resume it first.");
  const config = state.config as unknown as ScheduleConfig;
  if (config.source) {
    const made = await startSourceRun(kernel, trx, { ...state, path }, config, new Date(), true);
    if (made === "busy") {
      throw conflict(
        "The source is still looking from the last time. Try again when it has finished.",
      );
    }
    await markFired(trx, state);
    return { kind: "script" as const, id: made.run.id };
  }
  const asked = new Date();
  const started = await startTarget(kernel, trx, state, {
    input: scheduleInput(state, config, asked),
    trigger: {
      type: "schedule",
      detail: {
        trigger: node ? `${path}#${node}` : path,
        scheduledFor: asked.toISOString(),
        manual: true,
      },
    },
  });
  await markFired(trx, state);
  return started;
}

/**
 * What a schedule gives the run it starts. A flow's own schedule start gives `scheduled_for`, the
 * time the run was due, kept when it starts late; a schedule resource gives its `input`, as before.
 */
function scheduleInput(
  state: Pick<TriggerRow, "node_id" | "target_kind">,
  config: ScheduleConfig,
  due: Date,
): Record<string, unknown> {
  if (state.target_kind === "flow" && state.node_id) {
    return { ...config.input, scheduled_for: due.toISOString() };
  }
  return config.input ?? {};
}

/** Firing a schedule now is a firing: "Last fired" says when, as for its own time. */
async function markFired(trx: Trx, state: { resource_id: string; node_id: string }) {
  await trx
    .updateTable("trigger_state")
    .set({ last_fired_at: new Date() })
    .where("resource_id", "=", state.resource_id)
    .where("node_id", "=", state.node_id)
    .execute();
}

/** The next times a schedule fires, as the scheduler works them out. Throws on a bad cron. */
export function nextFireTimes(cron: string, timezone: string | undefined, count = 5): Date[] {
  if (cron.trim().split(/\s+/).length !== 5) throw new Error("it must have five fields");
  const times: Date[] = [];
  let after = new Date();
  for (let i = 0; i < count; i += 1) {
    const next = scheduleSource.nextFire?.({ cron, ...(timezone ? { timezone } : {}) }, after);
    if (!next) break;
    times.push(next);
    after = next;
  }
  return times;
}

/** A start that a webhook or a form called. Its address stays when its step is renamed. */
type Called = TriggerRow & { token_hash: string | null; config: unknown; path: string };

/** A start's name as people see it: where it is, and the step when it is in a flow. */
const labelOf = (start: { node_id: string; path: string }) =>
  start.node_id ? `${start.path}#${start.node_id}` : start.path;

/** How often a call is tried in all, when its start changes at that very moment each time. */
const CALL_TRIES = 5;
/** The pause between two tries, and up to as long again. No connection is held in it. */
const CALL_AGAIN_MS = 25;

/** Undoes the start of a call whose start is not the one that the call was checked against. */
class StartChanged extends Error {}
/** Only its step's name is another: the call is still good, and is tried again. */
class StepRenamed extends StartChanged {}

/**
 * The start that was called, as it is now. Only the step's name can differ from what was read when
 * the call was checked: throws `StartChanged` for anything else.
 */
async function calledStart<T extends Called>(db: Db | Trx, called: T): Promise<T> {
  const now = await db
    .selectFrom("trigger_state")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .innerJoin("workspace", "workspace.id", "trigger_state.workspace_id")
    .selectAll("trigger_state")
    .select(["resource.path", "workspace.triggers_paused", notPausedAlone.as("not_paused_alone")])
    .where("trigger_state.token_hash", "=", called.token_hash)
    .executeTakeFirst();
  if (
    !now?.enabled ||
    now.triggers_paused ||
    !now.not_paused_alone ||
    now.resource_id !== called.resource_id ||
    now.target_kind !== called.target_kind ||
    now.target_path !== called.target_path ||
    !isDeepStrictEqual(now.config, called.config)
  ) {
    throw new StartChanged();
  }
  return { ...called, node_id: now.node_id, path: now.path };
}

/** Throws when the start is not as `calledStart` read it: `StepRenamed` for a new name alone. */
async function stillCalled(db: Db | Trx, start: Called): Promise<void> {
  const now = await calledStart(db, start);
  if (now.node_id !== start.node_id || now.path !== start.path) throw new StepRenamed();
}

/**
 * Starts what was called. It waits for no deploy: until one commits, the old start stands. The
 * start is read before and after the work. When a deploy changed it in between, the work can be
 * half of each: it is undone, and `StartChanged` says so. When it is the same, all of the work is
 * of that start, and a deploy that commits after the second read comes after the call.
 */
async function startCalled<T>(
  kernel: Kernel,
  read: (trx: Trx) => Promise<Called>,
  start: (trx: Trx, called: Called) => Promise<T>,
  refused?: (error: HttpError, called: Called) => Promise<void>,
): Promise<T> {
  let called: Called | undefined;
  try {
    return await kernel.db.transaction().execute(async (trx) => {
      called = await read(trx);
      const made = await start(trx, called);
      await stillCalled(trx, called);
      return made;
    });
  } catch (error) {
    if (called && error instanceof HttpError) {
      await stillCalled(kernel.db, called);
      await refused?.(error, called);
    }
    throw error;
  }
}

/** Makes a call again whose start changed at that moment. */
async function untilUnchanged<T>(call: () => Promise<T>): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof StartChanged) || tried === CALL_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, CALL_AGAIN_MS * (1 + Math.random())));
    }
  }
}

/** A form that started nothing because of a deploy. The message is for the person who sent it. */
export class SendAgain extends Error {
  constructor(
    readonly statusCode: 409 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** Calls that "Last fired" does not say yet, by address: a deploy holds the start's row. */
const unmarked = new Map<string, Date>();
const MARK_AGAIN_MS = 500;
const MARK_TRIES = 120;

/** Writes "Last fired" of a start, by its address: its step can have a new name by now. */
async function mark(kernel: Kernel, address: string, at: Date): Promise<boolean> {
  const { numUpdatedRows } = await kernel.db
    .updateTable("trigger_state")
    .set({ last_fired_at: at })
    .where("token_hash", "in", (eb) =>
      eb
        .selectFrom("trigger_state")
        .select("token_hash")
        .where("token_hash", "=", address)
        .forNoKeyUpdate()
        .skipLocked(),
    )
    .executeTakeFirst();
  return numUpdatedRows > 0n;
}

/**
 * "Last fired" of a start that was called. The call does not wait for a deploy that holds the
 * start's row, with a connection that others need: the time of the last call is written later.
 */
async function markCalled(kernel: Kernel, called: Called): Promise<void> {
  const address = called.token_hash as string;
  const waits = unmarked.has(address);
  const at = new Date();
  if (!waits && (await mark(kernel, address, at))) return;
  const later = !unmarked.has(address);
  unmarked.set(address, at);
  if (later) void markLater(kernel, address);
}

async function markLater(kernel: Kernel, address: string): Promise<void> {
  try {
    for (let tried = 0; tried < MARK_TRIES; tried += 1) {
      await new Promise((resolve) => setTimeout(resolve, MARK_AGAIN_MS).unref());
      const at = unmarked.get(address) as Date;
      if ((await mark(kernel, address, at)) && unmarked.get(address) === at) return;
    }
  } catch (error) {
    kernel.log.warn({ err: error }, "when a trigger last fired could not be written");
  } finally {
    unmarked.delete(address);
  }
}

/** A form trigger as its page needs it. Undefined for an address that is no form of this tenant's. */
export async function findForm(kernel: Kernel, tenantId: string, token: string) {
  if (!token.startsWith(FORM_TOKEN_PREFIX)) return undefined;
  const state = await kernel.db
    .selectFrom("trigger_state")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .innerJoin("workspace", "workspace.id", "trigger_state.workspace_id")
    .selectAll("trigger_state")
    .select(["resource.path", "workspace.triggers_paused"])
    .where("trigger_state.token_hash", "=", hashToken(token))
    .where("trigger_state.type", "=", "form")
    .where("trigger_state.tenant_id", "=", tenantId)
    .executeTakeFirst();
  if (!state?.enabled) return undefined;
  const paused =
    state.triggers_paused ||
    (await pausedAlone(kernel, state)) ||
    (await instanceTriggersPaused(kernel));
  return { state, form: state.config as unknown as FormTrigger, paused };
}

/** What the person reads when a deploy changed the form they wrote in. Nothing was started. */
export const FORM_CHANGED = "The form changed. Check your answers and send it again.";

/**
 * Starts what a form starts, with what was sent to it. `key` was made with
 * the page, so sending the same page twice starts one run.
 */
export async function submitForm(
  kernel: Kernel,
  found: NonNullable<Awaited<ReturnType<typeof findForm>>>,
  input: Record<string, unknown>,
  by: { type: string; id: string } | undefined,
  key: string | undefined,
) {
  const starting = untilUnchanged(() =>
    startCalled(
      kernel,
      (trx) => calledStart(trx, found.state),
      (trx, state) =>
        startTarget(kernel, trx, state, {
          input,
          trigger: {
            type: "form",
            detail: { trigger: labelOf(state), ...(by ? { submittedBy: by } : {}) },
          },
          idempotencyKey: key ? `form:${state.resource_id}:${state.node_id}:${key}` : undefined,
        }),
    ),
  );
  const started = await starting.catch((error) => {
    if (error instanceof StepRenamed) {
      throw new SendAgain(503, "The app is being updated. Send the form again in a moment.");
    }
    if (!(error instanceof StartChanged)) throw error;
    // Who may send the form, and what it asks, was checked before: the person sends it again.
    throw new SendAgain(409, FORM_CHANGED);
  });
  await markCalled(kernel, found.state);
  await kickStarted(kernel, [started]);
  return started;
}

/**
 * Starts the run for an incoming webhook request. Returns undefined for an
 * unknown token, and says so when the workspace is paused, the signature does
 * not check, or the body cannot be read. A call is checked against the start that it runs: when
 * the start changed in between, it is checked again from the beginning.
 */
export async function fireWebhook(
  kernel: Kernel,
  token: string,
  request: WebhookRequest,
  idempotencyKey?: string,
) {
  const call = () => callWebhook(kernel, token, request, idempotencyKey);
  return untilUnchanged(call).catch((error) => {
    if (!(error instanceof StartChanged)) throw error;
    // Not a 4xx: a sender that is told one may not send the request again.
    throw new HttpError(
      503,
      "webhook_changing",
      "Deploys are changing this webhook, so it started nothing. Send the request again.",
      undefined,
      { "retry-after": "1" },
    );
  });
}

async function callWebhook(
  kernel: Kernel,
  token: string,
  request: WebhookRequest,
  idempotencyKey: string | undefined,
) {
  if (!token.startsWith(WEBHOOK_TOKEN_PREFIX)) return undefined;
  const state = await kernel.db
    .selectFrom("trigger_state")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .innerJoin("workspace", "workspace.id", "trigger_state.workspace_id")
    .selectAll("trigger_state")
    .select(["resource.path", "workspace.triggers_paused"])
    .where("trigger_state.token_hash", "=", hashToken(token))
    .where("trigger_state.type", "=", "webhook")
    .executeTakeFirst();
  if (!state?.enabled) return undefined;
  // What holds it, widest first, so the answer says whose pause it is (OPS-37).
  const heldBy = (await instanceTriggersPaused(kernel))
    ? ("instance" as const)
    : state.triggers_paused
      ? ("workspace" as const)
      : (await pausedAlone(kernel, state))
        ? ("trigger" as const)
        : undefined;
  if (heldBy) {
    await recordRefusal(kernel, state, "paused");
    return { refused: "paused" as const, heldBy };
  }
  const config = state.config as WebhookConfig;
  const revealed = async (db: Db | Trx) =>
    config.verify &&
    revealSecret(db, kernel.vault, {
      tenantId: state.tenant_id,
      workspaceId: state.workspace_id,
      name: config.verify.secret,
    });
  const secret = await revealed(kernel.db);
  if (config.verify) {
    // With no secret to check against, nothing can be let through. The sender is told what it is
    // told for a wrong signature; what is kept for the operator says which secret is missing.
    const problem =
      secret === undefined
        ? "The signature does not match."
        : signatureProblem(config.verify, secret, request);
    if (problem) {
      await recordRefusal(
        kernel,
        state,
        "signature",
        secret === undefined
          ? `The secret ${config.verify.secret} is not set in this workspace.`
          : problem,
      );
      return { refused: "signature" as const, problem };
    }
  }
  let body: unknown;
  try {
    body = parseWebhookBody(request);
  } catch {
    await recordRefusal(kernel, state, "body", "The body is not valid JSON.");
    return { refused: "body" as const, problem: "The body is not valid JSON." };
  }
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(([name]) => !NOT_PASSED_ON.has(name)),
  );
  // The sender's key, kept for this webhook alone and apart from Volvel's own keys.
  const keyOf = (start: Called) =>
    callerKey("hook", `${start.resource_id}:${start.node_id}`, idempotencyKey);
  /** The start to run, once what this call was checked against still stands. */
  const checked = async (trx: Trx) => {
    const now = await calledStart(trx, state);
    if ((await revealed(trx)) !== secret) throw new StartChanged();
    return now;
  };
  if (config.source) {
    // The source decides, on a worker, whether this request starts anything and with what.
    const source = config.source;
    const started = await startCalled(kernel, checked, async (trx, now) => {
      const made = await startRun(kernel, trx, {
        tenantId: state.tenant_id,
        workspaceId: state.workspace_id,
        script: source,
        input: {
          method: request.method,
          headers,
          query: request.query,
          body,
          rawBody: request.raw.toString("utf8"),
        },
        trigger: markedStart(now, {
          type: "webhook",
          detail: { trigger: labelOf(now), ...roundedInValue(body, "/body") },
        }),
        startedBy: { type: "trigger", id: null },
        idempotencyKey: keyOf(now),
        relay: { resourceId: now.resource_id, node: now.node_id, mode: "webhook" },
      });
      return { kind: "script" as const, id: made.run.id };
    });
    return { started };
  }
  const input =
    config.input === "request"
      ? {
          method: request.method,
          headers,
          query: request.query,
          body,
          rawBody: request.raw.toString("utf8"),
        }
      : webhookSource.toInput?.(undefined, { headers, body });
  // Not audited: the run itself records the webhook that started it.
  const started = await startCalled(
    kernel,
    checked,
    (trx, start) =>
      startTarget(kernel, trx, start, {
        input,
        trigger: {
          type: "webhook",
          detail: {
            trigger: labelOf(start),
            ...roundedInValue(body, config.input === "request" ? "/body" : ""),
          },
        },
        idempotencyKey: keyOf(start),
      }),
    // A request that does not fit what it starts is answered with why, and kept where refusals are shown.
    // What is kept says why, without a secret of the request that the message quotes.
    (error, start) =>
      recordRefusal(
        kernel,
        start,
        "input",
        redactText(error.message, maskFor(secretStrings(input))),
      ),
  );
  await markCalled(kernel, state);
  await kickStarted(kernel, [started]);
  return { started, awaits: config.respond === "flow" && started.kind === "flow" };
}
