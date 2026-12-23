import { newId, sql } from "@volvel/db";
import {
  PLATFORM_EVENT_PREFIX,
  PLATFORM_EVENTS,
  type PlatformEventName,
  validateJson,
} from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { instanceTriggersPaused } from "../execution/control.js";
import { maskFor, redactText, secretStrings } from "../execution/redact.js";
import { kickStarted, notPausedAlone, recordRefusal, startTarget } from "../execution/triggers.js";
import type { Kernel } from "../kernel.js";
import { resolveResource } from "../resolve.js";
import { ExpressionError } from "./expressions.js";

/** Past this many events in a chain of causes, an event is stored but starts nothing. */
export const MAX_EVENT_DEPTH = 10;

export interface PublishEvent {
  tenantId: string;
  workspaceId: string;
  name: string;
  payload: Record<string, unknown>;
  source: { type: "script" | "api" | "platform"; id?: string | null };
  /** How many events led to this one. */
  depth?: number;
}

/**
 * Stores an event and starts a run for every subscriber, in the caller's
 * transaction. Either all of it happens or none of it, and a subscriber gets
 * exactly one run per event however often the publish is retried.
 *
 * After the transaction commits, pass `started` to `kickStarted` so that flow
 * runs take their first step at once.
 */
/** The schema an event's payload is held to, by the name it has now or had. Undefined for one that is not defined. */
export async function eventSchema(
  db: Db | Trx,
  workspaceId: string,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  const found = await resolveResource(db, workspaceId, name, { kind: "event" });
  return (found?.resource.body as { payload?: Record<string, unknown> } | undefined)?.payload;
}

export async function publishEvent(kernel: Kernel, trx: Trx, asked: PublishEvent) {
  let event = asked;
  // Events under platform/ are the platform's own: no script or caller outside may forge one.
  if (event.name.startsWith(PLATFORM_EVENT_PREFIX) && event.source.type !== "platform") {
    throw badRequest(`Events under ${PLATFORM_EVENT_PREFIX} are published by Volvel itself.`);
  }
  const depth = event.depth ?? 0;
  if (!event.name.startsWith(PLATFORM_EVENT_PREFIX)) {
    // An event that was renamed is still published by the name it had: by a run pinned to
    // an older bundle, or by a caller outside. It goes out under the name it has now, which
    // is the one its subscribers wait for.
    const found = await resolveResource(trx, event.workspaceId, event.name, { kind: "event" });
    if (!found) throw notFound(`The event ${event.name}`);
    const definition = found.resource;
    if (found.via === "alias") event = { ...event, name: definition.path };
    const issues = validateJson(
      (definition.body as { payload: object }).payload,
      event.payload,
      "/payload",
    );
    if (issues.length > 0)
      throw badRequest("The payload does not match the event's schema.", issues);
  }

  const id = newId();
  const stored = await trx
    .insertInto("event")
    .values({
      id,
      tenant_id: event.tenantId,
      workspace_id: event.workspaceId,
      name: event.name,
      payload: JSON.stringify(event.payload),
      source_type: event.source.type,
      source_id: event.source.id ?? null,
      depth,
    })
    .returningAll()
    .executeTakeFirstOrThrow();

  if (depth >= MAX_EVENT_DEPTH) {
    kernel.log.warn(
      { event: event.name, depth, workspaceId: event.workspaceId },
      "an event is too deep in a chain of events caused by events, so it starts nothing",
    );
    return { event: stored, started: [] as { kind: string; id: string }[] };
  }

  // In a paused workspace the event is kept, and starts nothing.
  const paused = await trx
    .selectFrom("workspace")
    .select("triggers_paused")
    .where("id", "=", event.workspaceId)
    .executeTakeFirst();
  const subscribers =
    paused?.triggers_paused || (await instanceTriggersPaused(kernel, trx))
      ? []
      : await trx
          .selectFrom("trigger_state")
          .innerJoin("resource", "resource.id", "trigger_state.resource_id")
          .selectAll("trigger_state")
          .select("resource.path")
          .where("trigger_state.workspace_id", "=", event.workspaceId)
          .where("trigger_state.type", "=", "event")
          .where("trigger_state.event_name", "=", event.name)
          .where("trigger_state.enabled", "=", true)
          .where(notPausedAlone)
          .orderBy("trigger_state.resource_id")
          .orderBy("trigger_state.node_id")
          .execute();
  const started: { kind: string; id: string }[] = [];
  // What a subscriber's refusal says about the event can quote a value of it: the evaluator names
  // the value it choked on. The secrets of the payload are masked in what is kept and logged.
  const maskedPayload = async (text: string) =>
    redactText(
      text,
      maskFor(secretStrings(event.payload, await eventSchema(trx, event.workspaceId, event.name))),
    );
  for (const subscriber of subscribers) {
    if (subscriber.filter) {
      try {
        const wanted = await kernel.expressions.evaluate(
          subscriber.filter,
          { event: { name: event.name, payload: event.payload } },
          event.tenantId,
        );
        if (wanted !== true) continue;
      } catch (error) {
        if (!(error instanceof ExpressionError)) throw error;
        const reason = await maskedPayload(error.message);
        kernel.log.warn(
          { event: event.name, target: subscriber.target_path, reason },
          "an event filter could not be evaluated, so its subscriber was not started",
        );
        await recordRefusal(
          kernel,
          subscriber,
          "filter",
          `The filter could not be worked out for the event ${event.name}: ${reason}`,
        );
        continue;
      }
    }
    try {
      started.push(
        await startTarget(kernel, trx, subscriber, {
          input: event.payload,
          trigger: {
            type: "event",
            detail: {
              trigger: subscriber.node_id
                ? `${subscriber.path}#${subscriber.node_id}`
                : subscriber.path,
              event: event.name,
              eventId: id,
              depth: depth + 1,
            },
          },
          idempotencyKey: `event:${id}:${subscriber.resource_id}:${subscriber.node_id}`,
        }),
      );
      await trx
        .updateTable("trigger_state")
        .set({ last_fired_at: new Date() })
        .where("resource_id", "=", subscriber.resource_id)
        .where("node_id", "=", subscriber.node_id)
        .execute();
    } catch (error) {
      // A payload the subscriber's script does not accept must not undo the publish.
      if (!(error instanceof HttpError)) throw error;
      const reason = await maskedPayload(error.message);
      kernel.log.warn(
        { event: event.name, target: subscriber.target_path, reason },
        "an event's subscriber could not be started",
      );
      await recordRefusal(
        kernel,
        subscriber,
        "input",
        `The event ${event.name} does not fit what this starts: ${reason}`,
      );
    }
  }
  return { event: stored, started };
}

