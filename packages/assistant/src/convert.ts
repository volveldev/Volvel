/**
 * The one conversion every adapter shares: the neutral conversation to the provider spec's
 * prompt, and the spec's stream parts to our events. A provider adapter is a model from its
 * provider package under this conversion; so is the scripted model, so tests and walks run the
 * code a provider runs.
 */
import type {
  JSONValue,
  LanguageModelV4,
  LanguageModelV4Message,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4ToolResultOutput,
  SharedV4ProviderMetadata,
  SharedV4ProviderOptions,
} from "@ai-sdk/provider";
import type {
  AdapterOptions,
  KeyCheck,
  ModelAdapterDefinition,
  ProviderAdapter,
  ThinkingOptions,
  TurnRequest,
} from "./adapter.js";
import type { Message, ProviderMeta, ReasoningPart, TextPart } from "./conversation.js";
import { type BodyCode, mapError, providerSaid, turnError } from "./errors.js";
import type { StopReason, TurnError, TurnEvent } from "./events.js";
import { type Log, prepareTools, type TranslateSchema, translateSchema } from "./schema.js";

type AssistantContent = Extract<LanguageModelV4Message, { role: "assistant" }>["content"];

/** A part's provider data as provider options, only when it is this provider's own. */
function own(meta: ProviderMeta | undefined, metaKey: string) {
  const mine = meta?.[metaKey];
  return mine ? { providerOptions: { [metaKey]: mine } } : {};
}

/**
 * `value` with every object's keys in one order, sorted. A conversation is stored as `jsonb`,
 * which keeps its own key order, so a tool call's input or a result read back is not the JSON
 * first sent. Anthropic binds a thinking block to the exact content before it, and refuses the
 * next turn when that differs ("bound to a different conversation"); a changed prefix also
 * spoils every provider's prompt cache. Sent in this order the first time and every time after,
 * the history is the same bytes.
 */
export function canonical(value: JSONValue): JSONValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  const object = value as Readonly<Record<string, JSONValue | undefined>>;
  const out: Record<string, JSONValue> = {};
  for (const key of Object.keys(object).sort()) {
    const one = object[key];
    if (one !== undefined) out[key] = canonical(one);
  }
  return out;
}

function resultOutput(content: JSONValue, isError: boolean): LanguageModelV4ToolResultOutput {
  if (typeof content === "string") {
    return isError ? { type: "error-text", value: content } : { type: "text", value: content };
  }
  const value = canonical(content);
  return isError ? { type: "error-json", value } : { type: "json", value };
}

/**
 * The conversation as the provider spec's prompt, for the provider whose data is filed under
 * `metaKey`. Another provider's data is left behind: its `meta` is not sent, and a reasoning
 * part with none of this provider's data is dropped, since it means nothing elsewhere. Text,
 * tool calls and results always go, so a conversation goes on when the tenant changes provider.
 *
 * With `onlyCurrentReasoning`, reasoning goes back only for the reply in progress (the steps
 * after the person's last message, which the provider needs to go on through its tool calls),
 * and an earlier reply's is left out. See `ModelAdapterDefinition.onlyCurrentReasoning`.
 */
export function toPrompt(
  system: string,
  messages: readonly Message[],
  metaKey: string,
  onlyCurrentReasoning = false,
): LanguageModelV4Prompt {
  const prompt: LanguageModelV4Prompt = [{ role: "system", content: system }];
  const lastAsked = onlyCurrentReasoning
    ? messages.findLastIndex(
        (message) => message.role === "user" && message.parts.some((p) => p.type === "text"),
      )
    : -1;
  for (const [at, message] of messages.entries()) {
    if (message.role === "user") {
      const content = message.parts.flatMap((p) =>
        p.type === "text" ? [{ type: "text" as const, text: p.text }] : [],
      );
      if (content.length > 0) prompt.push({ role: "user", content });
    } else if (message.role === "assistant") {
      const content: AssistantContent = [];
      for (const p of message.parts) {
        if (p.type === "text")
          content.push({ type: "text", text: p.text, ...own(p.meta, metaKey) });
        else if (p.type === "reasoning") {
          if (at < lastAsked) continue;
          const mine = own(p.meta, metaKey);
          if (mine.providerOptions) content.push({ type: "reasoning", text: p.text, ...mine });
        } else if (p.type === "tool_call") {
          content.push({
            type: "tool-call",
            toolCallId: p.id,
            toolName: p.name,
            input: canonical(p.input),
            ...own(p.meta, metaKey),
          });
        }
      }
      if (content.length > 0) prompt.push({ role: "assistant", content });
    } else {
      const content = message.parts.flatMap((p) =>
        p.type === "tool_result"
          ? [
              {
                type: "tool-result" as const,
                toolCallId: p.callId,
                toolName: p.name,
                output: resultOutput(p.content, p.isError),
              },
            ]
          : [],
      );
      if (content.length > 0) prompt.push({ role: "tool", content });
    }
  }
  return prompt;
}

