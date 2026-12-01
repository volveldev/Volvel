/**
 * A sketch of #256's adapter contract written over the AI SDK's provider packages
 * (`@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`), without the `ai` package: no
 * `streamText`, no agent, no gateway. The loop stays ours; each adapter call is one model step,
 * `model.doStream()`, and its parts become our events.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  type JSONObject,
  type LanguageModelV4,
  type LanguageModelV4Message,
  type LanguageModelV4Prompt,
  type SharedV4ProviderOptions,
} from "@ai-sdk/provider";
import type { FetchFunction } from "@ai-sdk/provider-utils";

// ---- The neutral conversation format (#256), as it would be stored (#261) -------------------

/** What a provider asks to be sent back unchanged on the next turn: thinking signatures,
 * encrypted reasoning, Gemini's thought signatures. Opaque to us, keyed by the provider. */
export type ProviderMeta = Record<string, JSONObject>;

export type Part =
  | { type: "text"; text: string; meta?: ProviderMeta }
  /** Reasoning the provider returned. Never shown to the person; kept only to be sent back. */
  | { type: "reasoning"; text: string; meta?: ProviderMeta }
  | { type: "tool_call"; id: string; name: string; input: unknown; meta?: ProviderMeta }
  | { type: "tool_result"; callId: string; name: string; content: unknown; isError: boolean };

export interface Message {
  role: "user" | "assistant" | "tool";
  parts: Part[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type ProviderId = "anthropic" | "openai" | "gemini" | "openai-compatible";

/** The key a provider package files its metadata under. */
const META_KEY: Record<ProviderId, string> = {
  anthropic: "anthropic",
  openai: "openai",
  gemini: "google",
  "openai-compatible": "compatible",
};

export interface ModelSettings {
  provider: ProviderId;
  key: string;
  model: string;
  /** Fixed per provider at launch; a setting, never a constant, so a custom provider fits later. */
  baseURL?: string;
  fetch: FetchFunction;
}

export function modelFor(s: ModelSettings): LanguageModelV4 {
  const common = { apiKey: s.key, fetch: s.fetch, ...(s.baseURL ? { baseURL: s.baseURL } : {}) };
  switch (s.provider) {
    case "anthropic":
      return createAnthropic(common).languageModel(s.model);
    case "openai":
      // `languageModel` is the Responses API in this version (#258).
      return createOpenAI(common).languageModel(s.model);
    case "gemini":
      return createGoogleGenerativeAI(common).languageModel(s.model);
    case "openai-compatible":
      return createOpenAICompatible({
        name: "compatible",
        apiKey: s.key,
        fetch: s.fetch,
        baseURL: s.baseURL ?? "",
      }).languageModel(s.model);
  }
}

/** Provider options each request carries: our state stays ours (no storage at OpenAI). */
function optionsFor(provider: ProviderId): SharedV4ProviderOptions {
  switch (provider) {
    case "anthropic":
      return { anthropic: { thinking: { type: "adaptive" } } };
    case "openai":
      return { openai: { store: false } };
    default:
      return {};
  }
}

/** Keeps a part's metadata only for the provider that wrote it (#256: never sent to another). */
function own(meta: ProviderMeta | undefined, provider: ProviderId) {
  const key = META_KEY[provider];
  const mine = meta?.[key];
  return mine ? { providerOptions: { [key]: mine } } : {};
}

export function toPrompt(system: string, messages: Message[], provider: ProviderId): LanguageModelV4Prompt {
  const prompt: LanguageModelV4Message[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") {
      prompt.push({
        role: "user",
        content: m.parts.flatMap((p) => (p.type === "text" ? [{ type: "text" as const, text: p.text }] : [])),
      });
    } else if (m.role === "assistant") {
      const content: Extract<LanguageModelV4Message, { role: "assistant" }>["content"] = [];
      for (const p of m.parts) {
        if (p.type === "text") content.push({ type: "text", text: p.text, ...own(p.meta, provider) });
        else if (p.type === "reasoning") {
          // Reasoning from another provider is dropped, not translated: it means nothing elsewhere.
          const mine = own(p.meta, provider);
          if ("providerOptions" in mine) content.push({ type: "reasoning", text: p.text, ...mine });
        } else if (p.type === "tool_call")
          content.push({ type: "tool-call", toolCallId: p.id, toolName: p.name, input: p.input, ...own(p.meta, provider) });
      }
      prompt.push({ role: "assistant", content });
    } else {
      prompt.push({
        role: "tool",
        content: m.parts.flatMap((p) =>
          p.type === "tool_result"
            ? [
                {
                  type: "tool-result" as const,
                  toolCallId: p.callId,
                  toolName: p.name,
                  output: p.isError
                    ? { type: "error-json" as const, value: p.content as JSONObject }
                    : { type: "json" as const, value: p.content as JSONObject },
                },
              ]
            : [],
        ),
      });
    }
  }
  return prompt;
}

// ---- Events the loop consumes (#256 item 4) ---------------------------------------------------

export type StopReason = "end" | "tool" | "length" | "refusal" | "error";
export type ErrorKind = "key_refused" | "rate_limited" | "provider_down" | "bad_request" | "unreachable" | "canceled";

export type TurnEvent =
  | { type: "text"; delta: string }
  | { type: "part"; part: Part } // a whole part to store: text, reasoning or a tool call
  | { type: "usage"; input: number; output: number; cached: number }
  | { type: "stop"; reason: StopReason; raw?: string; error?: { kind: ErrorKind; status?: number; retryAfter?: number } };

function metaOf(m: SharedV4ProviderOptions | undefined): ProviderMeta | undefined {
  return m && Object.keys(m).length > 0 ? (m as ProviderMeta) : undefined;
}

export function errorKind(error: unknown, signal: AbortSignal): { kind: ErrorKind; status?: number; retryAfter?: number } {
  if (signal.aborted) return { kind: "canceled" };
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    const after = Number(error.responseHeaders?.["retry-after"]);
    const retryAfter = Number.isFinite(after) ? { retryAfter: after } : {};
    if (status === 401 || status === 403) return { kind: "key_refused", status };
    if (status === 429) return { kind: "rate_limited", status, ...retryAfter };
    if (status !== undefined && status >= 500) return { kind: "provider_down", status, ...retryAfter };
    if (status !== undefined) return { kind: "bad_request", status };
  }
  // The guard's refusal, a lookup failure, a reset: nothing reached the provider.
  return { kind: "unreachable" };
}

