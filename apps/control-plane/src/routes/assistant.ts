import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type AssistantProvider, sql } from "@volvel/db";
import { MODEL_KIND } from "@volvel/manifest";
import type { FastifyRequest } from "fastify";
import { Type } from "typebox";
import { capWords } from "../kernel/assistant/words.js";
import {
  assistantStateOf,
  checkAssistantKey,
  offeredProviders,
  openAssistantKey,
  PROVIDER_NAMES,
  requireOffered,
  sealAssistantKey,
} from "../kernel/assistant.js";
import { check } from "../kernel/authorize.js";
import { capReached } from "../kernel/conversations.js";
import { CredentialSet, credentialSetters } from "../kernel/credentials.js";
import {
  badRequest,
  forbiddenBecause,
  HttpError,
  notFound,
  unauthenticated,
} from "../kernel/errors.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { Id, TenantParams } from "./shared.js";

/** The most flows, scripts, models and pipelines a tenant admin may list as run without asking. */
const UNASKED_MAX = 200;

const Provider = Type.Union(
  [
    Type.Literal("anthropic"),
    Type.Literal("openai"),
    Type.Literal("gemini"),
    Type.Literal("scripted"),
  ],
  {
    description:
      "`anthropic`, `openai` or `gemini`. `scripted` plays scripts in place of a provider, and is offered only on an instance set up for tests (`ASSISTANT_SCRIPTS_DIR`).",
  },
);

const Model = Type.Object({
  id: Type.String(),
  name: Type.String(),
  suggested: Type.Boolean({ description: "The model a tenant admin is offered first." }),
});

const CheckResult = Type.Union([
  Type.Literal("ok"),
  Type.Literal("refused"),
  Type.Literal("unreachable"),
]);

const LastCheck = Type.Union(
  [
    Type.Object({
      result: CheckResult,
      at: Type.String({ format: "date-time" }),
      words: Type.String(),
    }),
    Type.Null(),
  ],
  { description: "The last check of the saved key. Null when it has not been checked." },
);

const UnaskedWorkspace = Type.Object({ id: Id, slug: Type.String(), name: Type.String() });

const UnaskedRun = Type.Union([
  Type.Object({
    resourceId: Id,
    kind: Type.Union([Type.Literal("flow"), Type.Literal("script"), Type.Literal("model")]),
    path: Type.String(),
    title: Type.Union([Type.String(), Type.Null()]),
    workspace: UnaskedWorkspace,
  }),
  Type.Object({
    kind: Type.Literal("model_folder"),
    path: Type.String({
      description: "The pipeline's path, its folder's, with no slash at either end.",
    }),
    models: Type.Integer({
      description:
        "The models deployed under it now, in it or a pipeline inside it. Each runs without asking.",
    }),
    workspace: UnaskedWorkspace,
  }),
]);

/** A pipeline in the list sent (`model_folder`): its workspace and its folder's path. */
const UnaskedFolder = Type.Object({
  workspaceId: Id,
  folder: Type.String({
    minLength: 1,
    maxLength: 300,
    pattern: "^[^/]+(/[^/]+)*$",
    description:
      "A pipeline, by its folder's path, such as `reports`: every model in it, and in the pipelines inside it, is listed.",
  }),
});

const Thinking = Type.Union(
  [Type.Literal("light"), Type.Literal("standard"), Type.Literal("thorough")],
  {
    description:
      "How hard the assistant thinks before it answers (#375), mapped to each provider's own setting: Anthropic's effort (low, medium, high), OpenAI's reasoning effort (low, medium, high) and Gemini's thinking level (low, medium, high; a budget of 1,024, 2,048 or 4,096 tokens on Gemini 2.5). Thinking is billed as output. A model that does not think is sent nothing. Standard unless changed.",
  },
);