/** How one provider's steps are taken, beyond its model. */
export interface StepSettings {
  metaKey: string;
  providerOptions?: SharedV4ProviderOptions | undefined;
  thinking?: ModelAdapterDefinition["thinking"] | undefined;
  translateSchema?: TranslateSchema | undefined;
  bodyCode?: BodyCode | undefined;
  stopOf?: ((raw: string | undefined) => StopReason | undefined) | undefined;
  onlyCurrentReasoning?: boolean | undefined;
  log?: Log | undefined;
}

/** Provider options with `more`'s merged in, provider by provider. */
export function withOptions(
  given: SharedV4ProviderOptions | undefined,
  more: SharedV4ProviderOptions | undefined,
): SharedV4ProviderOptions | undefined {
  if (!more) return given;
  const out: SharedV4ProviderOptions = { ...given };
  for (const [key, value] of Object.entries(more)) out[key] = { ...out[key], ...value };
  return out;
}

/** What a step carries for its thinking setting: nothing when the request names none. */
const thinkingOf = (request: TurnRequest, settings: StepSettings): ThinkingOptions =>
  request.thinking && settings.thinking ? settings.thinking(request.thinking, request.model) : {};

const metaOf = (...sources: (SharedV4ProviderMetadata | undefined)[]): ProviderMeta | undefined => {
  const out: ProviderMeta = {};
  for (const source of sources) {
    for (const [key, value] of Object.entries(source ?? {})) out[key] = { ...out[key], ...value };
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

function stopFor(
  unified: string,
  raw: string | undefined,
  sawToolCall: boolean,
  stopOf: StepSettings["stopOf"],
): StopReason {
  const told = stopOf?.(raw);
  if (told) return told;
  if (raw === "refusal") return "refusal";
  switch (unified) {
    case "tool-calls":
      return "tool";
    case "stop":
      return sawToolCall ? "tool" : "end";
    case "length":
      return "length";
    case "content-filter":
      return "refusal";
    default:
      return "error";
  }
}

const parseInput = (input: string): JSONValue => {
  if (input.trim() === "") return {};
  try {
    return JSON.parse(input) as JSONValue;
  } catch {
    return input;
  }
};

/**
 * One model step, as our events. No retries: the loop owns time. Aborting `signal` ends the step
 * at once with `canceled`, whatever the model is doing, and the model's request is aborted with it.
 */
export async function* streamTurn(
  model: LanguageModelV4,
  request: TurnRequest,
  signal: AbortSignal,
  settings: StepSettings,
): AsyncGenerator<TurnEvent> {
  const { bodyCode } = settings;
  if (signal.aborted) {
    yield { type: "stop", reason: "error", error: turnError("canceled") };
    return;
  }
  const { tools } = prepareTools(
    request.tools,
    settings.translateSchema ?? translateSchema,
    settings.log,
  );
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  let reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart> | undefined;
  let answered = false;
  /**
   * The error the step ends with, in the person's words; what the provider said goes to the log
   * (#357), since those words cannot say why a request was refused.
   */
  const failed = (error: unknown, after: boolean): TurnError => {
    const mapped = mapError(error, signal, { bodyCode, answered: after });
    const said = mapped.kind === "canceled" ? undefined : providerSaid(error, request.key, after);
    if (said) settings.log?.("The provider answered with an error", { kind: mapped.kind, ...said });
    return mapped;
  };
  const texts = new Map<string, { text: string; meta?: ProviderMeta | undefined }>();
  const reasonings = new Map<string, { text: string; meta?: ProviderMeta | undefined }>();
  let sawToolCall = false;
  const whole = (
    type: "text" | "reasoning",
    held: { text: string; meta?: ProviderMeta | undefined },
  ): TurnEvent => {
    const part: TextPart | ReasoningPart = {
      type,
      text: held.text,
      ...(held.meta ? { meta: held.meta } : {}),
    };
    return { type: "part", part };
  };
  const thinking = thinkingOf(request, settings);
  const providerOptions = withOptions(settings.providerOptions, thinking.providerOptions);
  try {
    const result = await Promise.race([
      model.doStream({
        prompt: toPrompt(
          request.system,
          request.messages,
          settings.metaKey,
          settings.onlyCurrentReasoning,
        ),
        tools: tools.map((t) => ({
          type: "function" as const,
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
        maxOutputTokens: request.maxOutputTokens,
        ...(providerOptions ? { providerOptions } : {}),
        ...(thinking.reasoning ? { reasoning: thinking.reasoning } : {}),
        abortSignal: signal,
      }),
      aborted,
    ]);
    answered = true;
    reader = result.stream.getReader();
    for (;;) {
      const { done, value: part } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      switch (part.type) {
        case "text-start":
          texts.set(part.id, { text: "", meta: metaOf(part.providerMetadata) });
          break;
        case "text-delta": {
          const held = texts.get(part.id) ?? { text: "" };
          held.text += part.delta;
          held.meta = metaOf(held.meta, part.providerMetadata);
          texts.set(part.id, held);
          if (part.delta) yield { type: "text", delta: part.delta };
          break;
        }
        case "text-end": {
          const held = texts.get(part.id);
          texts.delete(part.id);
          if (held)
            yield whole("text", { ...held, meta: metaOf(held.meta, part.providerMetadata) });
          break;
        }
        case "reasoning-start":
          reasonings.set(part.id, { text: "", meta: metaOf(part.providerMetadata) });
          break;
        case "reasoning-delta": {
          // Some providers send a signature on a delta with no text.
          const held = reasonings.get(part.id) ?? { text: "" };
          held.text += part.delta;
          held.meta = metaOf(held.meta, part.providerMetadata);
          reasonings.set(part.id, held);
          break;
        }
        case "reasoning-end": {
          const held = reasonings.get(part.id);
          reasonings.delete(part.id);
          if (held) {
            yield whole("reasoning", { ...held, meta: metaOf(held.meta, part.providerMetadata) });
          }
          break;
        }
        case "tool-call": {
          if (part.providerExecuted) break;
          sawToolCall = true;
          const meta = metaOf(part.providerMetadata);
          yield {
            type: "tool_call",
            call: {
              type: "tool_call",
              id: part.toolCallId,
              name: part.toolName,
              input: parseInput(part.input),
              ...(meta ? { meta } : {}),
            },
          };
          break;
        }
        case "error":
          yield {
            type: "stop",
            reason: "error",
            error: failed(part.error, true),
          };
          return;
        case "finish": {
          // A part the stream never closed is still kept.
          for (const held of reasonings.values()) yield whole("reasoning", held);
          for (const held of texts.values()) yield whole("text", held);
          reasonings.clear();
          texts.clear();
          const { inputTokens, outputTokens } = part.usage;
          yield {
            type: "usage",
            input: inputTokens.total ?? 0,
            output: outputTokens.total ?? 0,
            ...(inputTokens.cacheRead !== undefined ? { cached: inputTokens.cacheRead } : {}),
          };
          const { unified, raw } = part.finishReason;
          const reason = stopFor(unified, raw, sawToolCall, settings.stopOf);
          yield {
            type: "stop",
            reason,
            ...(raw ? { raw } : {}),
            ...(reason === "error" ? { error: turnError("provider_down") } : {}),
          };
          return;
        }
        default:
          break;
      }
    }
    // The stream closed without saying how the step ended.
    yield {
      type: "stop",
      reason: "error",
      error: signal.aborted ? turnError("canceled") : turnError("provider_down"),
    };
  } catch (error) {
    yield { type: "stop", reason: "error", error: failed(error, answered) };
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader?.cancel().catch(() => {});
  }
}

/** The default key check: a key that can list the models works. */
async function checkByListing(
  list: () => Promise<unknown>,
  signal: AbortSignal | undefined,
  bodyCode: BodyCode | undefined,
): Promise<KeyCheck> {
  try {
    await list();
    return { status: "ok" };
  } catch (error) {
    const mapped = mapError(error, signal, { bodyCode });
    return {
      status: mapped.kind === "key_refused" ? "refused" : "unreachable",
      words: mapped.words,
    };
  }
}

/**
 * `log`, saying what a tool's schema lost once for each tool and not at every step: the same
 * tools go with every step of a reply. Every other line goes through each time.
 */
export function oncePerTool(log: Log | undefined): Log | undefined {
  if (!log) return undefined;
  const told = new Set<string>();
  return (message, details) => {
    if (typeof details.tool === "string") {
      const one = `${message}\u0000${details.tool}`;
      if (told.has(one)) return;
      told.add(one);
    }
    log(message, details);
  };
}

/**
 * A provider's adapter, from its definition and the options every adapter is made with. The
 * control plane makes one for each reply, so a tool's lost keywords are logged once a reply.
 */
export function modelAdapter(
  definition: ModelAdapterDefinition,
  options: AdapterOptions,
): ProviderAdapter {
  const translate = definition.translateSchema ?? translateSchema;
  const told = oncePerTool(options.log);
  return {
    id: definition.id,
    metaKey: definition.metaKey,
    ...(definition.onlyCurrentReasoning ? { onlyCurrentReasoning: true } : {}),
    translateSchema: translate,
    listModels: (key, signal) => definition.listModels(key, options, signal),
    checkKey: (key, signal) =>
      definition.checkKey
        ? definition.checkKey(key, options, signal)
        : checkByListing(
            () => definition.listModels(key, options, signal),
            signal,
            definition.bodyCode,
          ),
    stream: (request, signal) =>
      streamTurn(
        definition.model({ ...options, key: request.key, model: request.model }),
        request,
        signal,
        {
          metaKey: definition.metaKey,
          providerOptions: definition.providerOptions,
          thinking: definition.thinking,
          translateSchema: translate,
          bodyCode: definition.bodyCode,
          stopOf: definition.stopOf,
          onlyCurrentReasoning: definition.onlyCurrentReasoning,
          log: told,
        },
      ),
  };
}
