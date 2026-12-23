/**
 * The assistant's turns, run apart from the connection that asked for them (#725, decision 0029).
 *
 * - A turn runs on the replica that took the person's message or decision, to its end, whether or
 *   not a page reads it. Only the person's Stop, the turn's time limit, and the instance stopping
 *   end it early.
 * - Its events are kept as it goes, in `assistant_turn_event`, numbered from 1. A page that comes
 *   back attaches: it reads what it missed, then the rest as it is written. On the replica that
 *   runs the turn it reads them from memory; on another, from the table.
 * - The replica writes a beat every few seconds. A turn whose beat is old was lost with its replica
 *   (a restart or a failure): the next reader ends it `cut_off`, keeping the text it had streamed.
 * - Stop is noted on the conversation (`stop_asked_at`), which the replica that runs the turn reads
 *   every second, and ended at once when that is this replica.
 */
import { newId } from "@volvel/db";
import type { FastifyBaseLogger } from "fastify";
import type { Db, Trx } from "../audit.js";
import { appendMessageIn } from "../conversations.js";
import { storableJson } from "../storable.js";
import { endLeftActions } from "./action-answers.js";
import type { Ended, ReplyEvent } from "./loop.js";
import { CUT_OFF_WORDS, type ReplyStop, stopWords } from "./words.js";

/** How often the replica that runs a turn says it still does. */
export const BEAT_MS = 5_000;
/** A turn with no beat for this long was lost with its replica. */
export const LOST_AFTER_MS = 30_000;
/** How often Stop, asked on another replica, is looked for. */
const STOP_POLL_MS = 1_000;
/** How often the events written since are kept. */
const FLUSH_MS = 200;
/** How long the instance, stopping, waits for its turns to keep what they wrote. */
const CLOSE_WAIT_MS = 10_000;

/** One event of a turn, numbered from 1 in the order it was sent. */
export interface TurnEvent {
  seq: number;
  type: ReplyEvent["type"];
  data: Record<string, unknown>;
}

/** What a turn's work is given: as the reply's stream was before #725. */
export interface TurnIo {
  emit: (event: ReplyEvent) => void;
  signal: AbortSignal;
  ended: () => { why: Ended; seconds: number };
  /** Starts the turn's clock: after a confirmed change's own wait. */
  startClock: () => void;
}

/** Whether the person has something to see once a turn ends this way. */
export function unseenAfter(stop: ReplyStop | undefined): "ready" | "waiting" | null {
  if (stop === "waiting") return "waiting";
  // The person pressed Stop: they were there.
  if (stop === "stopped") return null;
  return "ready";
}

/** A turn running on this replica. */
export class RunningTurn {
  readonly events: TurnEvent[] = [];
  readonly controller = new AbortController();
  why: Ended = "cut_off";
  done = false;
  readonly #followers = new Set<{ send: (event: TurnEvent) => void; end: () => void }>();
  readonly finished: Promise<void>;
  #finish!: () => void;

  constructor(
    readonly turnId: string,
    readonly conversationId: string,
  ) {
    this.finished = new Promise((resolve) => {
      this.#finish = resolve;
    });
  }

  /** The events sent so far: a turn's `stop` is held until the turn is marked as over. */
  #sent = 0;

  /** Numbers an event and keeps it, and sends it unless it is held. */
  push(type: TurnEvent["type"], data: Record<string, unknown>, hold = false): TurnEvent {
    const event = { seq: this.events.length + 1, type, data };
    this.events.push(event);
    if (!hold) this.#send();
    return event;
  }

