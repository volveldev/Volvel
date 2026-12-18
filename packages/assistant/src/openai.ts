/**
 * The OpenAI adapter (#258): ChatGPT's models through the Responses API, with `@ai-sdk/openai`'s
 * model under the shared conversion (`modelAdapter`). Every request goes through the `fetch` it is
 * made with, and nothing is read from the environment: the key and the address are always given,
 * since the package would otherwise read `OPENAI_API_KEY` and `OPENAI_BASE_URL`.
 *
 * - **Conversation state stays ours.** `store: false` keeps OpenAI from keeping the response; the
 *   whole conversation goes from our stored copy each step. With it, the package asks for the
 *   encrypted reasoning, which comes back on the reasoning part's `meta.openai` and is sent back
 *   as it came.
 * - **Tools** go non-strict, as the package sends a function tool unless the tool says otherwise.
 *   OpenAI's strict mode needs every property required and `additionalProperties: false` at every
 *   level, which most of our tools' optional fields do not meet; the loop checks every call's input
 *   against the tool's own schema either way.
 * - **Models** are not in the package: `GET /models`, through the same `fetch`.
 */
import { createOpenAI } from "@ai-sdk/openai";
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

/** OpenAI's API address, used when settings give none. Never read from the environment. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/**
 * The model a tenant admin is offered first: the owner chose "Sol" (#258), and `gpt-6.2-sol` is
 * the newest Sol on OpenAI's models page (2026-12-01). When a key cannot use it, the newest
 * `gpt-<version>-sol` the key lists is offered instead, so a newer Sol needs no release.
 */
export const OPENAI_SUGGESTED_MODEL = "gpt-6.2-sol";

/**
 * Model families marked `chat: false` (#355): they cannot answer in the Responses API with
 * function tools (embeddings, speech, images, audio, realtime and live, moderation, video, the old
 * completions models). OpenAI's list says nothing of what a model can do, so anything else is
 * kept, and a model that cannot answer is refused with words when it is used.
 */
const NOT_FOR_CHAT =
  /(^|[-_])(embedding|embed|tts|whisper|dall-e|image|transcribe|realtime|live|audio|speech|moderation|sora|davinci|babbage|search|instruct)([-_]|$)|^(text|omni)-moderation|^gpt-image/;

interface ListedModel {
  id: string;
  created?: number;
}

/** The version of a Sol model, as one number to compare (`gpt-6.2-sol` is 6002). */
const solVersion = (id: string): number | undefined => {
  const match = /^gpt-(\d+)(?:\.(\d+))?-sol$/.exec(id);
  return match ? Number(match[1]) * 1000 + Number(match[2] ?? 0) : undefined;
};

/** The model to suggest among those the key can use, or none. */
export function openaiSuggestedModel(ids: readonly string[]): string | undefined {
  if (ids.includes(OPENAI_SUGGESTED_MODEL)) return OPENAI_SUGGESTED_MODEL;
  let best: { id: string; version: number } | undefined;
  for (const id of ids) {
    const version = solVersion(id);
    if (version !== undefined && (!best || version > best.version)) best = { id, version };
  }
  return best?.id;
}

const baseOf = (options: AdapterOptions) => trimTrailingSlashes(options.baseURL ?? OPENAI_BASE_URL);

async function listModels(
  key: string,
  options: AdapterOptions,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  const url = `${baseOf(options)}/models`;
  const response = await options.fetch(url, {
    method: "GET",
    headers: { authorization: `Bearer ${key}` },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    // Thrown as the packages throw, so the shared mapper reads it; the body is read only for
    // its error code, and the message names no key and no address.
    throw new APICallError({
      message: `Listing the models was answered ${response.status}`,
      url,
      requestBodyValues: {},
      statusCode: response.status,
      responseHeaders: Object.fromEntries(response.headers.entries()),
      responseBody: await response.text().catch(() => ""),
    });
  }
  const page = (await response.json()) as { data?: ListedModel[] };
  const models = (page.data ?? [])
    .filter((m): m is ListedModel => typeof m?.id === "string")
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id));
  const suggested = openaiSuggestedModel(
    models.map((m) => m.id).filter((id) => !NOT_FOR_CHAT.test(id)),
  );
  return models.map((m) => ({
    id: m.id,
    name: m.id,
    ...(m.id === suggested ? { suggested: true } : {}),
    ...(NOT_FOR_CHAT.test(m.id) ? { chat: false as const } : {}),
  }));
}

/** An error's code and type, from an HTTP error body or a streamed error. */
function codesOf(body: string): { codes: string[]; status: number | undefined } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { codes: [], status: undefined };
  }
  const codes: string[] = [];
  let status: number | undefined;
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object" || depth > 4) return;
    const record = value as Record<string, unknown>;
    for (const field of ["code", "type"]) {
      if (typeof record[field] === "string") codes.push(record[field] as string);
    }
    if (status === undefined && typeof record.statusCode === "number") status = record.statusCode;
    for (const nested of ["error", "data", "response"]) visit(record[nested], depth + 1);
  };
  visit(parsed, 0);
  return { codes, status };
}

/**
 * OpenAI's codes the status does not tell. An account out of credit is a 429 with
 * `insufficient_quota`, which waiting does not fix. A streamed error has no status of its own,
 * so its code (or the status the package read from it) says its kind.
 */
export const openaiBodyCode: BodyCode = (status, body) => {
  const { codes, status: streamed } = codesOf(body);
  if (codes.includes("insufficient_quota")) return { kind: "rate_limited", cause: "out_of_credit" };
  if (status !== undefined) return undefined;
  if (codes.some((c) => c === "invalid_api_key" || c === "authentication_error"))
    return "key_refused";
  if (codes.some((c) => c === "rate_limit_exceeded" || c === "rate_limit_error"))
    return "rate_limited";
  if (codes.some((c) => c === "context_length_exceeded" || c === "invalid_request_error"))
    return "bad_request";
  if (streamed === 401 || streamed === 403) return "key_refused";
  if (streamed === 429) return "rate_limited";
  if (streamed !== undefined && streamed >= 400 && streamed < 500) return "bad_request";
  return undefined;
};

/** The reasoning effort for each thinking setting (#375). */
const EFFORT: Record<Thinking, "low" | "medium" | "high"> = {
  light: "low",
  standard: "medium",
  thorough: "high",
};

/**
 * The reasoning effort a model is asked for, as the spec's `reasoning` setting rather than the
 * package's `reasoningEffort`: the package sends it as `reasoning.effort` only to a model that
 * reasons, and moves it to the nearest effort the model takes (`gpt-5-pro` takes only `high`), so
 * no model is sent an effort it refuses. Its reasoning summaries stay off, as they were: the
 * package asks for them once an effort is set, and they are not shown.
 */
export const openaiThinking = (level: Thinking): ThinkingOptions => ({
  reasoning: EFFORT[level],
  providerOptions: { openai: { reasoningSummary: null } },
});

export const openaiDefinition: ModelAdapterDefinition = {
  id: "openai",
  metaKey: "openai",
  model: ({ key, model, fetch, baseURL }) =>
    createOpenAI({ apiKey: key, fetch, baseURL: baseURL ?? OPENAI_BASE_URL }).languageModel(model),
  providerOptions: { openai: { store: false } },
  thinking: openaiThinking,
  listModels,
  bodyCode: openaiBodyCode,
};

/** The OpenAI adapter, made with the control plane's guarded `fetch`. */
export const openaiAdapter = (options: AdapterOptions): ProviderAdapter =>
  modelAdapter(openaiDefinition, options);
