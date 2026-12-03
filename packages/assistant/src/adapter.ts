/**
 * The one interface every provider is written against. The loop (#262) holds a `ProviderAdapter`
 * and never asks which provider it is, so a provider is added by registering an adapter, with no
 * change to the loop.
 */
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  SharedV4ProviderOptions,
} from "@ai-sdk/provider";
import type { FetchFunction } from "@ai-sdk/provider-utils";
import type { Message } from "./conversation.js";
import type { BodyCode } from "./errors.js";
import type { StopReason, TurnEvent } from "./events.js";
import type { Log, ToolSpec, TranslateSchema } from "./schema.js";

export type { FetchFunction };

/** The providers registered at launch. A custom provider later is another adapter (#255). */
export type ProviderId = "anthropic" | "openai" | "gemini" | "scripted";

export interface ModelInfo {
  id: string;
  /** The provider's own name for it, or the id. */
  name: string;
  /** The model a tenant admin is offered first. */
  suggested?: boolean;
  /**
   * False for a model the key can use that cannot chat: speech, images, music, realtime,
   * embeddings. `pickerModels` leaves it out unless it is the model already chosen (#355).
   */
  chat?: false;
}

/** Whether a key works, with words for the person when it does not. */
export type KeyCheck = { status: "ok" } | { status: "refused" | "unreachable"; words: string };

/**
 * How hard the model thinks before it answers, as a tenant admin sets it (#375). Thinking is
 * billed as output, so what a step costs follows it. Each adapter maps it to its provider's own
 * setting; a model that does not think is sent nothing.
 */
export type Thinking = "light" | "standard" | "thorough";

export const THINKING_LEVELS: readonly Thinking[] = ["light", "standard", "thorough"];

/** What a request carries for a thinking setting: the provider's options, or the spec's own. */
export interface ThinkingOptions {
  providerOptions?: SharedV4ProviderOptions;
  /** The spec's reasoning setting, which the provider package fits to what the model takes. */
  reasoning?: LanguageModelV4CallOptions["reasoning"];
}

export interface TurnRequest {
  /** The tenant's key. It goes only to its own provider, in the request's authentication. */
  key: string;
  model: string;
  /** The platform's instructions. */
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  /** The most tokens the reply may take. */
  maxOutputTokens: number;
  /** How hard the model thinks. Absent: nothing is said, and the provider's default applies. */
  thinking?: Thinking;
}

export interface ProviderAdapter {
  /** A launch `ProviderId`, or a custom provider's own. */
  readonly id: string;
  /**
   * The key the provider package files its data under, in `meta` and in provider options
   * (`anthropic`, `openai`, `google`). Data under any other key is never sent to this provider.
   */
  readonly metaKey: string;
  /**
   * Whether only the reply in progress keeps its reasoning, bound to the history before it: see
   * `ModelAdapterDefinition.onlyCurrentReasoning`. The loop then never trims a tool result of the
   * reply in progress (#374), so what that reasoning was made with is sent unchanged.
   */
  readonly onlyCurrentReasoning?: boolean;
  /** The models the key can use, read live from the provider. */
  listModels(key: string, signal?: AbortSignal): Promise<ModelInfo[]>;
  checkKey(key: string, signal?: AbortSignal): Promise<KeyCheck>;
  /** How this provider takes a tool's input schema. The default passes JSON Schema through. */
  translateSchema: TranslateSchema;
  /**
   * One model step, as events, ending with exactly one `stop`. It makes no retries: the loop
   * owns time. Aborting `signal` ends it with `stop: error, kind: canceled` and aborts the request.
   */
  stream(request: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent>;
}

/** What every adapter is made with. */
export interface AdapterOptions {
  /**
   * Used for every call the adapter makes. The control plane passes the egress guard's (#260),
   * with the loop's signal; an adapter never reaches the network another way.
   */
  fetch: FetchFunction;
  /** The provider's address, from settings and never a constant, so a custom provider fits later. */
  baseURL?: string;
  log?: Log;
}

/**
 * What makes a provider's adapter. Each provider differs only in these: its model from the
 * provider package, its options, its model list and the codes in its error bodies. The
 * conversion to and from the model is shared (`streamTurn`).
 */
export interface ModelAdapterDefinition {
  id: string;
  metaKey: string;
  /** A model of the provider package, made with the key, `fetch` and `baseURL`. */
  model(settings: { key: string; model: string } & AdapterOptions): LanguageModelV4;
  /** Provider options every request carries, such as `{ openai: { store: false } }`. */
  providerOptions?: SharedV4ProviderOptions;
  /**
   * What a request carries for a thinking setting, with this `model`. Nothing for a model that
   * does not think, so it is never sent a setting it would refuse.
   */
  thinking?: (level: Thinking, model: string) => ThinkingOptions;
  listModels(key: string, options: AdapterOptions, signal?: AbortSignal): Promise<ModelInfo[]>;
  /** Defaults to listing the models: a refused key is refused there too. */
  checkKey?(key: string, options: AdapterOptions, signal?: AbortSignal): Promise<KeyCheck>;
  translateSchema?: TranslateSchema;
  bodyCode?: BodyCode;
  /**
   * A stop the unified finish reason does not say, from the provider's raw reason. The packages
   * map Anthropic's `refusal` to `content-filter` and `pause_turn` to `stop`, for example.
   */
  stopOf?: (raw: string | undefined) => StopReason | undefined;
  /**
   * Whether an earlier reply's reasoning is left out, and only the reply in progress keeps its
   * own. Anthropic binds a thinking block to the instructions and history it was made with, and
   * refuses a request whose old block no longer matches them; the instructions change between
   * messages (the screen the person is on, Auto).
   */
  onlyCurrentReasoning?: boolean;
}
