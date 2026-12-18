/**
 * Google Gemini (#259), through the Gemini API with an API key (not Vertex AI). The model is
 * `@ai-sdk/google`'s, made per request with the tenant's key and the `fetch` the control plane
 * passes, so every call goes through the egress guard. The conversion to and from our events is
 * the shared one (`streamTurn`).
 *
 * - Tools go as full JSON Schema in `parametersJsonSchema` (#289), through the default
 *   `translateSchema`: trimmed by `modelSchema`, never translated to a subset; a schema with
 *   `$ref` is left out.
 * - The thought signature Gemini asks to have sent back arrives in a part's
 *   `providerMetadata.google` and is kept, unchanged, as `meta.google` on that part.
 * - The package has no model list, so `listModels` pages `GET /v1beta/models` itself.
 */
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { APICallError } from "@ai-sdk/provider";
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
import type { StopReason } from "./events.js";

/** The Gemini API's address. Settings may give another (a proxy, a test's fake). */
export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/**
 * The model a tenant admin is offered first: Gemini 4 Neon, the owner's choice (#259). Its id is
 * the one `@ai-sdk/google` lists and the Gemini API answers to. It is marked suggested only when
 * the key's own list has it.
 */
export const GEMINI_SUGGESTED_MODEL = "gemini-4-neon";

/** The most pages of models read. The API gives up to 1000 a page, so this is never reached. */
const MAX_PAGES = 20;

/**
 * Finish reasons the package folds into others, named here so a package upgrade cannot change
 * what the person is told. A blocked prompt comes as `content-filter` from the package and is a
 * refusal through the shared mapping.
 */
const REFUSED = new Set([
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "RECITATION",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
]);

const stopOf = (raw: string | undefined): StopReason | undefined => {
  if (raw === undefined) return undefined;
  if (REFUSED.has(raw)) return "refusal";
  if (raw === "MAX_TOKENS") return "length";
  if (raw === "MALFORMED_FUNCTION_CALL") return "error";
  return undefined;
};

/**
 * Codes in Gemini's error bodies (`google.rpc.ErrorInfo` reasons) the status alone does not tell:
 * - `API_KEY_INVALID`, a key Gemini does not know, comes with a 400;
 * - `BILLING_DISABLED`, a Cloud project whose billing is off, comes with a 403, which would
 *   otherwise read as a refused key. Waiting does not fix it, as with OpenAI's `insufficient_quota`.
 */
export const geminiBodyCode: BodyCode = (_status, body) => {
  if (body.includes("API_KEY_INVALID")) return "key_refused";
  if (body.includes("BILLING_DISABLED")) return { kind: "rate_limited", cause: "out_of_credit" };
  return undefined;
};

/**
 * Models that generate content but do not chat (#355): speech (TTS), images ("Nano Banana",
 * Imagen), audio and music (Lyria), video (Veo) and embeddings. Google's list says only which
 * methods a model takes, and some of these take `generateContent` too, so they are told by their
 * id or their name.
 */
const NOT_FOR_CHAT =
  /(^|[-_. ])(tts|image|imagen|audio|music|lyria|veo|embedding|nano[- ]banana)([-_. ]|$)/i;

interface ModelsPage {
  models?: {
    name?: string;
    displayName?: string;
    supportedGenerationMethods?: string[];
  }[];
  nextPageToken?: string;
}

/**
 * The models the key can generate content with, read live and paged with `pageToken`; those that
 * cannot chat are marked `chat: false`, for `pickerModels`. The key
 * goes in the `x-goog-api-key` header, never in the address. A refusal is thrown as an
 * `APICallError`, so the shared mapper reads it as it reads a refused stream.
 */
async function listModels(
  key: string,
  options: AdapterOptions,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  const base = trimTrailingSlashes(options.baseURL ?? GEMINI_BASE_URL);
  const out: ModelInfo[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${base}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`;
    const response = await options.fetch(url, {
      headers: { "x-goog-api-key": key },
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new APICallError({
        message: `Listing the models answered ${response.status}`,
        url,
        requestBodyValues: {},
        statusCode: response.status,
        responseHeaders: Object.fromEntries(response.headers.entries()),
        responseBody: await response.text().catch(() => ""),
      });
    }
    const body = (await response.json()) as ModelsPage;
    for (const model of body.models ?? []) {
      if (!model.name || !model.supportedGenerationMethods?.includes("generateContent")) continue;
      const id = model.name.replace(/^models\//, "");
      const name = model.displayName || id;
      out.push({
        id,
        name,
        ...(id === GEMINI_SUGGESTED_MODEL ? { suggested: true } : {}),
        ...(NOT_FOR_CHAT.test(id) || NOT_FOR_CHAT.test(name) ? { chat: false as const } : {}),
      });
    }
    token = body.nextPageToken || undefined;
    if (!token) break;
  }
  return out;
}

/** Gemini 3 and later take a thinking level, which every one of them takes these three of. */
const LEVEL: Record<Thinking, "low" | "medium" | "high"> = {
  light: "low",
  standard: "medium",
  thorough: "high",
};

/**
 * Gemini 2.5 takes a budget of thinking tokens. Each is within every 2.5 model's range (128 or
 * 512 at the least, 24,576 at the most for Flash), and leaves room for the answer in a step's
 * 8,192 tokens of output, which Gemini counts its thinking in.
 */
const BUDGET: Record<Thinking, number> = { light: 1024, standard: 2048, thorough: 4096 };

/** `gemini-2.5-flash`, `models/gemini-2.5-pro`, `gemini-2.5-flash-lite-preview-09-2025`… */
const TAKES_BUDGET = /(?:^|\/)gemini-2\.5-/;
/** `gemini-3-pro-preview`, `gemini-4-neon`, `gemini-12-…`, and the `-latest` names, which are those. */
const TAKES_LEVEL = /(?:^|\/)gemini-(?:[3-9]|\d{2,})(?:[.-]|$)|(?:^|\/)gemini-[a-z-]*latest$/;
/** Image and speech models, which the picker leaves out, take neither. */
const NO_THINKING = /image|tts|audio|live/;

/**
 * The `thinkingConfig` a Gemini model is sent (#375): a level for Gemini 3 and later, a budget for
 * Gemini 2.5. Gemini 2.0 and earlier do not think, and a model this does not know is sent
 * nothing, so neither is refused for a setting it does not take.
 */
export function geminiThinking(level: Thinking, model: string): ThinkingOptions {
  if (NO_THINKING.test(model)) return {};
  if (TAKES_LEVEL.test(model)) {
    return { providerOptions: { google: { thinkingConfig: { thinkingLevel: LEVEL[level] } } } };
  }
  if (TAKES_BUDGET.test(model)) {
    return { providerOptions: { google: { thinkingConfig: { thinkingBudget: BUDGET[level] } } } };
  }
  return {};
}

export const geminiDefinition: ModelAdapterDefinition = {
  id: "gemini",
  metaKey: "google",
  // The key is always given, so the package never reads `GOOGLE_GENERATIVE_AI_API_KEY`.
  model: ({ key, model, fetch, baseURL }) =>
    createGoogleGenerativeAI({
      apiKey: key,
      fetch,
      baseURL: baseURL ?? GEMINI_BASE_URL,
    }).languageModel(model),
  thinking: geminiThinking,
  listModels,
  bodyCode: geminiBodyCode,
  stopOf,
};

/** The Gemini adapter, for `PROVIDER_ADAPTERS` (#260). */
export const geminiAdapter = (options: AdapterOptions): ProviderAdapter =>
  modelAdapter(geminiDefinition, options);