const CLOCKS_APART_MS = 5 * 60_000;

/**
 * Publishes one of the platform's own events. It is stored only when
 * something in the workspace subscribes to it: subscriptions are deployed
 * resources, so nothing can be missed, and unheard events cost nothing.
 */
export async function publishPlatformEvent(
  kernel: Kernel,
  event: {
    tenantId: string;
    workspaceId: string;
    /** One the platform lists (`PLATFORM_EVENTS`): what is not listed cannot be listened for. */
    name: PlatformEventName;
    payload: Record<string, unknown>;
    sourceId: string;
    depth: number;
    /** For what happens once to its source: when it did. An event stored for it since is not published again. */
    onceSince?: Date | null | undefined;
  },
): Promise<void> {
  // The schema is what editors and checks tell flows the payload holds. A payload that breaks it
  // is the platform's own mistake: under the tests it is refused, so the mistake fails CI; in a
  // running instance it is logged and still sent on, since dropping it would stop the flows that
  // wait for it.
  const schema = PLATFORM_EVENTS.find((one) => one.name === event.name)?.schema;
  if (!schema) throw new Error(`${event.name} is not an event Volvel lists.`);
  const issues = validateJson(schema, event.payload, "/payload", true);
  if (issues.length > 0) {
    if (process.env.NODE_ENV === "test") {
      throw badRequest(`The payload of ${event.name} does not match its schema.`, issues);
    }
    kernel.log.warn(
      { event: event.name, issues },
      "a platform event's payload does not match its schema; it is sent on as it is",
    );
  }
  const heard = await kernel.db
    .selectFrom("trigger_state")
    .innerJoin("workspace", "workspace.id", "trigger_state.workspace_id")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .select("trigger_state.resource_id")
    .where("trigger_state.workspace_id", "=", event.workspaceId)
    .where("trigger_state.type", "=", "event")
    .where("trigger_state.event_name", "=", event.name)
    .where("trigger_state.enabled", "=", true)
    .where("workspace.triggers_paused", "=", false)
    .where(notPausedAlone)
    .limit(1)
    .executeTakeFirst();
  if (!heard) return;
  if (await instanceTriggersPaused(kernel)) return;
  const published = await kernel.db.transaction().execute(async (trx) => {
    if (event.onceSince) {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`vx_event:${event.name}:${event.sourceId}`}, 0))`.execute(
        trx,
      );
      const stored = await trx
        .selectFrom("event")
        .select("id")
        .where("workspace_id", "=", event.workspaceId)
        // The database dates an event, and this process its source: their clocks can differ.
        .where("occurred_at", ">", new Date(event.onceSince.getTime() - CLOCKS_APART_MS))
        .where("name", "=", event.name)
        .where("source_id", "=", event.sourceId)
        .executeTakeFirst();
      if (stored) return undefined;
    }
    return publishEvent(kernel, trx, {
      tenantId: event.tenantId,
      workspaceId: event.workspaceId,
      name: event.name,
      payload: event.payload,
      source: { type: "platform", id: event.sourceId },
      depth: event.depth,
    });
  });
  if (published) await kickStarted(kernel, published.started);
}
