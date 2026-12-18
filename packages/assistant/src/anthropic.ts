/**
 * The Anthropic adapter (#257): Claude through `@ai-sdk/anthropic`, under our own interface
 * (#256, #289). The package makes the Messages API requests and reads their stream; the shared
 * conversion (`streamTurn`) turns its parts into our events. What is Anthropic's own is here:
 * the model with the tenant's key, adaptive thinking, the stop reasons, the error types of a
 * stream, and the model list, which the package does not have.
 *
 * Every call goes through the `fetch` the control plane passes (the egress guard's), with the
 * loop's signal. Nothing is read from the environment: the key and the address are always given,
 * so `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` are never used.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  APICallError,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4StreamPart,
  type SharedV4ProviderOptions,
} from "@ai-sdk/provider";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import type {
  AdapterOptions,
  ModelAdapterDefinition,
  ModelInfo,
  ProviderAdapter,
  Thinking,
  ThinkingOptions,
} from "./adapter.js";
import { modelAdapter } from "./convert.js";
import type { BodyCode } from "./errors.js";
import type { ErrorKind, StopReason } from "./events.js";
import type { Log } from "./schema.js";

/** Anthropic's address, when settings name none. */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

/** The model a tenant admin is offered first, when the key can use it. */
export const ANTHROPIC_SUGGESTED_MODEL = "claude-opus-5-5";

/** The Messages API version the package speaks, sent with the model list too. */
const ANTHROPIC_VERSION = "2023-06-01";

/**
 * Whether a model takes adaptive thinking. Claude 4.6 and later do; the models before them
 * (Claude 3, 4, 4.1 and 4.5, in the package's own table) take only a thinking budget, and are
 * sent no thinking setting at all. A model this list does not know is taken to be a later one.
 */
export function takesAdaptiveThinking(model: string): boolean {
  return !BUDGET_ONLY.test(model);
}

/** `claude-instant-1.2`, `claude-2.1`, `claude-3-haiku-20240307`, `claude-sonnet-4-5-20250929`… */
const BUDGET_ONLY =
  /(?:^|[^a-z])claude-(?:instant|2|3)(?:[-.]|$)|claude-(?:opus|sonnet|haiku)-4(?:-[015])?(?:-\d{8})?$/;

/**
 * Stops from Anthropic's own `stop_reason`, which the package keeps as the raw reason. Its
 * unified reason says `content-filter` for a refusal and `stop` for `pause_turn`.
 * - `pause_turn` is the API pausing a long turn of its own server tools. The assistant gives
 *   Claude none, so it is not expected; the package ends the step there, and so do we.
 * - `stop_sequence` is a stop sequence the request named; the assistant names none.
 * - `model_context_window_exceeded` is the conversation filling the model's window: cut short.
 * - Any other reason is one this version does not know, and ends the step as an error, in words.
 */
export function anthropicStop(raw: string | undefined): StopReason | undefined {
  switch (raw) {
    case undefined:
      return undefined;
    case "end_turn":
    case "stop_sequence":
    case "pause_turn":
      return "end";
    case "tool_use":
      return "tool";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "refusal":
      return "refusal";
    default:
      return "error";
  }
}

const kindOfStatus = (status: number): ErrorKind =>
  status === 401 || status === 403
    ? "key_refused"
    : status === 429
      ? "rate_limited"
      : status >= 500
        ? "provider_down"
        : "bad_request";

/** Anthropic's error types, as its stream and its error bodies name them. */
const ERROR_TYPES: Record<string, ErrorKind> = {
  authentication_error: "key_refused",
  permission_error: "key_refused",
  rate_limit_error: "rate_limited",
  overloaded_error: "provider_down",
  api_error: "provider_down",
  invalid_request_error: "bad_request",
  request_too_large: "bad_request",
  not_found_error: "bad_request",
  billing_error: "bad_request",
};

/** Anthropic's words for an account with no credit left, on a 400. */
const NO_CREDIT = /credit balance is too low/i;

interface ErrorBody {
  statusCode?: unknown;
  type?: unknown;
  message?: unknown;
  error?: { type?: unknown; message?: unknown };
}