const Settings = Type.Object({
  provider: Type.Union([Provider, Type.Null()], {
    description: "Null until a tenant admin chooses one.",
  }),
  model: Type.Union([Type.String(), Type.Null()]),
  enabled: Type.Boolean({ description: "Whether the tenant turned the assistant on." }),
  monthlyCapTokens: Type.Union([Type.Integer(), Type.Null()], {
    description:
      "Tokens a month, in and out together, past which the assistant stops. Null: no cap.",
  }),
  keySet: Type.Boolean({
    description: "Whether a key is saved. The key itself is never returned.",
  }),
  keySetAt: CredentialSet.credentialSetAt,
  keySetBy: CredentialSet.credentialSetBy,
  lastCheck: LastCheck,
  blockedByOperator: Type.Boolean({
    description:
      "An operator turned the assistant off for this tenant. Only an operator turns it on again.",
  }),
  offByInstance: Type.Boolean({
    description:
      "`ASSISTANT_OFF` is set where the instance runs: the assistant is off for every tenant.",
  }),
  providers: Type.Array(Provider, {
    description: "The providers this instance offers, in the order to show them.",
  }),
  members: Type.Integer({
    description:
      "Members of the tenant who may use the assistant: those given `assistant:write` at the tenant, themselves or through a group, and not suspended or disabled.",
  }),
  autoAllowed: Type.Boolean({
    description:
      "Whether people may turn on Auto in a chat, where the assistant works through a task by itself and still asks before what it can't undo (#288). Allowed unless turned off.",
  }),
  thinking: Thinking,
  runWithoutAsking: Type.Array(UnaskedRun, {
    description:
      "The flows, scripts, models and pipelines (`model_folder`) the assistant may run without asking, in Auto. Empty unless a tenant admin lists some: every other run waits for the person. A run of several models goes without asking only when each is listed, itself or by a pipeline it is in.",
  }),
});

const State = Type.Object({
  state: Type.Union(
    [
      Type.Literal("ready"),
      Type.Literal("off"),
      Type.Literal("not_set_up"),
      Type.Literal("no_permission"),
    ],
    {
      description:
        "`ready`: the caller may use the assistant now. `off`: it is set up and turned off, `offBy` says by whom. `not_set_up`: no provider, key or model is saved yet. `no_permission`: the caller does not hold `assistant:write` at the tenant.",
    },
  ),
  offBy: Type.Optional(
    Type.Union([Type.Literal("instance"), Type.Literal("operator"), Type.Literal("tenant")]),
  ),
  auto: Type.Optional(
    Type.Boolean({
      description:
        "With `ready`: whether the caller may turn on Auto in a chat. False when a tenant admin turned Auto off (#288).",
    }),
  ),
  capped: Type.Optional(
    Type.String({
      description:
        "With `ready`: the tenant used its monthly cap of tokens, in words for the person, with the day the assistant starts again. A message is refused with `cap_reached` until then. A change that waits can still be decided. Absent under the cap.",
    }),
  ),
  readChats: Type.Optional(
    Type.Literal(true, {
      description:
        "With `no_permission`: the caller still holds `assistant:read`, so they may read, rename and delete their own past chats, but not send (#269).",
    }),
  ),
});

/** Checks of a key a tenant may make in a minute, however many people make them. */
const CHECK_LIMIT = {
  max: 20,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) =>
    `assistant-check:${(request.params as { t?: string }).t ?? ""}`,
};

