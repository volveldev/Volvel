/**
 * The assistant's settings in the control plane (#260, decision 0010): which provider's adapter
 * a tenant's key is given to, the sealed key, and whether the assistant is on for a tenant.
 */
import {
  type AdapterOptions,
  anthropicAdapter,
  type FetchFunction,
  geminiAdapter,
  type Log,
  loadScripts,
  type ModelInfo,
  mapError,
  openaiAdapter,
  type ProviderAdapter,
  pickerModels,
  scriptedAdapter,
} from "@volvel/assistant";
import type { AssistantKeyCheck, AssistantProvider } from "@volvel/db";
import type { Db, Trx } from "./audit.js";
import { guardedFetch } from "./egress.js";
import { badRequest } from "./errors.js";
import { decryptFor, encryptFor } from "./execution/bindings.js";
import type { Kernel } from "./kernel.js";

/** The name the key is sealed under, with the tenant's id in place of a workspace. */
export const ASSISTANT_KEY_NAME = "assistant:key";

export const ASSISTANT_PROVIDERS: readonly AssistantProvider[] = [
  "anthropic",
  "openai",
  "gemini",
  "scripted",
];

/** What a provider is called in a sentence. */
export const PROVIDER_NAMES: Record<AssistantProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
  scripted: "the scripted provider",
};

/**
 * The adapters of the real providers. Each provider's own issue adds it here (#257, #258, #259);
 * until then the provider cannot be chosen. Tests put a stand-in here for a provider.
 */
export const PROVIDER_ADAPTERS: Partial<
  Record<Exclude<AssistantProvider, "scripted">, (options: AdapterOptions) => ProviderAdapter>
> = {
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
  gemini: geminiAdapter,
};

/** The providers this instance offers: the real ones it has an adapter for, and the scripted one only for tests. */
export function offeredProviders(kernel: Kernel): AssistantProvider[] {
  return ASSISTANT_PROVIDERS.filter((provider) =>
    provider === "scripted"
      ? kernel.config.assistantScriptsDir !== undefined
      : PROVIDER_ADAPTERS[provider] !== undefined,
  );
}

/** Refuses a provider this instance does not offer, in words that say which it does. */
export function requireOffered(kernel: Kernel, provider: string): AssistantProvider {
  const offered = offeredProviders(kernel);
  if ((offered as string[]).includes(provider)) return provider as AssistantProvider;
  if (provider !== "scripted" && (ASSISTANT_PROVIDERS as string[]).includes(provider)) {
    throw badRequest(
      `${PROVIDER_NAMES[provider as AssistantProvider]} is not offered by this version of Volvel yet.${
        offered.length > 0 ? ` Choose ${list(offered)}.` : ""
      }`,
    );
  }
  throw badRequest(
    `There is no provider "${provider}".${offered.length > 0 ? ` Choose ${list(offered)}.` : ""}`,
  );
}

const list = (providers: AssistantProvider[]) => {
  const names = providers.map((one) => PROVIDER_NAMES[one]);
  return names.length === 1
    ? (names[0] as string)
    : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
};

/**
 * The `fetch` every adapter is made with: the egress guard's, ended by `signal` as well as by
 * the request's own. An adapter never reaches the network another way.
 */
export function guarded(signal: AbortSignal | undefined): FetchFunction {
  return (input, init) => {
    const url = typeof input === "string" || input instanceof URL ? input : input.url;
    const signals = [init?.signal, signal].filter((one): one is AbortSignal => !!one);
    const ended = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    return guardedFetch(url, {
      ...(init as Parameters<typeof guardedFetch>[1]),
      ...(ended ? { signal: ended } : { timeoutMs: 60_000 }),
    }) as unknown as Promise<Response>;
  };
}

/** Where an adapter's log lines come from, so an operator can find the conversation. */
export interface AdapterWhere {
  tenantId?: string;
  conversationId?: string;
}

/**
 * The adapter's log, at warn on the instance's log (#357): why a provider refused a request (its
 * status, error type and message), a tool whose schema lost keywords once a reply, a refusal's
 * category, the egress guard's refusal. Each with the provider, the tenant and the conversation.
 * An adapter never puts the key, the request or a person's words in a line.
 */
export const adapterLog =
  (kernel: Kernel, provider: string, where: AdapterWhere): Log =>
  (message, details) =>
    kernel.log.warn({ ...details, provider, ...where }, message);