export interface TurnRequest {
  settings: ModelSettings;
  /** The scripted model for tests, e2e and walks: the same conversion code runs, with no key. */
  model?: LanguageModelV4;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxOutputTokens: number;
}

/** One model step, as our events. No retries here: the loop owns time. */
export async function* streamTurn(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
  const { provider } = req.settings;
  const model = req.model ?? modelFor(req.settings);
  const texts = new Map<string, { text: string; meta?: ProviderMeta }>();
  const reasonings = new Map<string, { text: string; meta?: ProviderMeta }>();
  let sawToolCall = false;
  try {
    const { stream } = await model.doStream({
      prompt: toPrompt(req.system, req.messages, provider),
      tools: req.tools.map((t) => ({ type: "function", name: t.name, description: t.description, inputSchema: t.inputSchema })),
      maxOutputTokens: req.maxOutputTokens,
      providerOptions: optionsFor(provider),
      abortSignal: signal,
    });
    for await (const part of stream) {
      switch (part.type) {
        case "text-start":
          texts.set(part.id, { text: "", ...(part.providerMetadata ? { meta: part.providerMetadata as ProviderMeta } : {}) });
          break;
        case "text-delta": {
          const t = texts.get(part.id);
          if (t) t.text += part.delta;
          yield { type: "text", delta: part.delta };
          break;
        }
        case "text-end": {
          const t = texts.get(part.id);
          const meta = metaOf({ ...t?.meta, ...part.providerMetadata });
          if (t) yield { type: "part", part: { type: "text", text: t.text, ...(meta ? { meta } : {}) } };
          break;
        }
        case "reasoning-start":
          reasonings.set(part.id, { text: "", ...(part.providerMetadata ? { meta: part.providerMetadata as ProviderMeta } : {}) });
          break;
        case "reasoning-delta": {
          const r = reasonings.get(part.id);
          if (r) {
            r.text += part.delta;
            // A signature arrives on a delta with no text in some providers' streams.
            if (part.providerMetadata) r.meta = { ...r.meta, ...(part.providerMetadata as ProviderMeta) };
          }
          break;
        }
        case "reasoning-end": {
          const r = reasonings.get(part.id);
          const meta = metaOf({ ...r?.meta, ...part.providerMetadata });
          if (r) yield { type: "part", part: { type: "reasoning", text: r.text, ...(meta ? { meta } : {}) } };
          break;
        }
        case "tool-call": {
          sawToolCall = true;
          let input: unknown;
          try {
            input = JSON.parse(part.input || "{}");
          } catch {
            input = { __unparsed: part.input };
          }
          const meta = metaOf(part.providerMetadata);
          yield { type: "part", part: { type: "tool_call", id: part.toolCallId, name: part.toolName, input, ...(meta ? { meta } : {}) } };
          break;
        }
        case "error":
          yield { type: "stop", reason: "error", error: errorKind(part.error, signal) };
          return;
        case "finish": {
          const u = part.usage;
          yield {
            type: "usage",
            input: u.inputTokens.total ?? 0,
            output: u.outputTokens.total ?? 0,
            cached: u.inputTokens.cacheRead ?? 0,
          };
          const unified = part.finishReason.unified;
          const reason: StopReason =
            unified === "tool-calls" || (sawToolCall && unified === "stop")
              ? "tool"
              : unified === "stop"
                ? "end"
                : unified === "length"
                  ? "length"
                  : unified === "content-filter"
                    ? "refusal"
                    : "error";
          yield { type: "stop", reason, ...(part.finishReason.raw ? { raw: part.finishReason.raw } : {}) };
          return;
        }
        default:
          break;
      }
    }
    yield { type: "stop", reason: "error", error: errorKind(new Error("The stream ended early"), signal) };
  } catch (error) {
    yield { type: "stop", reason: "error", error: errorKind(error, signal) };
  }
}