/** The assistant's settings, and whether the person calling may use it (#260, decision 0010). */
export function assistantRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/assistant";

    const settingsOf = async (tenantId: string) => {
      const [row, tenant, users, unasked] = await Promise.all([
        db
          .selectFrom("tenant_assistant")
          .selectAll()
          .where("tenant_id", "=", tenantId)
          .executeTakeFirst(),
        db
          .selectFrom("tenant")
          .select("assistant_blocked")
          .where("id", "=", tenantId)
          .executeTakeFirst(),
        // `assistant:write` is explicit: only a role that names it gives it, never a wildcard.
        sql<{ n: string }>`
          select count(*) as n from tenant_member tm
          join member m on m.id = tm.member_id and m.disabled_at is null
          where tm.tenant_id = ${tenantId} and tm.suspended_at is null
            and exists (
              select 1 from binding b join role r on r.id = b.role_id
              where b.tenant_id = ${tenantId} and b.scope_type = 'tenant'
                and 'assistant:write' = any(r.permissions)
                and (
                  (b.principal_type = 'member' and b.principal_id = tm.member_id)
                  or (b.principal_type = 'group' and b.principal_id in (
                    select group_id from group_member where member_id = tm.member_id
                  ))
                )
            )
        `.execute(db),
        unaskedOf(tenantId),
      ]);
      const stamp = (await credentialSetters(db, [row]))(row);
      return {
        provider: row?.provider ?? null,
        model: row?.model ?? null,
        enabled: row?.enabled ?? false,
        monthlyCapTokens: row?.monthly_cap_tokens ? Number(row.monthly_cap_tokens) : null,
        keySet: !!row?.credential,
        keySetAt: stamp.credentialSetAt,
        keySetBy: stamp.credentialSetBy,
        lastCheck: row?.last_check ?? null,
        blockedByOperator: tenant?.assistant_blocked ?? false,
        offByInstance: kernel.config.limits.assistantOff,
        providers: offeredProviders(kernel),
        members: Number(users.rows[0]?.n ?? 0),
        autoAllowed: row?.auto_allowed ?? true,
        thinking: row?.thinking ?? ("standard" as const),
        runWithoutAsking: unasked,
      };
    };

    /** The flows, scripts, models and pipelines the assistant may run without asking. */
    const unaskedOf = async (tenantId: string) => {
      const folders = await db
        .selectFrom("assistant_unasked_folder as f")
        .innerJoin("workspace as w", "w.id", "f.workspace_id")
        .select([
          "f.path",
          "w.id as workspace_id",
          "w.slug as workspace_slug",
          "w.name as workspace_name",
          (eb) =>
            eb
              .selectFrom("resource as r")
              .select(sql<string>`count(*)`.as("n"))
              .whereRef("r.workspace_id", "=", "f.workspace_id")
              .where("r.kind", "=", MODEL_KIND)
              .where(sql<boolean>`starts_with(r.path, f.path || '/')`)
              .as("models"),
        ])
        .where("f.tenant_id", "=", tenantId)
        .execute();
      const rows = await db
        .selectFrom("assistant_unasked_run as u")
        .innerJoin("resource as r", "r.id", "u.resource_id")
        .innerJoin("workspace as w", "w.id", "u.workspace_id")
        .select([
          "u.resource_id",
          "r.kind",
          "r.path",
          "r.title",
          "w.id as workspace_id",
          "w.slug as workspace_slug",
          "w.name as workspace_name",
        ])
        .where("u.tenant_id", "=", tenantId)
        .orderBy("w.name")
        .orderBy("r.path")
        .execute();
      const each = [
        ...rows.map((one) => ({
          resourceId: one.resource_id,
          kind: one.kind as "flow" | "script" | "model",
          path: one.path,
          title: one.title,
          workspace: { id: one.workspace_id, slug: one.workspace_slug, name: one.workspace_name },
        })),
        ...folders.map((one) => ({
          kind: "model_folder" as const,
          path: one.path,
          models: Number(one.models ?? 0),
          workspace: { id: one.workspace_id, slug: one.workspace_slug, name: one.workspace_name },
        })),
      ];
      // By workspace, then by path, a folder before what is in it.
      return each.sort(
        (a, b) =>
          a.workspace.name.localeCompare(b.workspace.name) ||
          a.workspace.id.localeCompare(b.workspace.id) ||
          (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      );
    };

    app.get(
      base,
      {
        config: {
          access: access.custom(
            "Any member of the tenant. Without `assistant:write` at the tenant it answers `no_permission` and nothing more.",
          ),
        },
        schema: {
          summary: "Whether the caller may use the assistant now",
          description:
            "What the console needs to draw the assistant or leave it out. To a caller without `assistant:write`, which no wildcard gives, it answers `no_permission` and says nothing of the settings.",
          tags: ["assistant"],
          params: TenantParams,
          response: { 200: State },
        },
      },
      async ({ ctx, params }) => {
        // A member of the tenant only: a service account's key and an app's sign-in have no assistant.
        if (ctx.principal.type === "anonymous") throw unauthenticated();
        if (ctx.principal.type !== "member" || ctx.principal.appTenantId !== undefined) {
          throw forbiddenBecause("The assistant is only for a member signed in to the console.");
        }
        const decision = await check(db, ctx.principal, "assistant:write", { tenantId: params.t });
        if (!decision.allowed) {
          if (!decision.related) throw notFound("The tenant");
          // Their past chats stay theirs to read and delete while they hold `assistant:read`.
          const read = await check(db, ctx.principal, "assistant:read", { tenantId: params.t });
          return read.allowed
            ? { state: "no_permission" as const, readChats: true as const }
            : { state: "no_permission" as const };
        }
        const state = await assistantStateOf(kernel, db, params.t);
        if (state.state !== "ready") return state;
        const row = await db
          .selectFrom("tenant_assistant")
          .select(["auto_allowed", "monthly_cap_tokens"])
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        const cap = row?.monthly_cap_tokens ?? null;
        const capped = await capReached(db, params.t, cap === null ? null : Number(cap));
        return {
          ...state,
          auto: row?.auto_allowed ?? true,
          ...(capped ? { capped: capWords() } : {}),
        };
      },
    );

    app.get(
      `${base}/settings`,
      {
        config: { access: access.tenant("assistant_settings:read") },
        schema: {
          summary: "The assistant's settings",
          description:
            "The provider, the model, whether it is on, its cap, and whether a key is set. Never the key, nor any part of it.",
          tags: ["assistant"],
          params: TenantParams,
          response: { 200: Settings },
        },
      },
      async ({ params }) => settingsOf(params.t),
    );

    app.put(
      `${base}/settings`,
      {
        config: { access: access.tenant("assistant_settings:write") },
        schema: {
          summary:
            "Choose the assistant's provider, model and key, turn it on or off, set how hard it thinks, and set a cap",
          description:
            "Only what is sent changes. A `key` is checked with the provider before it is saved, and a refused key saves nothing (`assistant_key_refused`, with the provider's words). Null clears the key and turns the assistant off. Changing the provider while a key is saved needs a new key: a key is never sent to another provider. Turning it on needs a key and a model. Audited, without the key.",
          tags: ["assistant"],
          params: TenantParams,
          body: Type.Object({
            provider: Type.Optional(Provider),
            model: Type.Optional(
              Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()], {
                description:
                  "The model's id at the provider. Changing the provider without one clears it.",
              }),
            ),
            enabled: Type.Optional(Type.Boolean()),
            monthlyCapTokens: Type.Optional(
              Type.Union([Type.Integer({ minimum: 1, maximum: 1_000_000_000_000 }), Type.Null()], {
                description: "Tokens a month, in and out together. Null: no cap.",
              }),
            ),
            key: Type.Optional(
              Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()], {
                description:
                  "The provider's key. A string sets it, null clears it, absent keeps it.",
              }),
            ),
            autoAllowed: Type.Optional(
              Type.Boolean({
                description:
                  "Whether people may turn on Auto in a chat. Turning it off turns Auto off in every chat of the tenant.",
              }),
            ),
            thinking: Type.Optional(Thinking),
            runWithoutAsking: Type.Optional(
              Type.Array(Type.Union([Id, UnaskedFolder]), {
                maxItems: UNASKED_MAX,
                uniqueItems: true,
                description: `The whole list the assistant may run without asking in Auto, up to ${UNASKED_MAX}: flows, scripts and models by resource id, each deployed in this tenant, and pipelines as \`{workspaceId, folder}\`, each holding a deployed model.`,
              }),
            ),
          }),
          response: { 200: Settings },
        },
      },
      async ({ ctx, params, body }) => {
        if (
          body.provider === undefined &&
          body.model === undefined &&
          body.enabled === undefined &&
          body.monthlyCapTokens === undefined &&
          body.key === undefined &&
          body.autoAllowed === undefined &&
          body.thinking === undefined &&
          body.runWithoutAsking === undefined
        ) {
          throw badRequest(
            "Send a provider, model, enabled, monthlyCapTokens, key, autoAllowed, thinking or runWithoutAsking.",
          );
        }
        const existing = await db
          .selectFrom("tenant_assistant")
          .select([
            "provider",
            "model",
            "enabled",
            "monthly_cap_tokens",
            "auto_allowed",
            "thinking",
          ])
          .select((eb) => eb("credential", "is not", null).as("keySet"))
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        const provider = body.provider ?? existing?.provider;
        if (provider === undefined) throw badRequest("Choose a provider first.");
        if (body.provider !== undefined || typeof body.key === "string")
          requireOffered(kernel, provider);
        const providerChanged = existing !== undefined && provider !== existing.provider;
        if (providerChanged && existing.keySet && body.key === undefined) {
          throw badRequest(
            `A key for ${PROVIDER_NAMES[provider]} is needed: a key is never sent to another provider.`,
          );
        }

        // The key is checked before anything is written, outside the transaction: a refused key saves nothing.
        let checked: Awaited<ReturnType<typeof checkAssistantKey>> | undefined;
        if (typeof body.key === "string") {
          checked = await checkAssistantKey(
            kernel,
            provider,
            body.key,
            body.model ?? (providerChanged ? null : existing?.model),
          );
          if (checked.result === "refused") {
            throw new HttpError(400, "assistant_key_refused", checked.words);
          }
          if (checked.result === "unreachable") {
            throw new HttpError(502, "assistant_provider_unreachable", checked.words);
          }
        }

        // Past the refusal above, a new provider with no key sent had no key saved.
        const keyAfter =
          typeof body.key === "string" || (body.key === undefined && !!existing?.keySet);
        const model =
          body.model !== undefined
            ? body.model
            : providerChanged
              ? null
              : (existing?.model ?? null);
        // Clearing the key turns the assistant off: it cannot be on without one.
        const enabled = body.key === null ? false : (body.enabled ?? existing?.enabled ?? false);
        if (enabled && (!keyAfter || !model)) {
          const missing = [!keyAfter ? "a key" : null, !model ? "a model" : null]
            .filter(Boolean)
            .join(" and ");
          throw badRequest(
            body.enabled === true
              ? `Turning the assistant on needs ${missing}.`
              : `The assistant is on, so it needs ${missing}. Send ${missing === "a model" ? "one" : "them"}, or turn it off.`,
          );
        }
        const capBefore = existing?.monthly_cap_tokens ? Number(existing.monthly_cap_tokens) : null;
        const cap = body.monthlyCapTokens !== undefined ? body.monthlyCapTokens : capBefore;
        const autoBefore = existing?.auto_allowed ?? true;
        const autoAllowed = body.autoAllowed ?? autoBefore;
        const thinkingBefore = existing?.thinking ?? "standard";
        const thinking = body.thinking ?? thinkingBefore;
        // Each listed run must be a flow, script or model deployed in one of this tenant's
        // workspaces, and each folder one that holds a deployed model there (#497).
        const ids = body.runWithoutAsking?.filter((one) => typeof one === "string");
        const folderList = body.runWithoutAsking?.flatMap((one) =>
          typeof one === "string" ? [] : [one],
        );
        const listed = ids
          ? ids.length === 0
            ? []
            : await db
                .selectFrom("resource")
                .select(["id", "workspace_id", "kind", "path"])
                .where("tenant_id", "=", params.t)
                .where("id", "in", ids)
                .where("kind", "in", ["flow", "script", MODEL_KIND])
                .execute()
          : undefined;
        if (ids && listed && listed.length !== ids.length) {
          throw badRequest(
            "Each run listed must be a flow, script or model deployed in this tenant. One is not, or is gone: read the settings again.",
          );
        }
        const folders = folderList
          ? await Promise.all(
              folderList.map(async (one) => {
                const held = await db
                  .selectFrom("resource")
                  .select("id")
                  .where("tenant_id", "=", params.t)
                  .where("workspace_id", "=", one.workspaceId)
                  .where("kind", "=", MODEL_KIND)
                  .where(sql<boolean>`starts_with(path, ${`${one.folder}/`})`)
                  .limit(1)
                  .executeTakeFirst();
                if (!held) {
                  throw badRequest(
                    `No model is deployed in the pipeline \`${one.folder}\` of that workspace, so it cannot be listed. Read the settings again.`,
                  );
                }
                return { workspaceId: one.workspaceId, path: one.folder };
              }),
            )
          : undefined;

        await ctx.mutate(async (trx, audit) => {
          const sealed =
            typeof body.key === "string"
              ? await sealAssistantKey(kernel, trx, params.t, body.key)
              : undefined;
          const values = {
            provider,
            model,
            enabled,
            monthly_cap_tokens: cap,
            auto_allowed: autoAllowed,
            thinking,
            ...(sealed !== undefined && checked
              ? {
                  credential: sealed,
                  last_check: JSON.stringify({
                    result: checked.result,
                    at: new Date().toISOString(),
                    words: checked.words,
                  }),
                }
              : {}),
            // A cleared key goes, and so does what was found of it; a check of another
            // provider's key says nothing of this one.
            ...(body.key === null ? { credential: null, last_check: null } : {}),
            ...(providerChanged && sealed === undefined ? { last_check: null } : {}),
          };
          await trx
            .insertInto("tenant_assistant")
            .values({ tenant_id: params.t, ...values })
            .onConflict((c) =>
              c.column("tenant_id").doUpdateSet({ ...values, updated_at: new Date() }),
            )
            .execute();
          const changed: Record<string, unknown> = {};
          if (provider !== existing?.provider) changed.provider = provider;
          if (model !== (existing?.model ?? null)) changed.model = model;
          if (enabled !== (existing?.enabled ?? false)) changed.enabled = enabled;
          if (cap !== capBefore) changed.monthlyCapTokens = cap;
          if (thinking !== thinkingBefore) changed.thinking = thinking;
          if (autoAllowed !== autoBefore) {
            changed.autoAllowed = autoAllowed;
            // Auto turned off is off in every chat: none goes on by itself (#288).
            if (!autoAllowed) {
              await trx
                .updateTable("assistant_conversation")
                .set({ mode: "ask_first" })
                .where("tenant_id", "=", params.t)
                .where("mode", "=", "auto")
                .execute();
            }
          }
          if (listed) {
            const before = await trx
              .selectFrom("assistant_unasked_run")
              .select("resource_id")
              .where("tenant_id", "=", params.t)
              .execute();
            const had = new Set(before.map((one) => one.resource_id));
            const now = new Set(listed.map((one) => one.id));
            await trx
              .deleteFrom("assistant_unasked_run")
              .where("tenant_id", "=", params.t)
              .execute();
            if (listed.length > 0) {
              await trx
                .insertInto("assistant_unasked_run")
                .values(
                  listed.map((one) => ({
                    resource_id: one.id,
                    tenant_id: params.t,
                    workspace_id: one.workspace_id,
                  })),
                )
                .execute();
            }
            const added = listed.filter((one) => !had.has(one.id)).map((one) => one.path);
            const removed = [...had].filter((id) => !now.has(id)).length;
            const keyOf = (one: { workspace_id: string; path: string }) =>
              `${one.workspace_id}:${one.path}`;
            const hadFolders = await trx
              .selectFrom("assistant_unasked_folder")
              .select(["workspace_id", "path"])
              .where("tenant_id", "=", params.t)
              .execute();
            const kept = folders ?? [];
            const nowKeys = new Set(
              kept.map((one) => keyOf({ workspace_id: one.workspaceId, path: one.path })),
            );
            const hadKeys = new Set(hadFolders.map(keyOf));
            await trx
              .deleteFrom("assistant_unasked_folder")
              .where("tenant_id", "=", params.t)
              .execute();
            if (kept.length > 0) {
              await trx
                .insertInto("assistant_unasked_folder")
                .values(
                  kept.map((one) => ({
                    tenant_id: params.t,
                    workspace_id: one.workspaceId,
                    path: one.path,
                  })),
                )
                .execute();
            }
            const addedFolders = kept
              .filter(
                (one) => !hadKeys.has(keyOf({ workspace_id: one.workspaceId, path: one.path })),
              )
              .map((one) => `${one.path}/`);
            const removedFolders = hadFolders.filter((one) => !nowKeys.has(keyOf(one))).length;
            if (added.length + addedFolders.length > 0 || removed + removedFolders > 0) {
              changed.runWithoutAsking = {
                added: [...added, ...addedFolders],
                removed: removed + removedFolders,
              };
            }
          }
          await audit({
            action: "assistant.settings_changed",
            targetType: "tenant",
            targetId: params.t,
            tenantId: params.t,
            details: {
              ...changed,
              key: typeof body.key === "string" ? "set" : body.key === null ? "cleared" : "kept",
            },
          });
        });
        return settingsOf(params.t);
      },
    );

    app.post(
      `${base}/settings/check`,
      {
        config: { access: access.tenant("assistant_settings:write"), rateLimit: CHECK_LIMIT },
        schema: {
          summary: "Check a key with its provider, and list the models it can use",
          description:
            "Checks the `key` sent, or the saved one when none is sent. Checking the saved key keeps what was found (`lastCheck`). Nothing else is saved. Every check is audited, without the key. At most 20 checks a minute for a tenant.",
          tags: ["assistant"],
          params: TenantParams,
          body: Type.Object({
            provider: Provider,
            key: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
          }),
          response: {
            200: Type.Object({
              result: CheckResult,
              words: Type.String({ description: "What the check found, in words for a person." }),
              models: Type.Array(Model, {
                description: "The models the key can use. Empty unless it works.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        const provider: AssistantProvider = requireOffered(kernel, body.provider);
        let key = body.key;
        const saved = key === undefined;
        const row = await db
          .selectFrom("tenant_assistant")
          .select(["provider", "model", "credential"])
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (key === undefined) {
          if (!row?.credential || row.provider !== provider) {
            throw badRequest(
              `No key for ${PROVIDER_NAMES[provider]} is saved. Send the key to check.`,
            );
          }
          key = await openAssistantKey(kernel, db, params.t, row.credential);
        }
        // The model the tenant chose stays listed, even one the list would leave out (#355).
        const chosen = row?.provider === provider ? row.model : null;
        const checked = await checkAssistantKey(kernel, provider, key, chosen);
        await ctx.mutate(async (trx, audit) => {
          if (saved) {
            await trx
              .updateTable("tenant_assistant")
              .set({
                last_check: JSON.stringify({
                  result: checked.result,
                  at: new Date().toISOString(),
                  words: checked.words,
                }),
              })
              .where("tenant_id", "=", params.t)
              .execute();
          }
          await audit({
            action: "assistant.key_checked",
            targetType: "tenant",
            targetId: params.t,
            tenantId: params.t,
            details: { provider, result: checked.result, key: saved ? "saved" : "sent" },
          });
        });
        return {
          result: checked.result,
          words: checked.words,
          models: checked.models.map((one) => ({
            id: one.id,
            name: one.name,
            suggested: one.suggested === true,
          })),
        };
      },
    );
  };
}