/**
 * The adapter for `provider` (#256's contract), with `fetch` bound to the egress guard and
 * `signal`, and the instance's log. The scripted provider is offered only when
 * `ASSISTANT_SCRIPTS_DIR` names its scripts; anything else this instance does not offer is
 * refused as a bad request.
 */
export function assistantAdapter(
  kernel: Kernel,
  provider: string,
  signal?: AbortSignal,
  where: AdapterWhere = {},
): ProviderAdapter {
  const offered = requireOffered(kernel, provider);
  const fetch = guarded(signal);
  const log = adapterLog(kernel, offered, where);
  if (offered === "scripted") {
    return scriptedAdapter({
      script: loadScripts(kernel.config.assistantScriptsDir as string),
      fetch,
      log,
    });
  }
  const make = PROVIDER_ADAPTERS[offered] as (options: AdapterOptions) => ProviderAdapter;
  return make({ fetch, log });
}

export interface KeyCheckResult {
  result: AssistantKeyCheck["result"];
  words: string;
  models: ModelInfo[];
}

/** How long a check of a key may take before the provider is said not to answer. */
const CHECK_TIMEOUT_MS = 20_000;

/**
 * Checks `key` with its provider and lists the models it can chat with, as the picker offers
 * them (`pickerModels`, #355): the suggested one first, and the model already `chosen` kept even
 * when it cannot chat. Never throws for what the provider said: a refusal and a provider that does
 * not answer are results, in the adapter's words.
 */
export async function checkAssistantKey(
  kernel: Kernel,
  provider: AssistantProvider,
  key: string,
  chosen?: string | null,
): Promise<KeyCheckResult> {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const adapter = assistantAdapter(kernel, provider, signal);
  try {
    const checked = await adapter.checkKey(key, signal);
    if (checked.status !== "ok")
      return { result: checked.status, words: checked.words, models: [] };
    const models = pickerModels(await adapter.listModels(key, signal), chosen);
    return {
      result: "ok",
      words: `The key works. It can use ${models.length} ${models.length === 1 ? "model" : "models"}.`,
      models,
    };
  } catch (error) {
    // The signal ending is the provider not answering in time, not the person canceling.
    const mapped = mapError(error, undefined);
    return {
      result: mapped.kind === "key_refused" ? "refused" : "unreachable",
      words:
        mapped.kind === "canceled"
          ? `${capitalized(PROVIDER_NAMES[provider])} did not answer in time. Try again.`
          : mapped.words,
      models: [],
    };
  }
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const sealAssistantKey = (kernel: Kernel, trx: Db | Trx, tenantId: string, key: string) =>
  encryptFor(kernel, trx, tenantId, tenantId, ASSISTANT_KEY_NAME, key);

export const openAssistantKey = (
  kernel: Kernel,
  db: Db | Trx,
  tenantId: string,
  sealed: Buffer,
): Promise<string> => decryptFor(kernel, db, tenantId, tenantId, ASSISTANT_KEY_NAME, sealed);

/** Whether the assistant can be used in a tenant, before asking whether this person may. */
export type AssistantState =
  | { state: "ready" }
  | { state: "off"; offBy: "instance" | "operator" | "tenant" }
  | { state: "not_set_up" };

/**
 * The tenant's side of whether the assistant may be used: the instance's switch first, then
 * the operator's for this tenant, then whether a key and a model are saved, then the tenant's own.
 */
export async function assistantStateOf(
  kernel: Kernel,
  db: Db | Trx,
  tenantId: string,
): Promise<AssistantState> {
  if (kernel.config.limits.assistantOff) return { state: "off", offBy: "instance" };
  const tenant = await db
    .selectFrom("tenant")
    .select("assistant_blocked")
    .where("id", "=", tenantId)
    .executeTakeFirst();
  if (tenant?.assistant_blocked) return { state: "off", offBy: "operator" };
  const settings = await db
    .selectFrom("tenant_assistant")
    .select(["provider", "model", "enabled"])
    .select((eb) => eb("credential", "is not", null).as("keySet"))
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  // A provider this instance no longer offers (the scripted one, on an instance not set up for
  // tests) is as good as none.
  if (
    !settings?.keySet ||
    !settings.model ||
    !offeredProviders(kernel).includes(settings.provider)
  ) {
    return { state: "not_set_up" };
  }
  if (!settings.enabled) return { state: "off", offBy: "tenant" };
  return { state: "ready" };
}
