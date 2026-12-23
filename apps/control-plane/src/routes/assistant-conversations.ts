import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { Part } from "@volvel/assistant";
import { type AssistantThinking, newId } from "@volvel/db";
import { Type } from "typebox";
import { actionAnswers, answerKey } from "../kernel/assistant/action-answers.js";
import { ACTION_TTL_MS } from "../kernel/assistant/loop.js";
import { keptBefore, maskedBefore, maskingFor, workspacesIn } from "../kernel/assistant/masking.js";
import { assistantCaller } from "../kernel/assistant/tools.js";
import { WROTE_AGAIN } from "../kernel/assistant/words.js";
import { readableParts, TITLE_MAX, thisMonth } from "../kernel/conversations.js";
import { badRequest, forbidden, forbiddenBecause, HttpError, notFound } from "../kernel/errors.js";
import { joinKnown, redactKnown, redactText } from "../kernel/execution/redact.js";
import { access, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { effectivePolicy } from "../kernel/retention.js";
import { rowsInWords } from "../kernel/tools/row-words.js";
import { inSentenceOrder, valueWords } from "../kernel/tools/words.js";
import { workspaceTools } from "../kernel/tools/workspace-tools.js";
import { listOf, PageQuery, pageOf } from "../pagination.js";
import {
  AnyObject,
  Id,
  iso,
  NoContent,
  NullableString,
  pageArgs,
  TenantParams,
  Time,
  toPage,
} from "./shared.js";

/**
 * What an action's card lists as its inputs: what the tool was given, or, for `run` and `start`,
 * what the script or flow at the path is given (#371).
 */
function givenOf(action: { tool: string; input: unknown }): Record<string, unknown> | undefined {
  const record = (value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const input = record(action.input);
  if (input && (action.tool === "run" || action.tool === "start")) return record(input.input) ?? {};
  return input;
}

const READ = "assistant:read";
const WRITE = "assistant:write";

const Params = Type.Object({ t: Id, id: Id });

const Title = Type.String({
  minLength: 1,
  maxLength: TITLE_MAX,
  description: `From 1 to ${TITLE_MAX} characters.`,
});

const Tokens = Type.Object({
  input: Type.Integer({ description: "Tokens sent to the provider." }),
  output: Type.Integer({ description: "Tokens the provider wrote." }),
});

/** Tokens with the part of those sent that the provider read from its cache (#463). */
const Used = Type.Object({
  ...Tokens.properties,
  cached: Type.Union([Type.Integer(), Type.Null()], {
    description:
      "Of the tokens sent, those the provider read from its prompt cache: part of `input`, not added to it. Null when the provider reported no cached figure, which is not the same as 0.",
  }),
});

/** A cached figure as kept: a bigint read as a string, or null for none reported. */
const cachedOf = (value: string | number | null) => (value === null ? null : Number(value));

/** The tokens of each thinking setting, summed over people. */
function byThinking(rows: Partial<Record<AssistantThinking, { input: number; output: number }>>[]) {
  const out: Partial<Record<AssistantThinking, { input: number; output: number }>> = {};
  for (const row of rows) {
    for (const level of ["light", "standard", "thorough"] as const) {
      const used = row[level];
      if (!used) continue;
      const had = out[level] ?? { input: 0, output: 0 };
      out[level] = {
        input: had.input + Number(used.input),
        output: had.output + Number(used.output),
      };
    }
  }
  return out;
}

const Mode = Type.Union([Type.Literal("ask_first"), Type.Literal("auto")], {
  description:
    "`ask_first`: every change waits on a card for the person, the mode of every new chat. `auto`: the assistant works through the task by itself, running what can be undone (reads and drafts, and the runs a tenant admin listed), and every other change still waits on a card (#288).",
});

const Conversation = Type.Object({
  id: Id,
  title: Type.Union([Type.String(), Type.Null()], {
    description: "Null until it is named, or until its first message names it.",
  }),
  workspace: Type.Union(
    [Type.Object({ id: Id, slug: Type.String(), name: Type.String() }), Type.Null()],
    {
      description:
        "The workspace it was started in. Null for none, or once that workspace is deleted.",
    },
  ),
  createdAt: Time,
  lastMessageAt: Time,
  tokens: Used,
  mode: Mode,
  replying: Type.Boolean({
    description:
      "A reply is being written in it now, on the instance, whether or not a page reads it (#725). `GET …/reply` reads it.",
  }),
  waiting: Type.Boolean({
    description: "A change the assistant proposed, or a question it asked, waits on the person.",
  }),
  unseen: Type.Union([Type.Literal("ready"), Type.Literal("waiting"), Type.Null()], {
    description:
      "A reply that ended and that the person has not seen yet: `ready`, or `waiting` on them. Null once they have (`POST …/seen`) (#725).",
  }),
});

const ReadablePart = Type.Union([
  Type.Object({ type: Type.Literal("text"), text: Type.String() }),
  Type.Object({
    type: Type.Literal("tool_call"),
    id: Type.String(),
    name: Type.String(),
    input: Type.Unknown(),
  }),
  Type.Object({
    type: Type.Literal("tool_result"),
    callId: Type.String(),
    name: Type.String(),
    content: Type.Unknown(),
    isError: Type.Boolean(),
  }),
]);

const Message = Type.Object({
  id: Id,
  seq: Type.Integer(),
  role: Type.Union([Type.Literal("user"), Type.Literal("assistant"), Type.Literal("tool")], {
    description: "`user` is the person; `assistant` its replies; `tool` what its tools found.",
  }),
  parts: Type.Array(ReadablePart, {
    description:
      "Text, the tools it called and what they answered. What a provider keeps for itself, such as its reasoning, is never sent.",
  }),
  context: Type.Union([AnyObject, Type.Null()], {
    description: "Where the person was when they sent it.",
  }),
  provider: NullableString,
  model: NullableString,
  tokens: Type.Union([Used, Type.Null()], {
    description: "What the provider reported this reply used. Null for the person's messages.",
  }),
  stop: Type.Union(
    [
      Type.Literal("end"),
      Type.Literal("tool"),
      Type.Literal("length"),
      Type.Literal("refusal"),
      Type.Literal("error"),
      Type.Literal("waiting"),
      Type.Literal("rate_limited"),
      Type.Literal("cap_reached"),
      Type.Literal("limit"),
      Type.Literal("stopped"),
      Type.Literal("cut_off"),
      Type.Null(),
    ],
    {
      description:
        "Why the reply ended: `end` it finished, `tool` it asked for a tool, `length` it ran out of room, `refusal` the provider declined, `error` it failed, `waiting` it waits for the person to confirm a change, `rate_limited` the provider was busy, `cap_reached` the tenant used its monthly allowance, `limit` it reached the most steps or time one reply may take, `stopped` the person stopped it, `cut_off` the instance stopped while it wrote the reply.",
    },
  ),
  stopMessage: Type.Union([Type.String(), Type.Null()], {
    description: "What the person was told when the reply ended. Null when nothing needed saying.",
  }),
  createdAt: Time,
});

const Action = Type.Object({
  id: Id,
  messageId: Type.String({ description: "The assistant's message that proposed it." }),
  tool: Type.String(),
  summary: Type.String({ description: "What it will do, or did, in plain words." }),
  diff: Type.Unknown({ description: "What it changes, when the tool says. Null otherwise." }),
  status: Type.Union(
    [
      Type.Literal("pending"),
      Type.Literal("running"),
      Type.Literal("done"),
      Type.Literal("declined"),
      Type.Literal("failed"),
      Type.Literal("expired"),
    ],
    {
      description:
        "`pending` waits for the person's Do it; `running`, `done` and `failed` once pressed; `declined` they said no, or sent a new message while it waited (`wroteAgain`); `expired` it waited 30 minutes.",
    },
  ),
  callId: Type.String({
    description:
      "The tool call it stands for: its result is the `tool_result` part with this `callId`.",
  }),
  inputs: Type.Array(Type.Object({ name: Type.String(), value: Type.String() }), {
    description:
      "What it is given, each value in words, cut to 80 characters; a value under a secret-named key shows as `[redacted]`.",
  }),
  workspace: Type.Union(
    [
      Type.Object({
        id: Id,
        slug: Type.String(),
        name: Type.String(),
        type: Type.Union([Type.Literal("dev"), Type.Literal("production")]),
      }),
      Type.Null(),
    ],
    { description: "Where it acts. Null for none, or once that workspace is deleted." },
  ),
  wroteAgain: Type.Boolean({
    description: "Declined because the person sent a new message while it waited.",
  }),
  createdAt: Time,
  expiresAt: Time,
  decidedAt: Type.Union([Time, Type.Null()]),
  auto: Type.Boolean({
    description:
      "Auto did it by itself, with no card (#288). It is listed in the chat with its result.",
  }),
  undoneAt: Type.Union([Time, Type.Null()], {
    description: "When the person undid a draft Auto saved. Null while it stands.",
  }),
  result: Type.Optional(
    Type.Object(
      { content: Type.Unknown(), isError: Type.Boolean() },
      {
        description:
          "What came of the change, only when no message of the conversation holds its result: a later step of the reply broke, or the instance stopped. `content.unknown` is true when it is not known whether it was done.",
      },
    ),
  ),
});

const Month = Type.String({
  pattern: "^[0-9]{4}-(0[1-9]|1[0-2])$",
  description: "A month, `YYYY-MM`, in UTC. This month when absent.",
});

/** The words for a conversation that is not the caller's, or no longer there. */
const gone = () =>
  new HttpError(404, "not_found", "This conversation was deleted or is not yours.");

/**
 * A person's conversations with the assistant (#261, decision 0010). Each exists only for the
 * person who had it: another person's answers 404, tenant admins included. Keeping, renaming and
 * deleting them is the person's own data, as a saved view is, and is not audited; what the
 * assistant does is, as the person.
 */
export function assistantConversationRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/assistant/conversations";

    /** The person calling. Only a member signed in to the console has conversations. */
    const personOf = (ctx: RequestContext, permission: string): string => {
      const principal = ctx.principal;
      if (principal.type !== "member" || principal.appTenantId !== undefined || !principal.id) {
        throw forbidden(permission);
      }
      return principal.id;
    };

    const select = () =>
      db
        .selectFrom("assistant_conversation as c")
        .leftJoin("workspace as w", "w.id", "c.workspace_id")
        .select([
          "c.id",
          "c.title",
          "c.created_at",
          "c.last_message_at",
          "c.input_tokens",
          "c.output_tokens",
          "c.cached_tokens",
          "c.mode",
          "c.replying_since",
          "c.unseen",
          "c.turn_from_seq",
          (eb) =>
            eb
              .exists(
                eb
                  .selectFrom("assistant_action as a")
                  .select("a.id")
                  .whereRef("a.conversation_id", "=", "c.id")
                  .where("a.status", "=", "pending")
                  .where("a.created_at", ">", new Date(Date.now() - ACTION_TTL_MS)),
              )
              .as("waiting"),
          "w.id as workspace_id",
          "w.slug as workspace_slug",
          "w.name as workspace_name",
        ]);
    type Row = Awaited<ReturnType<ReturnType<typeof select>["executeTakeFirstOrThrow"]>>;
    const conversationOf = (row: Row) => ({
      id: row.id,
      title: row.title,
      workspace:
        row.workspace_id && row.workspace_slug && row.workspace_name
          ? { id: row.workspace_id, slug: row.workspace_slug, name: row.workspace_name }
          : null,
      createdAt: iso(row.created_at),
      lastMessageAt: iso(row.last_message_at),
      tokens: {
        input: Number(row.input_tokens),
        output: Number(row.output_tokens),
        cached: cachedOf(row.cached_tokens),
      },
      mode: row.mode,
      replying: row.replying_since !== null,
      waiting: Boolean(row.waiting),
      // A change that no longer waits (decided, or expired) is a reply to read, not a wait.
      unseen: row.unseen === "waiting" && !row.waiting ? ("ready" as const) : row.unseen,
    });
    /** Refuses Auto when a tenant admin turned it off (#288). */
    const mayAuto = async (tenantId: string) => {
      const row = await db
        .selectFrom("tenant_assistant")
        .select("auto_allowed")
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst();
      if (row && !row.auto_allowed) {
        throw new HttpError(
          409,
          "auto_off",
          "A tenant admin turned Auto off for this tenant, so every change waits on a card for you.",
        );
      }
    };

    const own = (tenantId: string, member: string, id: string) =>
      select()
        .where("c.id", "=", id)
        .where("c.tenant_id", "=", tenantId)
        .where("c.member_id", "=", member)
        .executeTakeFirst();

    app.get(
      base,
      {
        config: { access: access.tenant(READ) },
        schema: {
          summary: "The caller's conversations with the assistant",
          description:
            "Only the caller's own in this tenant, the one with the latest message first. Nobody else's, tenant admins' included. A member signed in to the console only.",
          tags: ["assistant"],
          params: TenantParams,
          querystring: PageQuery,
          response: {
            200: Type.Object({
              ...pageOf(Conversation).properties,
              keptDays: Type.Integer({
                description:
                  "How many days a chat is kept after its last message, under the tenant's retention.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        const member = personOf(ctx, READ);
        // A reply lost with its replica is not listed as being written (#725).
        await kernel.assistantTurns.closeLost({ memberId: member });
        const args = pageArgs(query);
        let after: { at: Date; id: string } | undefined;
        if (args.after !== undefined) {
          const [at, id] = args.after.split("|");
          const when = new Date(String(at));
          if (!id || Number.isNaN(when.getTime())) throw badRequest("The cursor is not valid.");
          after = { at: when, id };
        }
        const rows = await select()
          .where("c.tenant_id", "=", params.t)
          .where("c.member_id", "=", member)
          .$if(after !== undefined, (q) =>
            q.where((eb) =>
              eb.or([
                eb("c.last_message_at", "<", after?.at as Date),
                eb.and([
                  eb("c.last_message_at", "=", after?.at as Date),
                  eb("c.id", "<", after?.id as string),
                ]),
              ]),
            ),
          )
          .orderBy("c.last_message_at", "desc")
          .orderBy("c.id", "desc")
          .limit(args.limit + 1)
          .execute();
        const policy = await effectivePolicy(kernel, params.t);
        return {
          ...toPage(
            rows,
            args,
            (row) => `${row.last_message_at.toISOString()}|${row.id}`,
            conversationOf,
          ),
          keptDays: policy.assistantDays,
        };
      },
    );

    app.post(
      base,
      {
        config: { access: access.tenant(WRITE), preference: true },
        schema: {
          summary: "Start a conversation with the assistant",
          description:
            "An empty conversation of the caller's own. With no title, the first line of the caller's first message becomes its title, cut to 80 characters; titling never asks the provider. Not audited: it is the caller's own, as a saved view is.",
          tags: ["assistant"],
          params: TenantParams,
          body: Type.Object({
            title: Type.Optional(Title),
            workspaceId: Type.Optional(
              Type.Union([Id, Type.Null()], { description: "The workspace it is started in." }),
            ),
            mode: Type.Optional(Mode),
          }),
          response: { 201: Conversation },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const member = personOf(ctx, WRITE);
        const title = body.title?.trim();
        if (body.title !== undefined && !title) throw badRequest("A title needs a word in it.");
        const workspaceId = body.workspaceId ?? null;
        const [membership, workspace] = await Promise.all([
          db
            .selectFrom("tenant_member")
            .select("member_id")
            .where("tenant_id", "=", params.t)
            .where("member_id", "=", member)
            .executeTakeFirst(),
          workspaceId
            ? db
                .selectFrom("workspace")
                .select("id")
                .where("id", "=", workspaceId)
                .where("tenant_id", "=", params.t)
                .executeTakeFirst()
            : undefined,
        ]);
        if (!membership) {
          throw forbiddenBecause(
            "The assistant keeps conversations only for members of the tenant.",
          );
        }
        if (workspaceId && !workspace) throw notFound("The workspace");
        if (body.mode === "auto") await mayAuto(params.t);
        const id = newId();
        await ctx.keepPreference((keep) =>
          keep
            .insertInto("assistant_conversation")
            .values({
              id,
              tenant_id: params.t,
              member_id: member,
              workspace_id: workspaceId,
              title: title || null,
              ...(body.mode ? { mode: body.mode } : {}),
            })
            .execute(),
        );
        const row = await own(params.t, member, id);
        return reply.code(201).send(conversationOf(row as Row));
      },
    );

    app.get(
      `${base}/:id`,
      {
        config: { access: access.tenant(READ) },
        schema: {
          summary: "One of the caller's conversations, with its messages",
          description:
            "Its messages in order, as a person reads them: text, the tools the assistant used and what they answered, and why each reply ended. What a provider keeps for itself, such as its reasoning and signatures, is never sent. Another person's conversation answers 404.",
          tags: ["assistant"],
          params: Params,
          response: {
            200: Type.Object({
              ...Conversation.properties,
              turnFromSeq: Type.Union([Type.Integer(), Type.Null()], {
                description:
                  "The last message kept before its latest reply began (#725): while `replying`, the messages up to it are drawn, then the reply from `GET …/reply`.",
              }),
              messages: Type.Array(Message),
              actions: Type.Array(Action, {
                description:
                  "The changes the assistant proposed in it, in the order they are decided. A pending one waits for the person.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const member = personOf(ctx, READ);
        await kernel.assistantTurns.closeLost({ conversationId: params.id });
        const row = await own(params.t, member, params.id);
        if (!row) throw gone();
        const messages = await db
          .selectFrom("assistant_message")
          .selectAll()
          .where("conversation_id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .orderBy("seq")
          .execute();
        const actions = await db
          .selectFrom("assistant_action as a")
          .innerJoin("assistant_message as m", "m.id", "a.message_id")
          .leftJoin("workspace as w", "w.id", "a.workspace_id")
          .select([
            "a.call_id",
            "m.seq as message_seq",
            "a.input",
            "a.result",
            "w.id as workspace_id",
            "w.slug as workspace_slug",
            "w.name as workspace_name",
            "w.type as workspace_type",
            "a.id",
            "a.message_id",
            "a.tool",
            "a.summary",
            "a.diff",
            "a.status",
            "a.created_at",
            "a.decided_at",
            "a.auto",
            "a.undone_at",
          ])
          .where("a.conversation_id", "=", params.id)
          .where("a.tenant_id", "=", params.t)
          .orderBy("m.seq")
          .orderBy("a.position")
          .execute();
        // Masked when read: by the values of every workspace a tool read in the conversation,
        // whatever the person may read now. What they typed is shown as they typed it.
        const masking = maskingFor(
          kernel,
          db,
          params.t,
          row.workspace_id && row.workspace_slug
            ? { id: row.workspace_id, slug: row.workspace_slug }
            : undefined,
        );
        // What came of a change whose answer no message holds, from its row.
        const answered = new Set(
          messages.flatMap((message) =>
            (message.parts as Part[]).flatMap((part) =>
              part.type === "tool_result" ? [part.callId] : [],
            ),
          ),
        );
        const unanswered = actions.filter(
          (one) => ["done", "failed"].includes(one.status) && !answered.has(one.call_id),
        );
        const answers =
          unanswered.length > 0 ? await actionAnswers(db, params.id, masking) : undefined;
        const results = new Map(
          unanswered.flatMap((one) => {
            const answer = answers?.get(answerKey(one.message_id, one.call_id));
            return answer ? [[one.id, answer] as const] : [];
          }),
        );
        const read = await masking.ofRead(
          workspacesIn([
            ...messages.flatMap((message) => message.parts as Part[]),
            ...results.values(),
          ]),
        );
        // The messages kept before results said which workspace they read, and their actions, by
        // every workspace of the tenant. What came after, by the workspaces results name.
        const before = keptBefore(messages as { parts: Part[] }[]);
        const lastBefore = before > 0 ? messages[before - 1]?.seq : undefined;
        const tenantKnown = before > 0 ? joinKnown(read, await masking.ofTenant()) : read;
        const knownAt = (seq: number) =>
          lastBefore !== undefined && seq <= lastBefore ? tenantKnown : read;
        // A row an input names by ID is shown by its display value, as this person may read it: the
        // tool's schema says which inputs name rows, so the tools of the action's workspace are read.
        const tools = new Map<string, Awaited<ReturnType<typeof workspaceTools>>>();
        const shown = new Map<string, Record<string, unknown>>();
        for (const action of actions) {
          const input = givenOf(action);
          if (!action.workspace_id || !action.workspace_slug) continue;
          if (input === undefined) continue;
          if (
            !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(
              JSON.stringify(input),
            )
          )
            continue;
          const workspace = {
            id: action.workspace_id,
            tenantId: params.t,
            slug: action.workspace_slug,
          };
          const caller = assistantCaller(ctx, { conversationId: params.id });
          let offered = tools.get(workspace.id);
          if (!offered) {
            offered = await workspaceTools(kernel, caller, workspace, {
              via: "assistant",
              mask: "always",
            });
            tools.set(workspace.id, offered);
          }
          const tool = offered.find((one) => one.name === action.tool);
          if (!tool) continue;
          // `run` and `start` take the path: its script's or flow's schema says what names a row.
          const schema = tool.resolve
            ? (await tool.resolve(action.input as Record<string, unknown>).catch(() => undefined))
                ?.tool.inputSchema
            : tool.inputSchema;
          if (!schema) continue;
          shown.set(action.id, await rowsInWords(kernel, caller, workspace, schema, input));
        }
        return {
          ...conversationOf(row),
          turnFromSeq: row.turn_from_seq,
          messages: messages.map((message) => ({
            id: message.id,
            seq: message.seq,
            role: message.role,
            // Masked when read too: a message kept before a value was masked, or was a secret.
            parts:
              message.role === "user"
                ? readableParts(message.parts)
                : lastBefore !== undefined && message.seq <= lastBefore
                  ? readableParts(maskedBefore(message.parts as Part[], tenantKnown, read))
                  : readableParts(message.parts, read),
            context: message.context,
            provider: message.provider,
            model: message.model,
            tokens:
              message.input_tokens === null && message.output_tokens === null
                ? null
                : {
                    input: message.input_tokens ?? 0,
                    output: message.output_tokens ?? 0,
                    cached: message.cached_tokens,
                  },
            stop: message.stop,
            stopMessage: message.stop_message,
            createdAt: iso(message.created_at),
          })),
          actions: actions.map((action) => {
            const known = knownAt(action.message_seq);
            const result = results.get(action.id);
            return {
              id: action.id,
              messageId: action.message_id,
              tool: action.tool,
              summary: redactText(action.summary, known),
              diff:
                action.diff === null || action.diff === undefined
                  ? null
                  : redactKnown(action.diff, known),
              status: action.status,
              callId: action.call_id,
              inputs: inSentenceOrder(
                Object.entries(shown.get(action.id) ?? givenOf(action) ?? {}),
                action.summary,
              ).map(([name, value]) => ({
                name,
                value: redactText(valueWords(name, value), known),
              })),
              workspace:
                action.workspace_id && action.workspace_slug && action.workspace_name
                  ? {
                      id: action.workspace_id,
                      slug: action.workspace_slug,
                      name: action.workspace_name,
                      type: (action.workspace_type === "production" ? "production" : "dev") as
                        | "production"
                        | "dev",
                    }
                  : null,
              wroteAgain:
                action.status === "declined" &&
                (action.result as { declined?: unknown } | null)?.declined === WROTE_AGAIN,
              createdAt: iso(action.created_at),
              expiresAt: iso(new Date(action.created_at.getTime() + ACTION_TTL_MS)),
              decidedAt: action.decided_at ? iso(action.decided_at) : null,
              auto: action.auto,
              undoneAt: action.undone_at ? iso(action.undone_at) : null,
              ...(result
                ? {
                    result: {
                      content: redactKnown(result.content, known),
                      isError: result.isError,
                    },
                  }
                : {}),
            };
          }),
        };
      },
    );

    app.patch(
      `${base}/:id`,
      {
        config: { access: access.tenant(READ), preference: true },
        schema: {
          summary: "Rename one of the caller's conversations, or turn Auto on or off in it",
          description:
            "`title` renames it. `mode` turns Auto on (`auto`) or off (`ask_first`) for this chat, which needs `assistant:write`, and is refused with `auto_off` when a tenant admin turned Auto off. Not audited: it is the caller's own, as a saved view is; what the assistant does in Auto is.",
          tags: ["assistant"],
          params: Params,
          body: Type.Object({ title: Type.Optional(Title), mode: Type.Optional(Mode) }),
          response: { 200: Conversation },
        },
      },
      async ({ ctx, params, body }) => {
        const member = personOf(ctx, READ);
        if (body.title === undefined && body.mode === undefined) {
          throw badRequest("Send a title or a mode.");
        }
        const title = body.title?.trim();
        if (body.title !== undefined && !title) throw badRequest("A title needs a word in it.");
        if (body.mode !== undefined) {
          await ctx.authorize(WRITE, { tenantId: params.t });
          if (body.mode === "auto") await mayAuto(params.t);
        }
        const changed = await ctx.keepPreference((keep) =>
          keep
            .updateTable("assistant_conversation")
            .set({
              ...(title !== undefined ? { title } : {}),
              ...(body.mode !== undefined ? { mode: body.mode } : {}),
            })
            .where("id", "=", params.id)
            .where("tenant_id", "=", params.t)
            .where("member_id", "=", member)
            .executeTakeFirst(),
        );
        if (Number(changed.numUpdatedRows) === 0) throw gone();
        return conversationOf((await own(params.t, member, params.id)) as Row);
      },
    );

    app.delete(
      `${base}/:id`,
      {
        config: { access: access.tenant(READ), preference: true },
        schema: {
          summary: "Delete one of the caller's conversations",
          description:
            "With all its messages, at once and for good. Not audited: it is the caller's own, as a saved view is.",
          tags: ["assistant"],
          params: Params,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const member = personOf(ctx, READ);
        const removed = await ctx.keepPreference((keep) =>
          keep
            .deleteFrom("assistant_conversation")
            .where("id", "=", params.id)
            .where("tenant_id", "=", params.t)
            .where("member_id", "=", member)
            .executeTakeFirst(),
        );
        if (Number(removed.numDeletedRows) === 0) throw gone();
        return reply.code(204).send(null);
      },
    );

    app.get(
      "/tenants/:t/assistant/replies",
      {
        config: { access: access.tenant(READ) },
        schema: {
          summary: "The caller's replies being written, or ended and not seen yet",
          description:
            "For the console's dot on the assistant's button (#725): the caller's own conversations in this tenant whose reply is being written (`writing`), or ended and not seen yet, `ready` to read or `waiting` on them (a change to confirm, or a question). Newest first, at most 20. A conversation that is seen leaves the list (`POST …/seen`).",
          tags: ["assistant"],
          params: TenantParams,
          response: {
            200: listOf(
              Type.Object({
                id: Id,
                title: Type.Union([Type.String(), Type.Null()]),
                state: Type.Union([
                  Type.Literal("writing"),
                  Type.Literal("ready"),
                  Type.Literal("waiting"),
                ]),
                turnFromSeq: Type.Union([Type.Integer(), Type.Null()], {
                  description: "The last message kept before its latest reply began.",
                }),
              }),
              20,
            ),
          },
        },
      },
      async ({ ctx, params }) => {
        const member = personOf(ctx, READ);
        await kernel.assistantTurns.closeLost({ memberId: member });
        const rows = await select()
          .where("c.tenant_id", "=", params.t)
          .where("c.member_id", "=", member)
          .where((eb) =>
            eb.or([eb("c.replying_since", "is not", null), eb("c.unseen", "is not", null)]),
          )
          .orderBy("c.last_message_at", "desc")
          .limit(20)
          .execute();
        return {
          items: rows.map((row) => {
            const one = conversationOf(row);
            return {
              id: one.id,
              title: one.title,
              state: one.replying ? ("writing" as const) : (one.unseen ?? "ready"),
              turnFromSeq: row.turn_from_seq,
            };
          }),
        };
      },
    );

    app.post(
      `${base}/:id/seen`,
      {
        config: { access: access.tenant(READ), preference: true },
        schema: {
          summary: "Say the caller has seen a conversation's latest reply",
          description:
            "The console says so when it shows the conversation (#725): its reply is no longer `unseen`, and the dot on the assistant's button goes. Not audited.",
          tags: ["assistant"],
          params: Params,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const member = personOf(ctx, READ);
        const seen = await ctx.keepPreference((keep) =>
          keep
            .updateTable("assistant_conversation")
            .set({ unseen: null })
            .where("id", "=", params.id)
            .where("tenant_id", "=", params.t)
            .where("member_id", "=", member)
            .executeTakeFirst(),
        );
        if (Number(seen.numUpdatedRows) === 0) throw gone();
        return reply.code(204).send(null);
      },
    );

    app.delete(
      base,
      {
        config: { access: access.tenant(READ), preference: true },
        schema: {
          summary: "Delete all of the caller's conversations in this tenant",
          description:
            "Every one of the caller's own in this tenant, with their messages, for good. Nobody else's, and none in another tenant. Not audited.",
          tags: ["assistant"],
          params: TenantParams,
          response: {
            200: Type.Object({
              deleted: Type.Integer({ description: "How many conversations were deleted." }),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const member = personOf(ctx, READ);
        const removed = await ctx.keepPreference((keep) =>
          keep
            .deleteFrom("assistant_conversation")
            .where("tenant_id", "=", params.t)
            .where("member_id", "=", member)
            .executeTakeFirst(),
        );
        return { deleted: Number(removed.numDeletedRows) };
      },
    );

    app.get(
      "/tenants/:t/assistant/usage",
      {
        config: { access: access.tenant("assistant_settings:read") },
        schema: {
          summary: "The tokens the assistant used in a month",
          description:
            "In total and per person, from what each provider reported, counted when each provider call ended. Never what anyone said. Deleting a conversation does not lower it, so the monthly cap cannot be dodged. Kept 13 months.",
          tags: ["assistant"],
          params: TenantParams,
          querystring: Type.Object({ month: Type.Optional(Month) }),
          response: {
            200: Type.Object({
              month: Type.String(),
              total: Used,
              thinking: Type.Object(
                {
                  light: Type.Optional(Tokens),
                  standard: Type.Optional(Tokens),
                  thorough: Type.Optional(Tokens),
                },
                {
                  description:
                    "The total by the thinking setting the tokens were used with (#375): only the settings used in the month. Tokens counted before the setting existed are in the total and under none of them.",
                },
              ),
              conversations: Type.Integer({
                description:
                  "Conversations started in the month that are still kept. One deleted, or past the tenant's retention, is not counted; its tokens still are.",
              }),
              people: Type.Array(
                Type.Object({
                  memberId: Id,
                  name: Type.Union([Type.String(), Type.Null()], {
                    description: "Null for someone no longer on the instance.",
                  }),
                  email: Type.Union([Type.String(), Type.Null()]),
                  ...Used.properties,
                }),
                { description: "Everyone who used any, the most first." },
              ),
            }),
          },
        },
      },
      async ({ params, query }) => {
        const month = query.month ?? thisMonth();
        // The counter, not the messages still kept: a deleted conversation still counts.
        const rows = await db
          .selectFrom("assistant_usage as u")
          .leftJoin("member", "member.id", "u.member_id")
          .select([
            "u.member_id",
            "member.name",
            "member.email",
            "u.input_tokens as input",
            "u.output_tokens as output",
            "u.cached_tokens as cached",
            "u.by_thinking",
          ])
          .where("u.tenant_id", "=", params.t)
          .where("u.month", "=", month)
          .execute();
        const [year, number] = month.split("-").map(Number) as [number, number];
        const started = await db
          .selectFrom("assistant_conversation")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("tenant_id", "=", params.t)
          .where("created_at", ">=", new Date(Date.UTC(year, number - 1, 1)))
          .where("created_at", "<", new Date(Date.UTC(year, number, 1)))
          .executeTakeFirst();
        const people = rows
          .map((row) => ({
            memberId: row.member_id,
            name: row.name,
            email: row.email,
            input: Number(row.input),
            output: Number(row.output),
            cached: cachedOf(row.cached),
          }))
          .filter((one) => one.input + one.output > 0)
          .sort(
            (a, b) =>
              b.input + b.output - (a.input + a.output) ||
              (a.email ?? "").localeCompare(b.email ?? ""),
          );
        return {
          month,
          total: {
            input: people.reduce((sum, one) => sum + one.input, 0),
            output: people.reduce((sum, one) => sum + one.output, 0),
            // None when nobody's steps reported a cached figure, not 0.
            cached: people.some((one) => one.cached !== null)
              ? people.reduce((sum, one) => sum + (one.cached ?? 0), 0)
              : null,
          },
          thinking: byThinking(rows.map((row) => row.by_thinking)),
          conversations: Number(started?.n ?? 0),
          people,
        };
      },
    );
  };
}