/** Live model lists are not in the provider packages: one small GET each, through the guard. */
export async function listModels(s: ModelSettings, signal: AbortSignal): Promise<{ id: string; name: string }[]> {
  const get = async (url: string, headers: Record<string, string>) => {
    const response = await s.fetch(url, { headers, signal });
    if (!response.ok) throw new APICallError({ message: `models ${response.status}`, url, requestBodyValues: {}, statusCode: response.status });
    return (await response.json()) as Record<string, unknown>;
  };
  const out: { id: string; name: string }[] = [];
  if (s.provider === "anthropic") {
    let after: string | undefined;
    for (;;) {
      const page = (await get(`${s.baseURL ?? "https://api.anthropic.com/v1"}/models?limit=100${after ? `&after_id=${after}` : ""}`, {
        "x-api-key": s.key,
        "anthropic-version": "2023-06-01",
      })) as { data: { id: string; display_name: string }[]; has_more: boolean; last_id: string };
      out.push(...page.data.map((m) => ({ id: m.id, name: m.display_name })));
      if (!page.has_more) return out;
      after = page.last_id;
    }
  }
  if (s.provider === "openai" || s.provider === "openai-compatible") {
    const page = (await get(`${s.baseURL ?? "https://api.openai.com/v1"}/models`, { authorization: `Bearer ${s.key}` })) as {
      data: { id: string }[];
    };
    return page.data.map((m) => ({ id: m.id, name: m.id }));
  }
  let token: string | undefined;
  for (;;) {
    const page = (await get(
      `${s.baseURL ?? "https://generativelanguage.googleapis.com/v1beta"}/models?pageSize=100${token ? `&pageToken=${token}` : ""}`,
      { "x-goog-api-key": s.key },
    )) as { models: { name: string; displayName: string; supportedGenerationMethods: string[] }[]; nextPageToken?: string };
    out.push(
      ...page.models
        .filter((m) => m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => ({ id: m.name.replace(/^models\//, ""), name: m.displayName })),
    );
    if (!page.nextPageToken) return out;
    token = page.nextPageToken;
  }
}