/**
 * What Anthropic's error body says that its status does not:
 * - an account out of credit (a `billing_error`, or a 400 saying the credit balance is too low),
 *   which waiting does not fix: the status's kind, with the cause that changes its words;
 * - an error streamed after Claude answered, which has no status of its own: the package gives it
 *   the status its type stands for (`overloaded_error` is 529), so a rate limit mid-reply is
 *   still a rate limit.
 *
 * Otherwise the status decides.
 */
export const anthropicBodyCode: BodyCode = (status, body) => {
  let read: ErrorBody;
  try {
    read = JSON.parse(body) as ErrorBody;
  } catch {
    return undefined;
  }
  if (read === null || typeof read !== "object") return undefined;
  // An error body is `{type: "error", error: {type, message}}`; a streamed error, as the package
  // keeps it, has its type, message and status at the top.
  const type = read.error?.type ?? read.type;
  const message = read.error?.message ?? read.message;
  const streamed = typeof read.statusCode === "number" ? read.statusCode : undefined;
  if (type === "billing_error" || (typeof message === "string" && NO_CREDIT.test(message))) {
    return { kind: kindOfStatus(status ?? streamed ?? 400), cause: "out_of_credit" };
  }
  if (status !== undefined) return undefined;
  if (streamed !== undefined) return kindOfStatus(streamed);
  return typeof type === "string" ? ERROR_TYPES[type] : undefined;
};

/** The package's option that puts `cache_control` on a block, for the default five minutes. */
const cacheHere = (given: SharedV4ProviderOptions | undefined): SharedV4ProviderOptions => ({
  ...given,
  anthropic: { ...given?.anthropic, cacheControl: { type: "ephemeral" } },
});

/**
 * A request with Anthropic's prompt cache marked, at three of the four breakpoints a request may
 * have (#354). The cache is a prefix in the order tools, system, messages, so:
 * - the last tool caches every tool's schema, most of each request (48 tools, about 8k tokens)
 *   and the same for every message of a tenant;
 * - the system text caches the tools with it. It stays the same for a whole conversation: the
 *   screen, the day and the mode go with the person's message (#369);
 * - the last message caches the history so far, which the next step reads back (#353 keeps it the
 *   same bytes). Its last block is the person's text or a tool result, which both take one.
 *
 * OpenAI and Gemini cache by themselves; Anthropic caches only what is marked.
 */
export function withCacheBreakpoints(
  options: LanguageModelV4CallOptions,
): LanguageModelV4CallOptions {
  const { tools, prompt } = options;
  const lastTool = (tools?.length ?? 0) - 1;
  const lastMessage = prompt.length - 1;
  return {
    ...options,
    ...(tools
      ? {
          tools: tools.map((tool, at) =>
            at === lastTool && tool.type === "function"
              ? { ...tool, providerOptions: cacheHere(tool.providerOptions) }
              : tool,
          ),
        }
      : {}),
    prompt: prompt.map((message, at) =>
      message.role === "system" || at === lastMessage
        ? { ...message, providerOptions: cacheHere(message.providerOptions) }
        : message,
    ),
  };
}

/**
 * The package's model, with what each request of ours carries: the prompt cache's breakpoints,
 * and adaptive thinking when the model takes it. A refusal's category goes to the log, never to
 * an event; the guard's refusal is logged in its own words before the step says only that the
 * provider could not be reached.
 */
function ourModel(model: LanguageModelV4, log: Log | undefined): LanguageModelV4 {
  const ours = (given: LanguageModelV4CallOptions): LanguageModelV4CallOptions => {
    const options = withCacheBreakpoints(given);
    return takesAdaptiveThinking(model.modelId)
      ? {
          ...options,
          providerOptions: {
            ...options.providerOptions,
            anthropic: { ...options.providerOptions?.anthropic, thinking: { type: "adaptive" } },
          },
        }
      : options;
  };
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    get supportedUrls() {
      return model.supportedUrls;
    },
    doGenerate: (options) => model.doGenerate(ours(options)),
    async doStream(options) {
      try {
        const result = await model.doStream(ours(options));
        return { ...result, stream: result.stream.pipeThrough(logRefusals(log)) };
      } catch (error) {
        if (error instanceof Error && error.name === "EgressRefused") {
          log?.("The instance did not reach Anthropic", { reason: error.message });
        }
        throw error;
      }
    },
  };
}

