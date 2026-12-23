import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { JSONValue } from "@volvel/assistant";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { ANSWER_MAX, ASK_PERSON, answerResult, SKIPPED_RESULT } from "../kernel/assistant/ask.js";
import { type DashboardProposal, undoDashboardSave } from "../kernel/assistant/dashboard-tools.js";
import {
  APPLIED_IN_EDITOR,
  DRAFT_KINDS,
  type DraftKind,
  type DraftProposal,
  savesCode,
  schemaVersionOf,
} from "../kernel/assistant/draft-tools.js";
import {
  ACTION_TTL_MS,
  answerCall,
  callTool,
  type ReplyEvent,
  resultMessageOf,
  runReply,
} from "../kernel/assistant/loop.js";
import {
  isRefusal,
  type Masking,
  maskingFor,
  workspaceOfCall,
} from "../kernel/assistant/masking.js";
import { permissionsText, type Standing, standingIn } from "../kernel/assistant/may.js";
import { ScreenContext } from "../kernel/assistant/screen.js";
import { screenContext, systemText } from "../kernel/assistant/system.js";
import {
  type AssistantTool,
  assistantCaller,
  assistantTools,
  type ChatMode,
  resolveCall,
  type ToolChat,
  unaskedRuns,
} from "../kernel/assistant/tools.js";
import {
  LOST_AFTER_MS,
  newTurnId,
  type TurnEvent,
  type TurnIo,
} from "../kernel/assistant/turns.js";
import {
  CLOSED_WORDS,
  capWords,
  DECLINED_RESULT,
  EXPIRED_RESULT,
  UNDONE_RESULT,
  type unknownResult,
  WROTE_AGAIN,
  WROTE_AGAIN_RESULT,
} from "../kernel/assistant/words.js";
import { assistantAdapter, assistantStateOf, openAssistantKey } from "../kernel/assistant.js";
import type { Db } from "../kernel/audit.js";
import { discardDraft } from "../kernel/authoring.js";
import { appendMessage, PERSON_TEXT_MAX, tenantMonthTokens } from "../kernel/conversations.js";
import { saveDraftAs } from "../kernel/drafts.js";
import {
  badRequest,
  conflict,
  forbidden,
  forbiddenBecause,
  HttpError,
  notFound,
} from "../kernel/errors.js";
import { REDACTED, redactKnown, redactText } from "../kernel/execution/redact.js";
import { access, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { Id } from "./shared.js";
import { startEventStream } from "./sse.js";

const WRITE = "assistant:write";
const READ = "assistant:read";

/** How often a reply written on another replica is looked at again, while it is read. */
const FOLLOW_POLL_MS = 300;

/** Replies one person may have running at once, across their conversations. */
export const MAX_REPLIES_PER_PERSON = 2;

/** Messages and decisions one person may send in a minute, both routes together. */
const REPLY_LIMIT = {
  max: 60,
  timeWindow: "1 minute",
  hook: "preHandler" as const,
  keyGenerator: (request: FastifyRequest) =>
    `assistant-reply:${request.ctx?.principal.type}:${request.ctx?.principal.id ?? request.ip}`,
};

const STREAM_DESCRIPTION =
  "A `text/event-stream`. Each event's `data` is JSON: `text` `{delta}` as the reply is written; `tool` `{id, name, phase, summary}` as a tool runs (`running`, `done` or `failed`), in words, never its input; `action` `{id, tool, summary, diff?}` for a change that waits for the person; `usage` `{input, output}` after each call to the provider; `saved` `{messageId}` once the reply is kept; and last `stop` `{reason, message}`. `reason` is `end`, `waiting` (a change waits for Do it), `length`, `refusal`, `error`, `rate_limited`, `cap_reached`, `limit` (the most steps or time one reply may take), `stopped` or `cut_off`; `message` says what happened and what to do, empty when nothing needs saying. Each event's `id` is its number in the reply, from 1. The reply runs on the instance apart from the connection (#725): closing it, when the page closes or reloads or the network goes, leaves the reply running, and `GET …/reply?after=<id>` reads what was missed, then the rest. Only `/stop` (`stopped`) and the time limit (`limit`) end a reply early; `cut_off` says the instance stopped while it wrote. Proxies in front must not buffer the response.";

const Stream = Type.String({ description: STREAM_DESCRIPTION });

/** The words for a conversation that is not the caller's, or no longer there. */
const gone = () =>
  new HttpError(404, "not_found", "This conversation was deleted or is not yours.");

/**
 * The assistant's replies (#262, decision 0010): a message, and the person's decision on a change
 * the assistant proposed, each answered as a stream. Every write is a tool's, made as the person
 * once they confirm it, and audited as theirs with `via: "assistant"`. The messages are the
 * person's own data, kept without an audit entry, as their conversations are.
 */
export function assistantReplyRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/assistant/conversations/:id";

    const personOf = (ctx: RequestContext, permission = WRITE): string => {
      const principal = ctx.principal;
      if (principal.type !== "member" || principal.appTenantId !== undefined || !principal.id) {
        throw forbidden(permission);
      }
      return principal.id;
    };

    /** The conversation, if it is the caller's. */
    const conversationOf = async (tenantId: string, member: string, id: string) => {
      const row = await db
        .selectFrom("assistant_conversation")
        .select(["id", "workspace_id", "mode"])
        .where("id", "=", id)
        .where("tenant_id", "=", tenantId)
        .where("member_id", "=", member)
        .executeTakeFirst();
      if (!row) throw gone();
      return row;
    };

    /**
     * Whether the assistant may answer in this tenant now, as an ordinary error before any stream
     * opens: the instance's switch, the operator's, the tenant's settings and its key.
     */
    const readySettings = async (tenantId: string) => {
      const state = await assistantStateOf(kernel, db, tenantId);
      if (state.state === "off") {
        throw new HttpError(
          409,
          "assistant_off",
          state.offBy === "tenant"
            ? "The assistant is turned off for this tenant. A tenant admin can turn it on under Governance › AI assistant."
            : state.offBy === "operator"
              ? "An operator of this instance turned the assistant off for this tenant. Only an operator can turn it on again."
              : "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF. Only an operator can turn it on again.",
        );
      }
      if (state.state === "not_set_up") {
        throw new HttpError(
          409,
          "assistant_not_set_up",
          "The assistant is not set up in this tenant yet. A tenant admin chooses a provider, a model and a key under Governance › AI assistant.",
        );
      }
      const settings = await db
        .selectFrom("tenant_assistant")
        .select([
          "provider",
          "model",
          "credential",
          "monthly_cap_tokens",
          "auto_allowed",
          "thinking",
        ])
        .where("tenant_id", "=", tenantId)
        .executeTakeFirstOrThrow();
      return {
        provider: settings.provider,
        model: settings.model as string,
        sealed: settings.credential as Buffer,
        cap: settings.monthly_cap_tokens === null ? null : Number(settings.monthly_cap_tokens),
        autoAllowed: settings.auto_allowed,
        thinking: settings.thinking,
      };
    };

    const capReached = async (tenantId: string, cap: number | null) =>
      cap !== null && (await tenantMonthTokens(db, tenantId)) >= cap;

    /**
     * Marks the conversation as answering, at most one reply at a time in it and at most
     * `MAX_REPLIES_PER_PERSON` at once for the person, on every replica. A reply in the background,
     * with no page reading it, counts (#725). Returns the new turn's id.
     */
    const claim = async (ctx: RequestContext, member: string, conversationId: string) => {
      // A turn lost with its replica is ended first, so it holds nothing up.
      await kernel.assistantTurns.closeLost({ memberId: member });
      const turnId = newTurnId();
      await ctx.keepPreference((keep) =>
        keep.transaction().execute(async (trx) => {
          await trx
            .selectFrom("member")
            .select("id")
            .where("id", "=", member)
            .forUpdate()
            .executeTakeFirst();
          const busy = await trx
            .selectFrom("assistant_conversation")
            .select(["id"])
            .where("member_id", "=", member)
            .where("replying_since", "is not", null)
            .where("replying_beat", ">", new Date(Date.now() - LOST_AFTER_MS))
            .execute();
          if (busy.some((one) => one.id === conversationId)) {
            throw new HttpError(
              409,
              "conversation_busy",
              "The assistant is still answering in this conversation. Wait for it to end, or stop it, then send again.",
            );
          }
          if (busy.length >= MAX_REPLIES_PER_PERSON) {
            throw new HttpError(
              429,
              "too_many_streams",
              `The assistant is still writing ${MAX_REPLIES_PER_PERSON === 2 ? "two replies" : `${MAX_REPLIES_PER_PERSON} replies`} for you in other chats, the most it writes at once. Wait for one to end, or open it and stop it.`,
              undefined,
              { "retry-after": "5" },
            );
          }
          const last = await trx
            .selectFrom("assistant_message")
            .select((eb) => eb.fn.max("seq").as("seq"))
            .where("conversation_id", "=", conversationId)
            .executeTakeFirst();
          const now = new Date();
          await trx
            .updateTable("assistant_conversation")
            .set({
              replying_since: now,
              replying_beat: now,
              stop_asked_at: null,
              turn_id: turnId,
              turn_from_seq: Number(last?.seq ?? 0),
              unseen: null,
            })
            .where("id", "=", conversationId)
            .execute();
          // Only the latest turn's events are kept.
          await trx
            .deleteFrom("assistant_turn_event")
            .where("conversation_id", "=", conversationId)
            .execute();
        }),
      );
      return turnId;
    };

    /** A claim that is not used: refused after it was taken. */
    const release = (ctx: RequestContext, conversationId: string) =>
      ctx.keepPreference((keep) =>
        keep
          .updateTable("assistant_conversation")
          .set({ replying_since: null, replying_beat: null, stop_asked_at: null })
          .where("id", "=", conversationId)
          .execute(),
      );

    /** The workspace the tools work in: the screen's, when it names one of the tenant's, or the conversation's. */
    const workspaceOf = async (
      tenantId: string,
      wanted: string | null | undefined,
    ): Promise<(WorkspaceRef & { name: string }) | undefined> => {
      if (!wanted || !/^[0-9a-f-]{36}$/i.test(wanted)) return undefined;
      const row = await db
        .selectFrom("workspace")
        .select(["id", "tenant_id", "slug", "name"])
        .where("id", "=", wanted)
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst();
      return row
        ? { id: row.id, tenantId: row.tenant_id, slug: row.slug, name: row.name }
        : undefined;
    };

    /**
     * The instructions for this person in this workspace: the same bytes on any page, any day and
     * in either mode, which go with each message instead (#369).
     */
    const systemFor = async (
      tenantId: string,
      member: string,
      workspace: { name: string; slug: string } | undefined,
      standing: Promise<Standing> | undefined,
    ) => {
      const [person, tenant, permissions] = await Promise.all([
        db
          .selectFrom("member")
          .select(["name", "email"])
          .where("id", "=", member)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("tenant")
          .select(["name", "slug"])
          .where("id", "=", tenantId)
          .executeTakeFirstOrThrow(),
        // What the person may do here (#390): read once, with the tools' own reading.
        standing?.then(permissionsText),
      ]);
      return systemText({ person, tenant, workspace, permissions });
    };

    /**
     * Runs the turn on this replica, apart from the connection (#725), and follows it on this
     * request's stream until it ends or the connection closes. A closed connection leaves the turn
     * running: only Stop, the time limit, and the instance stopping end it early.
     */
    const stream = (
      request: FastifyRequest,
      reply: FastifyReply,
      tenantId: string,
      conversationId: string,
      turnId: string,
      run: (io: TurnIo) => Promise<void>,
    ) => {
      const turn = kernel.assistantTurns.start({
        tenantId,
        conversationId,
        turnId,
        log: request.log,
        seconds: kernel.config.limits.assistantTurnSeconds,
        run,
        // The reply is over: the assistant reads no draft any more. A change it prepared that
        // waits for the person is still shown being prepared, until it is decided (#276).
        onEnd: (stop) =>
          kernel.stream.presence.assistantDone(conversationId, {
            keepPreparing: stop === "waiting",
          }),
      });
      return follow(request, reply, (send, end) => turn.follow(0, send, end));
    };

    /** Sends a turn's events on a new stream, each with its number as its id. */
    const follow = (
      request: FastifyRequest,
      reply: FastifyReply,
      attach: (send: (event: TurnEvent) => void, end: () => void) => () => void,
    ) =>
      new Promise<void>((resolve) => {
        const sse = startEventStream(request, reply);
        let letGo = () => {};
        const end = () => {
          letGo();
          sse.end();
          resolve();
        };
        reply.raw.once("close", end);
        letGo = attach((event) => sse.send(event.type, event.data, String(event.seq)), end);
      });

    /** The conversation's mode: Auto only while the tenant allows it (#288). */
    const modeOf = async (
      conversationId: string,
      settings: Awaited<ReturnType<typeof readySettings>>,
    ): Promise<ChatMode> => {
      const { mode: kept } = await db
        .selectFrom("assistant_conversation")
        .select("mode")
        .where("id", "=", conversationId)
        .executeTakeFirstOrThrow();
      return kept === "auto" && settings.autoAllowed ? "auto" : "ask_first";
    };

    /** Everything a reply runs with, for this person, in this conversation, in its mode. */
    const replySetup = async (
      ctx: RequestContext,
      tenantId: string,
      member: string,
      conversationId: string,
      settings: Awaited<ReturnType<typeof readySettings>>,
      workspace: (WorkspaceRef & { name: string }) | undefined,
    ) => {
      const mode = await modeOf(conversationId, settings);
      // One object the tools and the caller share: the loop names on it the action Auto runs.
      const chat: ToolChat = { conversationId, tenantId };
      // One caller, so the tool list and the instructions' summary read the person's standing
      // once, and cannot part ways (#390).
      const caller = assistantCaller(ctx, chat);
      const [key, tools, system, listed] = await Promise.all([
        openAssistantKey(kernel, db, tenantId, settings.sealed),
        assistantTools(kernel, caller, workspace, chat),
        systemFor(
          tenantId,
          member,
          workspace,
          workspace ? standingIn(kernel, caller, workspace) : undefined,
        ),
        mode === "auto" ? unaskedRuns(db, tenantId) : Promise.resolve(new Set<string>()),
      ]);
      return {
        key,
        tools,
        system,
        mode,
        listed,
        chat,
        autoSteps: kernel.config.limits.assistantAutoSteps,
        draftOpen: (diff: JSONValue | undefined) =>
          workspace ? draftOpenWords(ctx, workspace, diff) : undefined,
        masking: maskingFor(
          kernel,
          db,
          tenantId,
          workspace ? { id: workspace.id, slug: workspace.slug } : undefined,
        ),
      };
    };

    /**
     * Expires the changes still waiting in a conversation that waited longer than `olderThan`, and
     * tells the model they were not done. With no `olderThan`, the person sent a new message: what
     * still waits is declined, kept as declined because they wrote again (#269).
     */
    const expire = async (ctx: RequestContext, conversationId: string, olderThan?: Date) => {
      const wroteAgain = olderThan === undefined;
      const expired = await ctx.keepPreference((keep) =>
        keep
          .updateTable("assistant_action")
          .set(
            wroteAgain
              ? {
                  status: "declined",
                  result: JSON.stringify({ declined: WROTE_AGAIN }),
                  decided_at: new Date(),
                }
              : { status: "expired", decided_at: new Date() },
          )
          .where("conversation_id", "=", conversationId)
          .where("status", "=", "pending")
          .$if(olderThan !== undefined, (q) => q.where("created_at", "<", olderThan as Date))
          .returning(["id", "message_id", "call_id", "tool"])
          .execute(),
      );
      for (const action of expired) {
        await ctx.keepPreference((keep) =>
          answerCall(
            keep,
            conversationId,
            action,
            wroteAgain ? WROTE_AGAIN_RESULT : EXPIRED_RESULT,
            true,
            null,
          ),
        );
      }
      return expired;
    };

    app.post(
      `${base}/messages`,
      {
        config: { access: access.tenant(WRITE), preference: true, rateLimit: REPLY_LIMIT },
        schema: {
          summary: "Ask the assistant, and read its reply as it is written",
          description:
            "Keeps the caller's message in one of their own conversations and answers with the assistant's reply as a stream. The assistant acts as the caller: it reads what they may read, and any change it wants waits as an `action` for the caller to confirm, so nothing is written by this request. A change still waiting from before is declined, not done, once a new message is sent. Refused as an ordinary error, before any stream opens, when the assistant is off (`assistant_off`), not set up (`assistant_not_set_up`), past the tenant's monthly cap (`cap_reached`), still answering in this conversation (`conversation_busy`), or writing two replies for the caller already (`too_many_streams`). Needs `assistant:write`, which no wildcard gives.",
          tags: ["assistant"],
          produces: ["text/event-stream"],
          params: Type.Object({ t: Id, id: Id }),
          body: Type.Object({
            text: Type.String({
              minLength: 1,
              maxLength: PERSON_TEXT_MAX * 2,
              description: `What the person says, up to ${PERSON_TEXT_MAX.toLocaleString("en")} characters.`,
            }),
            context: Type.Optional(Type.Union([ScreenContext, Type.Null()])),
          }),
          response: { 200: Stream },
        },
      },
      async (request, reply) => {
        const { ctx, params, body } = request;
        const member = personOf(ctx);
        const conversation = await conversationOf(params.t, member, params.id);
        if (body.text.trim() === "")
          throw new HttpError(400, "bad_request", "Say something to the assistant.");
        const settings = await readySettings(params.t);
        if (await capReached(params.t, settings.cap)) {
          throw new HttpError(429, "cap_reached", capWords());
        }
        const screen = screenContext(body.context ?? null);
        const named = body.context?.workspaceId;
        const workspace = await workspaceOf(params.t, named ?? conversation.workspace_id);
        // The screen names where the person is; a workspace of another tenant is not anywhere they can be.
        if (named && !workspace) {
          throw new HttpError(
            400,
            "bad_request",
            "The screen sent with the message names a workspace that is not in this tenant.",
          );
        }
        const turnId = await claim(ctx, member, params.id);
        let setup: Awaited<ReturnType<typeof replySetup>>;
        try {
          // What waited for the person is not done once they move on.
          await expire(ctx, params.id);
          const mode = await modeOf(params.id, settings);
          await ctx.keepPreference((keep) =>
            appendMessage(keep, {
              conversationId: params.id,
              tenantId: params.t,
              role: "user",
              parts: [{ type: "text", text: body.text }],
              context: screen,
              // Kept with the message, which says it to the model each time it is sent (#369).
              mode,
            }),
          );
          setup = await replySetup(ctx, params.t, member, params.id, settings, workspace);
        } catch (error) {
          await release(ctx, params.id);
          throw error;
        }
        await stream(
          request,
          reply,
          params.t,
          params.id,
          turnId,
          async ({ emit, signal, ended, startClock }) => {
            startClock();
            await runReply({
              db,
              keep: (change) => ctx.keepPreference(change),
              tenantId: params.t,
              conversationId: params.id,
              workspaceId: workspace?.id ?? null,
              masking: setup.masking,
              provider: settings.provider,
              adapter: assistantAdapter(kernel, settings.provider, signal, {
                tenantId: params.t,
                conversationId: params.id,
              }),
              key: setup.key,
              model: settings.model,
              thinking: settings.thinking,
              system: setup.system,
              tools: setup.tools,
              maxSteps: kernel.config.limits.assistantMaxSteps,
              trimAt: kernel.config.limits.assistantTrimAt,
              mode: setup.mode,
              listed: setup.listed,
              autoSteps: setup.autoSteps,
              chat: setup.chat,
              draftOpen: setup.draftOpen,
              signal,
              ended,
              capReached: () => capReached(params.t, settings.cap),
              emit,
            });
          },
        );
      },
    );

    app.get(
      `${base}/reply`,
      {
        config: { access: access.tenant(READ) },
        schema: {
          summary: "Read the reply being written again, from where the caller left it",
          description:
            "The latest reply of one of the caller's own conversations, as a stream: its events after `after`, then each one as it is written, until its `stop`. The reply runs on the instance apart from any page (#725), so a page that was closed, reloaded or left reads what it missed here. A reply that already ended sends what is left of it and its `stop`. A reply lost when the instance stopped is ended `cut_off` first, keeping what it wrote. 404 `no_reply` when nothing was written in the conversation since this version. Needs `assistant:read`.",
          tags: ["assistant"],
          produces: ["text/event-stream"],
          params: Type.Object({ t: Id, id: Id }),
          querystring: Type.Object({
            after: Type.Optional(
              Type.Integer({
                minimum: 0,
                description:
                  "The `id` of the last event the caller read. 0, the start, when absent.",
              }),
            ),
          }),
          response: { 200: Stream },
        },
      },
      async (request, reply) => {
        const { ctx, params, query } = request;
        const member = personOf(ctx, READ);
        await conversationOf(params.t, member, params.id);
        await kernel.assistantTurns.closeLost({ conversationId: params.id });
        const row = await db
          .selectFrom("assistant_conversation")
          .select(["turn_id"])
          .where("id", "=", params.id)
          .executeTakeFirstOrThrow();
        const turnId = row.turn_id;
        if (!turnId) {
          throw new HttpError(
            404,
            "no_reply",
            "No reply is kept to read again in this conversation. Its messages are all there is.",
          );
        }
        const after = query.after ?? 0;
        const here = kernel.assistantTurns.here(params.id);
        if (here?.turnId === turnId) {
          await follow(request, reply, (send, end) => here.follow(after, send, end));
          return;
        }
        // Written on another replica, or over: read from what is kept, and look again for more.
        await follow(request, reply, (send, end) => {
          let last = after;
          let gone = false;
          let looks = 0;
          let graced = false;
          void (async () => {
            while (!gone) {
              // Whether it is over, read first: its end is sent only once it is marked as over.
              const now = await db
                .selectFrom("assistant_conversation")
                .select(["turn_id", "replying_since"])
                .where("id", "=", params.id)
                .executeTakeFirst();
              const over = now?.turn_id !== turnId || now?.replying_since === null;
              const events = await db
                .selectFrom("assistant_turn_event")
                .select(["seq", "type", "data"])
                .where("conversation_id", "=", params.id)
                .where("turn_id", "=", turnId)
                .where("seq", ">", last)
                .orderBy("seq")
                .execute();
              for (const one of events) {
                if (one.type === "stop" && !over) break;
                last = one.seq;
                send({
                  seq: one.seq,
                  type: one.type as TurnEvent["type"],
                  data: one.data as Record<string, unknown>,
                });
                if (one.type === "stop") return end();
              }
              // Over, deleted, or another turn began, and every event read: nothing more is coming.
              // Once more first: a lost turn is marked as over before its end is kept.
              if (over && (graced || now?.turn_id !== turnId)) return end();
              if (over) graced = true;
              await new Promise((resolve) => setTimeout(resolve, FOLLOW_POLL_MS));
              looks += 1;
              // Now and then: whether the replica that writes it is still there.
              if (looks % 10 === 0) {
                await kernel.assistantTurns.closeLost({ conversationId: params.id });
              }
            }
          })().catch((error) => {
            request.log.warn({ err: error }, "The assistant's reply could not be read again");
            end();
          });
          return () => {
            gone = true;
          };
        });
      },
    );

    app.post(
      `${base}/stop`,
      {
        config: { access: access.tenant(WRITE), preference: true, rateLimit: REPLY_LIMIT },
        schema: {
          summary: "Stop the reply being written",
          description:
            "Stops the reply being written in one of their own conversations, whichever replica writes it. It ends `stopped`, keeping what was written, and every stream that reads it says so. Closing a stream does not stop a reply: it goes on, and `GET …/reply` reads it again. `asked` is false when no reply was being written. Needs `assistant:write`.",
          tags: ["assistant"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 200: Type.Object({ asked: Type.Boolean() }) },
        },
      },
      async ({ ctx, params }) => {
        const member = personOf(ctx);
        await conversationOf(params.t, member, params.id);
        const marked = await ctx.keepPreference((keep) =>
          keep
            .updateTable("assistant_conversation")
            .set({ stop_asked_at: new Date() })
            .where("id", "=", params.id)
            .where("replying_since", "is not", null)
            .executeTakeFirst(),
        );
        // Ended at once when this replica runs it; another reads the note within a second.
        kernel.assistantTurns.stopHere(params.id);
        return { asked: Number(marked.numUpdatedRows) > 0 };
      },
    );

    app.post(
      `${base}/actions/:actionId`,
      {
        config: { access: access.tenant(WRITE), preference: true, rateLimit: REPLY_LIMIT },
        schema: {
          summary:
            "Do, or decline, a change the assistant proposed, and read the reply that follows",
          description:
            '`do` makes the change as the caller, checking their permission again now, and audits it as theirs with `via: "assistant"`, the conversation and the action. `decline` does nothing and writes nothing. Either way the assistant goes on from there, answered as a stream like a message\'s; while other changes of the same reply still wait, it ends with `stop: waiting`. A change is decided once: pressing it again, from this tab or another, answers 409 `action_closed`, as does one that waited 30 minutes or was declined when a new message was sent. Changes are decided in the order they were proposed: one pressed before an earlier one still waits answers 409 `not_in_order`. Needs `assistant:write`.',
          tags: ["assistant"],
          produces: ["text/event-stream"],
          params: Type.Object({ t: Id, id: Id, actionId: Id }),
          body: Type.Object({
            decision: Type.Union(
              [
                Type.Literal("do"),
                Type.Literal("decline"),
                Type.Literal("applied"),
                Type.Literal("answer"),
              ],
              {
                description:
                  "`do` makes the change; `decline` leaves it undone, or leaves a question unanswered. `applied` says a draft's change was applied in its open editor by the person's Apply, which the editor's own save keeps: nothing is saved here (decision 0010, 3). `answer` answers a question the assistant asked (`ask_person`, #288), with `answer`.",
              },
            ),
            answer: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: ANSWER_MAX,
                description: `The person's answer to a question, up to ${ANSWER_MAX} characters. Only with \`answer\`.`,
              }),
            ),
            secret: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 65536,
                description:
                  "What the person typed in the card's secure field, for a change that binds a data source or connection (#379): its password or credential. Only with `do`. It goes to the binding, sealed, and is never kept with the conversation, sent to the provider, returned or audited.",
              }),
            ),
          }),
          response: { 200: Stream },
        },
      },
      async (request, reply) => {
        const { ctx, params, body } = request;
        const member = personOf(ctx);
        await conversationOf(params.t, member, params.id);
        const settings = await readySettings(params.t);
        const action = await db
          .selectFrom("assistant_action")
          .selectAll()
          .where("id", "=", params.actionId)
          .where("conversation_id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!action) throw notFound("The change");
        // A secret goes only with Do it (#379): never with a refusal or an answer.
        if (body.secret !== undefined && body.decision !== "do") {
          throw badRequest("Only Do it takes a password. Nothing was done.");
        }
        const closed = (status: keyof typeof CLOSED_WORDS) =>
          new HttpError(409, "action_closed", CLOSED_WORDS[status]);
        if (action.status !== "pending") {
          // Nobody knows whether it was done: never said to have failed.
          const end = action.result as Partial<ReturnType<typeof unknownResult>> | null;
          if (end?.unknown && end.error) throw new HttpError(409, "action_closed", end.error);
          throw closed(action.status);
        }
        if (action.created_at.getTime() < Date.now() - ACTION_TTL_MS) {
          await expire(ctx, params.id, new Date(Date.now() - ACTION_TTL_MS));
          throw closed("expired");
        }
        const before = await db
          .selectFrom("assistant_action")
          .select("id")
          .where("message_id", "=", action.message_id)
          .where("position", "<", action.position)
          .where("status", "=", "pending")
          .executeTakeFirst();
        if (before) {
          // Its own code, so the console keeps the card waiting behind the one before (#460).
          throw new HttpError(
            409,
            "not_in_order",
            "Decide the change proposed before this one first: they are decided in order.",
          );
        }

        const workspace = await workspaceOf(params.t, action.workspace_id);
        let tool: AssistantTool | undefined;
        if (body.decision !== "decline") {
          // The permission is checked again now, not when the change was proposed.
          const chat = { conversationId: params.id, tenantId: params.t, actionId: action.id };
          tool = (await assistantTools(kernel, assistantCaller(ctx, chat), workspace, chat)).find(
            (one) => one.name === action.tool,
          );
          if (!tool) {
            throw action.permission
              ? new HttpError(
                  403,
                  "forbidden",
                  `This needs the ${action.permission} permission, which you no longer hold here, so it was not done.`,
                )
              : forbiddenBecause(
                  "You may no longer do this here, or it is gone, so it was not done.",
                );
          }
          // `run` and `start` check the script or flow by path, now (#371): one the person may
          // no longer run, or that is gone, is refused as a tool they lack would be.
          if (tool.resolve && action.input && typeof action.input === "object") {
            try {
              await tool.resolve(action.input as Record<string, unknown>);
            } catch (error) {
              if (error instanceof HttpError && [403, 404].includes(error.statusCode)) {
                throw action.permission
                  ? new HttpError(
                      403,
                      "forbidden",
                      `This needs the ${action.permission} permission, which you no longer hold here, so it was not done.`,
                    )
                  : forbiddenBecause(
                      "You may no longer do this here, or it is gone, so it was not done.",
                    );
              }
              if (!(error instanceof HttpError)) throw error;
            }
          }
          // Only a draft is applied in its editor: anything else is made here, at Do it.
          if (body.decision === "applied" && tool.effect !== "draft") {
            throw conflict("Only a change to a draft is applied in its editor. Press Do it.");
          }
          // A question is answered, and only a question is (#288).
          if ((body.decision === "answer") !== (tool.effect === "ask")) {
            throw badRequest(
              tool.effect === "ask"
                ? "This is a question: answer it, or leave it unanswered."
                : "Only a question the assistant asked is answered. Press Do it or Don't.",
            );
          }
          if (body.decision === "answer" && !body.answer?.trim()) {
            throw badRequest("Write an answer, or choose one.");
          }
          // A secret goes only to a tool whose card asks for one (#379).
          if (body.secret !== undefined && !tool.takesSecret) {
            throw badRequest("This change takes no password. Nothing was done.");
          }
          // A draft open in an editor, in another tab or by someone else, is theirs: the change
          // waits for Apply in an open editor, and is never saved under them (#276, decision
          // 0010, 3).
          if (body.decision === "do" && tool.effect === "draft" && workspace) {
            const open = draftOpenWords(ctx, workspace, action.diff);
            if (open) throw new HttpError(409, "draft_open", open);
          }
        }
        const turnId = await claim(ctx, member, params.id);
        // Moved once: a double press or a second tab finds it no longer pending.
        let moved: { id: string } | undefined;
        try {
          moved = await ctx.keepPreference((keep) =>
            keep
              .updateTable("assistant_action")
              .set({
                status: body.decision === "decline" ? "declined" : "running",
                ...(body.decision === "decline" ? { decided_at: new Date() } : {}),
              })
              .where("id", "=", action.id)
              .where("status", "=", "pending")
              .returning("id")
              .executeTakeFirst(),
          );
        } catch (error) {
          await release(ctx, params.id);
          throw error;
        }
        if (!moved) {
          await release(ctx, params.id);
          const now = await db
            .selectFrom("assistant_action")
            .select("status")
            .where("id", "=", action.id)
            .executeTakeFirstOrThrow();
          throw closed(now.status === "pending" ? "running" : now.status);
        }

        await stream(
          request,
          reply,
          params.t,
          params.id,
          turnId,
          async ({ emit, signal, ended, startClock }) => {
            const keep = <T>(change: (one: Db) => Promise<T>) => ctx.keepPreference(change);
            if (body.decision === "decline") {
              await keep((one) =>
                answerCall(
                  one,
                  params.id,
                  action,
                  action.tool === ASK_PERSON ? SKIPPED_RESULT : DECLINED_RESULT,
                  true,
                  null,
                ),
              );
            } else if (body.decision === "answer") {
              await settleAnswer(action, (body.answer ?? "").trim(), emit, keep);
            } else if (body.decision === "applied") {
              await settleApplied(action, tool as AssistantTool, emit, keep);
            } else {
              const masking = maskingFor(
                kernel,
                db,
                params.t,
                workspace ? { id: workspace.id, slug: workspace.slug } : undefined,
              );
              await doAction(masking, action, tool as AssistantTool, emit, keep, body.secret);
            }
            const waiting = await db
              .selectFrom("assistant_action")
              .select(["id"])
              .where("message_id", "=", action.message_id)
              .where("status", "=", "pending")
              .execute();
            if (waiting.length > 0) {
              emit({
                type: "stop",
                reason: "waiting",
                message:
                  waiting.length > 1
                    ? `${waiting.length} more changes wait for you. Press Do it on each to make it, in order, or Don't.`
                    : "One more change waits for you. Press Do it to make it, or Don't.",
              });
              return;
            }
            // The reply's clock starts after the confirmed change's own wait.
            startClock();
            // The reply goes on with the same instructions as the steps before it, which a
            // provider's reasoning is bound to (Anthropic refuses it otherwise): they never
            // change within a conversation (#369).
            const setup = await replySetup(ctx, params.t, member, params.id, settings, workspace);
            await runReply({
              db,
              keep,
              tenantId: params.t,
              conversationId: params.id,
              workspaceId: workspace?.id ?? null,
              masking: setup.masking,
              provider: settings.provider,
              adapter: assistantAdapter(kernel, settings.provider, signal, {
                tenantId: params.t,
                conversationId: params.id,
              }),
              key: setup.key,
              model: settings.model,
              thinking: settings.thinking,
              system: setup.system,
              tools: setup.tools,
              maxSteps: kernel.config.limits.assistantMaxSteps,
              trimAt: kernel.config.limits.assistantTrimAt,
              mode: setup.mode,
              listed: setup.listed,
              autoSteps: setup.autoSteps,
              chat: setup.chat,
              draftOpen: setup.draftOpen,
              signal,
              ended,
              capReached: () => capReached(params.t, settings.cap),
              emit,
            });
          },
        );
      },
    );

    app.post(
      `${base}/actions/:actionId/undo`,
      {
        config: { access: access.tenant(WRITE), preference: true, rateLimit: REPLY_LIMIT },
        schema: {
          summary: "Undo a draft the assistant saved by itself in Auto",
          description:
            "Puts the draft back as it was before the assistant saved it: the draft it had, or none, when there was none, so what is deployed shows again. A dashboard of the person's own it saved gets back what it had, and one it made is deleted, while nobody saved it since. Only for a draft Auto saved by itself (`auto`), once, and only while nobody saved the draft since: someone's later work is never lost (`draft_changed`). A draft open in an editor is undone there, with the editor's own Undo (`draft_open`). Made as the caller, with the editor's checks, and audited as theirs with `via: \"assistant\"`. The assistant is told, so it does not count on the draft. Needs `assistant:write`.",
          tags: ["assistant"],
          params: Type.Object({ t: Id, id: Id, actionId: Id }),
          response: { 200: Type.Object({ undone: Type.Literal(true), link: Type.String() }) },
        },
      },
      async ({ ctx, params }) => {
        const member = personOf(ctx);
        await conversationOf(params.t, member, params.id);
        const action = await db
          .selectFrom("assistant_action")
          .selectAll()
          .where("id", "=", params.actionId)
          .where("conversation_id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!action) throw notFound("The change");
        // A dashboard of the person's own Auto made or changed (#380): put back as it was.
        const dashboard = action.diff as DashboardProposal | null;
        const made = (action.result as { dashboard?: { id?: unknown; revision?: unknown } } | null)
          ?.dashboard;
        if (dashboard?.kind === "dashboard") {
          if (
            !action.auto ||
            action.status !== "done" ||
            action.tool !== "save_my_dashboard" ||
            typeof made?.id !== "string" ||
            typeof made.revision !== "number"
          ) {
            throw conflict(
              "Only a dashboard the assistant saved by itself, in Auto, is undone here.",
            );
          }
          if (action.undone_at) {
            throw new HttpError(409, "action_closed", "This was already undone.");
          }
          const workspace = await workspaceOf(params.t, action.workspace_id);
          if (!workspace) throw notFound("The workspace");
          const caller = assistantCaller(ctx, { conversationId: params.id, actionId: action.id });
          const link = await undoDashboardSave(kernel, caller, workspace, dashboard, {
            id: made.id,
            revision: made.revision,
          });
          await ctx.keepPreference(async (keep) => {
            await keep
              .updateTable("assistant_action")
              .set({ undone_at: new Date() })
              .where("id", "=", action.id)
              .execute();
            await markUndone(keep, params.id, action);
          });
          return { undone: true as const, link };
        }
        const proposal = action.diff as DraftProposal | null;
        const saved = (action.result as { saved?: { revision?: unknown; path?: unknown } } | null)
          ?.saved;
        if (
          !action.auto ||
          action.status !== "done" ||
          !proposal ||
          !(DRAFT_KINDS as readonly string[]).includes(proposal.kind) ||
          typeof saved?.revision !== "number"
        ) {
          throw conflict("Only a draft the assistant saved by itself, in Auto, is undone here.");
        }
        if (action.undone_at) throw new HttpError(409, "action_closed", "This was already undone.");
        const workspace = await workspaceOf(params.t, action.workspace_id);
        if (!workspace) throw notFound("The workspace");
        const noun = proposal.kind;
        // An open editor is the person's: it is undone there, never saved behind it (#276).
        if (draftOpenWords(ctx, workspace, proposal)) {
          throw new HttpError(
            409,
            "draft_open",
            `This ${noun} is open in an editor, so Undo here would save behind it. Open it and use the editor's Undo, or close it there and press Undo again.`,
          );
        }
        const path = typeof saved.path === "string" ? saved.path : proposal.path;
        const savedSince = () =>
          new HttpError(
            409,
            "draft_changed",
            `Someone saved this ${noun} after the assistant did, and Undo would lose that work. Open the ${noun} to change it.`,
          );
        const now = await db
          .selectFrom("resource_draft")
          .select(["revision"])
          .where("workspace_id", "=", workspace.id)
          .where("path", "=", path)
          .executeTakeFirst();
        if (!now || now.revision !== saved.revision) throw savedSince();
        const caller = assistantCaller(ctx, { conversationId: params.id, actionId: action.id });
        if (proposal.base.revision === null) {
          // There was no draft: setting this one aside leaves what is deployed, or nothing.
          await ctx.authorize("resource:write", {
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
          });
          // Only the draft the assistant saved: one saved since, even a moment ago, is left alone.
          await caller.mutate((trx, audit) =>
            discardDraft(trx, audit, workspace, path, {
              revision: saved.revision as number,
              changed: savedSince,
            }),
          );
        } else if (proposal.body.before && savesCode(proposal.kind, proposal.body.before)) {
          // Code is never put back unasked: a worker runs it once it is saved. Auto never makes
          // such a change by itself (`code` asks); this holds for one kept from before.
          throw conflict(
            `Undo does not restore code here, because a worker runs code as soon as it is saved. Open the ${noun} and use History to restore the earlier version.`,
          );
        } else if (proposal.body.before) {
          await saveDraftAs(kernel, caller, workspace, {
            kind: proposal.kind,
            schemaVersion: schemaVersionOf(proposal.kind),
            path,
            body: proposal.body.before,
            revision: saved.revision,
            // What was there before is put back as it was, with what was read of it then.
            readCode: false,
          });
        } else {
          throw conflict(
            `The draft before this one removed the ${noun}, which is not put back here. Open the ${noun} to change it there.`,
          );
        }
        await ctx.keepPreference(async (keep) => {
          await keep
            .updateTable("assistant_action")
            .set({ undone_at: new Date() })
            .where("id", "=", action.id)
            .execute();
          await markUndone(keep, params.id, action);
        });
        return { undone: true as const, link: proposal.link };
      },
    );

    /** Tells the model, in the kept result of the call, that the person undid what it saved. */
    async function markUndone(
      keep: Db,
      conversationId: string,
      action: { message_id: string; call_id: string },
    ) {
      const messageId = await resultMessageOf(keep, conversationId, action.message_id);
      if (!messageId) return;
      const row = await keep
        .selectFrom("assistant_message")
        .select("parts")
        .where("id", "=", messageId)
        .executeTakeFirst();
      if (!row) return;
      const parts = (row.parts as Record<string, unknown>[]).map((part) =>
        part.type === "tool_result" && part.callId === action.call_id
          ? {
              ...part,
              content: {
                result: part.content as JSONValue,
                undone: UNDONE_RESULT,
              },
            }
          : part,
      );
      await keep
        .updateTable("assistant_message")
        .set({ parts: JSON.stringify(parts) })
        .where("id", "=", messageId)
        .execute();
    }

    /**
     * Why a draft's change must wait for Apply, when its draft is open in an editor that may
     * change it: someone else's, or the person's own in another tab. Nothing when it is open
     * nowhere. The tab that asks has no editor of it open, or its card would offer Apply.
     */
    function draftOpenWords(
      ctx: RequestContext,
      workspace: WorkspaceRef,
      diff: unknown,
    ): string | undefined {
      const proposal = diff as { kind?: unknown; path?: unknown } | null;
      if (typeof proposal?.path !== "string") return undefined;
      // Every editor of a draft that takes a proposal by Apply (#376), open, makes the change
      // wait, never saved behind it. Other diffs are no draft's, or have no such editor.
      if (!APPLIED_IN_EDITOR.includes(proposal.kind as DraftKind)) return undefined;
      const editors = kernel.stream.presence.editors({
        tenantId: workspace.tenantId,
        workspaceId: workspace.id,
        path: proposal.path,
      });
      if (editors.length === 0) return undefined;
      const noun = proposal.kind;
      const me = `${ctx.principal.type}:${ctx.principal.id}`;
      const others = [...new Set(editors.filter((one) => one.who !== me).map((one) => one.name))];
      if (others.length === 0) {
        return `You have this ${noun} open in another tab, so the change is not saved behind it. Press Apply with the ${noun} open, there or here: it lands in the editor as one step to undo.`;
      }
      const names =
        others.length === 1
          ? `${others[0]} has`
          : others.length === 2
            ? `${others[0]} and ${others[1]} have`
            : `${others[0]} and ${others.length - 1} others have`;
      const where = editors.some((one) => one.who === me)
        ? `Press Apply with the ${noun} open, in your other tab or here`
        : `Open the ${noun} here and press Apply`;
      return `${names} this ${noun} open, so the change is not saved behind them. ${where}: it lands in your editor as one step to undo, and they see it when they next save.`;
    }

    /** The person's answer to a question the assistant asked: the call's result (#288). */
    async function settleAnswer(
      action: {
        id: string;
        message_id: string;
        call_id: string;
        tool: string;
        conversation_id: string;
      },
      answer: string,
      emit: (event: ReplyEvent) => void,
      keep: <T>(change: (one: Db) => Promise<T>) => Promise<T>,
    ) {
      const content = answerResult(answer);
      await keep((one) =>
        one
          .updateTable("assistant_action")
          .set({ status: "done", result: JSON.stringify(content), decided_at: new Date() })
          .where("id", "=", action.id)
          .execute(),
      );
      await keep((one) => answerCall(one, action.conversation_id, action, content, false, null));
      emit({
        type: "tool",
        id: action.call_id,
        name: action.tool,
        phase: "done",
        summary: "You answered.",
      });
    }

    /**
     * A draft's change the person applied in its open editor: the editor checked it against what
     * they changed since, made it one step to undo, and saves it with its own autosave, as any
     * change of theirs. The action is done, and the model is told so.
     */
    async function settleApplied(
      action: {
        id: string;
        message_id: string;
        call_id: string;
        tool: string;
        diff: unknown;
        conversation_id: string;
      },
      tool: AssistantTool,
      emit: (event: ReplyEvent) => void,
      keep: <T>(change: (one: Db) => Promise<T>) => Promise<T>,
    ) {
      const link = (action.diff as { link?: unknown } | null)?.link;
      const content: JSONValue = {
        applied: "in the editor",
        deployed: false,
        said: "The person applied the change in the open editor, as one step to undo. The editor saves it as a draft; nothing is deployed.",
        ...(typeof link === "string" ? { link } : {}),
      };
      await keep((one) =>
        one
          .updateTable("assistant_action")
          .set({ status: "done", result: JSON.stringify(content), decided_at: new Date() })
          .where("id", "=", action.id)
          .execute(),
      );
      await keep((one) => answerCall(one, action.conversation_id, action, content, false, null));
      emit({
        type: "tool",
        id: action.call_id,
        name: tool.name,
        phase: "done",
        summary: `Applied in the editor: ${tool.name}.`,
      });
    }

    /**
     * Makes a confirmed change: the tool's own call, as the person, with the action's id as its
     * idempotency key. Its result is kept, and sent back to the model.
     */
    async function doAction(
      masking: Masking,
      action: {
        id: string;
        message_id: string;
        call_id: string;
        tool: string;
        input: unknown;
        diff: unknown;
        conversation_id: string;
        masked: boolean;
      },
      tool: AssistantTool,
      emit: (event: ReplyEvent) => void,
      keep: <T>(change: (one: Db) => Promise<T>) => Promise<T>,
      /** What the person typed in the card's secure field (#379): passed to the call, never kept. */
      secret?: string,
    ) {
      const settle = async (
        status: "done" | "failed",
        content: JSONValue,
        isError: boolean,
        workspaceId: string | null = null,
      ) => {
        await keep((one) =>
          one
            .updateTable("assistant_action")
            .set({ status, result: JSON.stringify(content), decided_at: new Date() })
            .where("id", "=", action.id)
            .execute(),
        );
        await keep((one) =>
          answerCall(one, action.conversation_id, action, content, isError, workspaceId),
        );
      };
      // A schema that changed since the change was proposed is the tool's refusal, in words.
      // `run` and `start` are resolved again, by path, to the tool they run now (#371).
      const resolved = await resolveCall(tool, action.input as JSONValue);
      if ("problem" in resolved) {
        emit({
          type: "tool",
          id: action.call_id,
          name: tool.name,
          phase: "failed",
          summary: resolved.problem,
        });
        return settle("failed", resolved.problem, true);
      }
      const input = resolved.input;
      // What is kept of a call is masked: where a value of the call was kept as `[redacted]`, the
      // real value is not kept, and nothing is done with the mask in its place. `[redacted]` the
      // call itself held is done as it is.
      if (action.masked) {
        const words = `This was not done. It holds a value that the assistant saw masked as ${REDACTED}, and the real value is not kept. Do it in the console with the real value, or have the script read the secret by its name.`;
        emit({
          type: "tool",
          id: action.call_id,
          name: tool.name,
          phase: "failed",
          summary: words,
        });
        return settle("failed", words, true);
      }
      emit({
        type: "tool",
        id: action.call_id,
        name: tool.name,
        phase: "running",
        summary: `Doing it: ${tool.name}…`,
      });
      /** The tool ran: what fails after it is its answer being masked, not the change. */
      let ran: { isError: boolean } | undefined;
      try {
        // A draft is saved over what was read when it was proposed: the change the person saw.
        const called = await callTool(resolved.tool, input, {
          idempotencyKey: action.id,
          ...(action.diff !== null && action.diff !== undefined ? { proposal: action.diff } : {}),
          ...(secret !== undefined ? { secret } : {}),
        });
        ran = called;
        // Masked as every tool's answer is, by the workspace the call names, before it is kept or
        // sent to the provider. A refusal read nothing: its result says no workspace, and it is
        // masked by the workspaces a tool read before in the conversation, never by the one named.
        const named = workspaceOfCall(action.input as JSONValue);
        const refused = isRefusal(called);
        const workspaceId = refused ? null : ((await masking.idOf(named)) ?? null);
        const known = refused
          ? await masking.ofConversation(action.conversation_id)
          : await masking.of(named);
        const answer = {
          ...called,
          content: redactKnown(called.content, known),
          ...(called.words !== undefined ? { words: redactText(called.words, known) } : {}),
        };
        emit({
          type: "tool",
          id: action.call_id,
          name: tool.name,
          phase: answer.isError ? "failed" : "done",
          summary: answer.isError
            ? `${tool.name} did not work${answer.words ? `: ${answer.words}` : "."}`
            : `Done: ${tool.name}.`,
        });
        await settle(
          answer.isError ? "failed" : "done",
          answer.content,
          answer.isError,
          workspaceId,
        );
      } catch (error) {
        if (ran) {
          await settle(
            ran.isError ? "failed" : "done",
            "It was done, but its answer is not shown, because Volvel could not read the secret values to hide in it. See what it did in the console.",
            ran.isError,
          );
        } else {
          await settle(
            "failed",
            "It failed on the instance and was not done. An operator can see why in the instance's logs.",
            true,
          );
        }
        throw error;
      }
    }
  };
}