  /** Sends what is kept and not yet sent: after a held event, once it may go. */
  #send() {
    for (; this.#sent < this.events.length; this.#sent += 1) {
      const event = this.events[this.#sent] as TurnEvent;
      for (const follower of this.#followers) follower.send(event);
    }
  }

  end() {
    this.#send();
    this.done = true;
    for (const follower of this.#followers) follower.end();
    this.#followers.clear();
    this.#finish();
  }

  /**
   * Sends the events after `after`, then each one as it is written, and ends with the turn.
   * Returns the function that lets go, for a connection that closed.
   */
  follow(after: number, send: (event: TurnEvent) => void, end: () => void): () => void {
    for (const event of this.events.slice(0, this.#sent)) if (event.seq > after) send(event);
    if (this.done) {
      end();
      return () => {};
    }
    const follower = { send, end };
    this.#followers.add(follower);
    return () => this.#followers.delete(follower);
  }

  stop() {
    if (this.controller.signal.aborted) return;
    this.why = "stopped";
    this.controller.abort();
  }
}

export interface StartTurn {
  tenantId: string;
  conversationId: string;
  turnId: string;
  log: FastifyBaseLogger;
  /** The most seconds the turn's reply may take (`ASSISTANT_TURN_SECONDS`). */
  seconds: number;
  run: (io: TurnIo) => Promise<void>;
  /** After the turn's last event, before it is marked as over: what else ends with it. */
  onEnd?: (stop: ReplyStop | undefined) => Promise<void>;
}

/** The turns this replica runs, by conversation. */
export class AssistantTurns {
  readonly #db: Db;
  readonly #log: FastifyBaseLogger | undefined;
  readonly #running = new Map<string, RunningTurn>();
  #closing = false;

  constructor(db: Db, log?: FastifyBaseLogger) {
    this.#db = db;
    this.#log = log;
  }

  /** The turn this replica runs in the conversation, if any. */
  here(conversationId: string): RunningTurn | undefined {
    return this.#running.get(conversationId);
  }

  /** Ends the turn at once, when this replica runs it: the person pressed Stop. */
  stopHere(conversationId: string): boolean {
    const turn = this.#running.get(conversationId);
    if (!turn) return false;
    turn.stop();
    return true;
  }

  /** Starts a turn the caller claimed, and returns it to follow. */
  start(options: StartTurn): RunningTurn {
    const turn = new RunningTurn(options.turnId, options.conversationId);
    this.#running.set(options.conversationId, turn);
    void this.#run(turn, options);
    return turn;
  }

  async #run(turn: RunningTurn, options: StartTurn) {
    const db = this.#db;
    const { conversationId, turnId, tenantId, log, seconds } = options;
    let stop: ReplyStop | undefined;
    let clock: NodeJS.Timeout | undefined;

    // The events are kept in batches, in order, as they are written.
    const pending: TurnEvent[] = [];
    let flushing: Promise<void> = Promise.resolve();
    const flush = () => {
      flushing = flushing.then(async () => {
        const batch = pending.splice(0);
        if (batch.length === 0) return;
        await db
          .insertInto("assistant_turn_event")
          .values(
            batch.map((event) => ({
              tenant_id: tenantId,
              conversation_id: conversationId,
              turn_id: turnId,
              seq: event.seq,
              type: event.type,
              data: storableJson(event.data),
            })),
          )
          .execute()
          .catch((error) => log.warn({ err: error }, "The assistant's reply could not be kept"));
      });
      return flushing;
    };
    const flusher = setInterval(() => void flush(), FLUSH_MS);

    // Every second: Stop asked on any replica; every few, the beat that says the turn is alive.
    let ticks = 0;
    const watcher = setInterval(() => {
      ticks += 1;
      const beat = ticks % Math.round(BEAT_MS / STOP_POLL_MS) === 0;
      void (async () => {
        const row = beat
          ? await db
              .updateTable("assistant_conversation")
              .set({ replying_beat: new Date() })
              .where("id", "=", conversationId)
              .where("turn_id", "=", turnId)
              .returning(["stop_asked_at"])
              .executeTakeFirst()
          : await db
              .selectFrom("assistant_conversation")
              .select(["stop_asked_at", "turn_id"])
              .where("id", "=", conversationId)
              .executeTakeFirst()
              .then((one) => (one?.turn_id === turnId ? one : undefined));
        if (turn.controller.signal.aborted) return;
        // Gone: the conversation was deleted. Nothing is kept for it any more.
        if (!row) turn.controller.abort();
        else if (row.stop_asked_at) turn.stop();
      })().catch(() => undefined);
    }, STOP_POLL_MS);

    const emit = (event: ReplyEvent) => {
      const { type, ...data } = event;
      if (event.type === "stop") stop = event.reason;
      // The end is sent once the turn is marked as over, with what the person has to see: a page
      // that says it saw it then is never answered by an older mark.
      pending.push(turn.push(type, data, event.type === "stop"));
    };
    try {
      await options.run({
        emit,
        signal: turn.controller.signal,
        ended: () => ({ why: turn.why, seconds }),
        startClock: () => {
          clock = setTimeout(() => {
            if (turn.controller.signal.aborted) return;
            turn.why = "limit";
            turn.controller.abort();
          }, seconds * 1000);
        },
      });
    } catch (error) {
      log.error({ err: error }, "The assistant's reply failed");
      // A failure on the instance ends the reply, saying so.
      if (stop === undefined) emit({ type: "stop", reason: "error", message: stopWords("error") });
    } finally {
      clearTimeout(clock);
      clearInterval(watcher);
      clearInterval(flusher);
      await flush();
      await options.onEnd?.(stop).catch(() => undefined);
      await db
        .updateTable("assistant_conversation")
        .set({
          replying_since: null,
          replying_beat: null,
          stop_asked_at: null,
          unseen: unseenAfter(stop),
        })
        .where("id", "=", conversationId)
        .where("turn_id", "=", turnId)
        .execute()
        .catch((error) =>
          log.error({ err: error }, "The assistant's reply could not be marked as over"),
        );
      // A change whose end could not be kept is not left as being done.
      await endLeftActions(db, conversationId).catch((error) =>
        log.error({ err: error }, "A change of the assistant could not be marked as over"),
      );
      if (this.#running.get(conversationId) === turn) this.#running.delete(conversationId);
      turn.end();
    }
  }

  /**
   * The instance is stopping: its turns end now, `cut_off`, each keeping what it wrote. A turn not
   * done in time is ended by the next reader, as a lost one.
   */
  async close() {
    if (this.#closing) return;
    this.#closing = true;
    const turns = [...this.#running.values()];
    for (const turn of turns) turn.controller.abort();
    await Promise.race([
      Promise.all(turns.map((turn) => turn.finished)),
      new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref()),
    ]);
  }

  /**
   * Ends the turns lost with their replica: a beat older than `LOST_AFTER_MS`, of the person's
   * conversations or of one. Each ends `cut_off`, keeping the text it streamed in the step it was
   * writing, and says so on its stream. A turn this replica runs is never lost. The changes such
   * a turn was making end with it (`endLeftActions`), as do any an older version left in the
   * conversation asked for.
   */
  async closeLost(where: { memberId?: string; conversationId?: string }) {
    const db = this.#db;
    const here = [...this.#running.keys()];
    const cutoff = new Date(Date.now() - LOST_AFTER_MS);
    const candidates = await db
      .selectFrom("assistant_conversation")
      .select("id")
      .where("replying_since", "is not", null)
      .where((eb) => eb.or([eb("replying_beat", "is", null), eb("replying_beat", "<", cutoff)]))
      .$if(where.memberId !== undefined, (q) => q.where("member_id", "=", where.memberId as string))
      .$if(where.conversationId !== undefined, (q) =>
        q.where("id", "=", where.conversationId as string),
      )
      .$if(here.length > 0, (q) => q.where("id", "not in", here))
      .execute();
    for (const { id } of candidates) {
      // The claim and the tidy-up are one transaction, so that a failed one is found again. The
      // claim clears the "replying" flags only while the turn is still lost (another replica may
      // have taken it, or a beat may have come in), so whoever wins returns the row and the loser
      // returns nothing. `endLost` keeps the streamed text and sets `unseen` on the same
      // transaction. If any write fails, it rolls back, the flags return as they were, and the next
      // `closeLost` picks the turn up again.
      try {
        await db.transaction().execute(async (trx) => {
          const claimed = await trx
            .updateTable("assistant_conversation")
            .set({ replying_since: null, replying_beat: null, stop_asked_at: null })
            .where("id", "=", id)
            .where("replying_since", "is not", null)
            .where((eb) =>
              eb.or([eb("replying_beat", "is", null), eb("replying_beat", "<", cutoff)]),
            )
            .returning(["id", "tenant_id", "turn_id"])
            .executeTakeFirst();
          if (!claimed) return;
          await endLost(trx, claimed);
          await endLeftActions(trx, claimed.id);
        });
      } catch (error) {
        // Left to be retried, not dropped (see above). Keep going with the other lost turns.
        this.#log?.warn(
          { err: error, conversationId: id },
          "A lost reply was not tidied up; it will be retried",
        );
      }
    }
    if (where.conversationId !== undefined) {
      await endLeftActions(db, where.conversationId).catch((error) =>
        this.#log?.warn({ err: error }, "A change left behind was not ended; it will be retried"),
      );
    }
  }
}

/**
 * Ends one lost turn: what it streamed in its last step kept, then `cut_off`. Runs on the caller's
 * transaction so the whole tidy-up commits or rolls back together.
 */
async function endLost(db: Trx, turn: { id: string; tenant_id: string; turn_id: string | null }) {
  const events = turn.turn_id
    ? await db
        .selectFrom("assistant_turn_event")
        .select(["seq", "type", "data"])
        .where("conversation_id", "=", turn.id)
        .where("turn_id", "=", turn.turn_id)
        .orderBy("seq")
        .execute()
    : [];
  const ended = events.find((one) => one.type === "stop");
  if (ended) {
    // It ended, and its replica went before it said so.
    const reason = (ended.data as { reason?: ReplyStop }).reason;
    await db
      .updateTable("assistant_conversation")
      .set({ unseen: unseenAfter(reason) })
      .where("id", "=", turn.id)
      .execute();
    return;
  }
  // The text of the step it was writing: after the step before it reported what it used.
  const lastUsage = events.findLastIndex((one) => one.type === "usage");
  const text = events
    .slice(lastUsage + 1)
    .filter((one) => one.type === "text")
    .map((one) => String((one.data as { delta?: unknown }).delta ?? ""))
    .join("");
  const kept = await appendMessageIn(db, {
    conversationId: turn.id,
    tenantId: turn.tenant_id,
    role: "assistant",
    parts: text ? [{ type: "text", text }] : [],
    stop: "cut_off",
    stopMessage: CUT_OFF_WORDS,
  });
  if (turn.turn_id) {
    const next = (events.at(-1)?.seq ?? 0) + 1;
    await db
      .insertInto("assistant_turn_event")
      .values([
        {
          tenant_id: turn.tenant_id,
          conversation_id: turn.id,
          turn_id: turn.turn_id,
          seq: next,
          type: "saved",
          data: JSON.stringify({ messageId: kept.id }),
        },
        {
          tenant_id: turn.tenant_id,
          conversation_id: turn.id,
          turn_id: turn.turn_id,
          seq: next + 1,
          type: "stop",
          data: JSON.stringify({ reason: "cut_off", message: CUT_OFF_WORDS }),
        },
      ])
      .execute();
  }
  await db
    .updateTable("assistant_conversation")
    .set({ unseen: "ready" })
    .where("id", "=", turn.id)
    .execute();
}

/** A new turn's id. */
export const newTurnId = () => newId();