function logRefusals(log: Log | undefined) {
  return new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
    transform(part, controller) {
      if (part.type === "finish" && part.finishReason.raw === "refusal") {
        const details = part.providerMetadata?.anthropic?.stopDetails as
          | { category?: unknown }
          | undefined;
        log?.("Claude declined to answer", {
          category: typeof details?.category === "string" ? details.category : null,
        });
      }
      controller.enqueue(part);
    },
  });
}

/** Claude's effort for each thinking setting (#375): `medium` is Opus 5.5's and Haiku 5.5's default. */
const EFFORT: Record<Thinking, "low" | "medium" | "high"> = {
  light: "low",
  standard: "medium",
  thorough: "high",
};

/**
 * The effort a Claude model is asked for, which sets how much adaptive thinking it does (and how
 * much it writes and calls tools). Only the models that take adaptive thinking are sent one: the
 * earlier models are sent no thinking setting, as before, and some of them refuse an effort.
 */
export const anthropicThinking = (level: Thinking, model: string): ThinkingOptions =>
  takesAdaptiveThinking(model) ? { providerOptions: { anthropic: { effort: EFFORT[level] } } } : {};

const base = (options: AdapterOptions) =>
  trimTrailingSlashes(options.baseURL ?? ANTHROPIC_BASE_URL);

interface ModelsPage {
  data?: { id?: unknown; display_name?: unknown }[];
  has_more?: unknown;
  last_id?: unknown;
}

/** The most pages read, so a provider that always says there is more cannot hold a check. */
const MAX_PAGES = 50;

/**
 * The models the key can use, from Anthropic's Models API, page by page, through the `fetch`
 * passed in. A refusal is thrown as the package's `APICallError`, so the shared mapper reads it.
 */
export async function listAnthropicModels(
  key: string,
  options: AdapterOptions,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = `${base(options)}/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`;
    const response = await options.fetch(url, {
      method: "GET",
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION },
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new APICallError({
        message: `Anthropic answered the model list with ${response.status}`,
        url,
        requestBodyValues: {},
        statusCode: response.status,
        responseHeaders: Object.fromEntries(response.headers.entries()),
        responseBody: text,
      });
    }
    let read: ModelsPage;
    try {
      read = JSON.parse(text) as ModelsPage;
    } catch {
      throw new APICallError({
        message: "Anthropic's model list was not JSON",
        url,
        requestBodyValues: {},
        statusCode: 502,
      });
    }
    for (const model of read.data ?? []) {
      if (typeof model.id !== "string" || model.id === "") continue;
      out.push({
        id: model.id,
        name: typeof model.display_name === "string" ? model.display_name : model.id,
      });
    }
    if (read.has_more !== true || typeof read.last_id !== "string" || read.last_id === after) break;
    after = read.last_id;
  }
  return out.map((model) =>
    model.id === ANTHROPIC_SUGGESTED_MODEL ? { ...model, suggested: true } : model,
  );
}

export const anthropicDefinition: ModelAdapterDefinition = {
  id: "anthropic",
  metaKey: "anthropic",
  model: ({ key, model, fetch, baseURL, log }) =>
    ourModel(
      // The key is always a string, so the package never reads `ANTHROPIC_API_KEY`, and the
      // address is always given, so it never reads `ANTHROPIC_BASE_URL`.
      createAnthropic({ apiKey: key, fetch, baseURL: baseURL ?? ANTHROPIC_BASE_URL }).languageModel(
        model,
      ),
      log,
    ),
  thinking: anthropicThinking,
  listModels: listAnthropicModels,
  bodyCode: anthropicBodyCode,
  stopOf: anthropicStop,
  onlyCurrentReasoning: true,
};

/** The Anthropic adapter, made with the control plane's `fetch` (the egress guard's). */
export const anthropicAdapter = (options: AdapterOptions): ProviderAdapter =>
  modelAdapter(anthropicDefinition, options);
