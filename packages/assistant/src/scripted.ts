/**
 * The scripted adapter: a `LanguageModelV4` that plays a script, under the same conversion a
 * provider runs. Unit tests, the e2e suite and the Fernhill walks run the whole assistant with it,
 * with no key and no network, and CI never spends a tenant's money.
 *
 * A script is JSON: a list of turns, each a list of events. Which turn answers a step is decided
 * from the conversation alone, so one adapter can serve many conversations at once:
 * - a turn with `when: "contains"` answers when the last message the person wrote contains its
 *   `text` (ignoring case). The turns with the same `text` are the steps of that reply, in order:
 *   the first answers the message, the second answers after the first's tool results, and so on;
 * - otherwise the turns without `when` are played in order through the conversation: the first
 *   answers the first step, the second the next step, whoever asked.
 *
 * A string `{{tool_name.path}}` in a tool call's input is what that tool last returned in the
 * conversation, at that path (`resolveInput`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APICallError,
  type JSONObject,
  type JSONValue,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4FinishReason,
  type LanguageModelV4Prompt,
  type LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import type { AdapterOptions, KeyCheck, ModelInfo, ProviderAdapter, Thinking } from "./adapter.js";
import { isContextText } from "./conversation.js";
import { modelAdapter } from "./convert.js";
import { ERROR_KINDS, type ErrorKind } from "./events.js";

export type ScriptEvent =
  /** Streamed a word at a time. `meta` is the scripted provider's own data on the part. */
  | { type: "text"; text: string; meta?: JSONObject }
  | { type: "reasoning"; text: string; meta?: JSONObject }
  | { type: "tool_call"; id?: string; name: string; input?: JSONValue; meta?: JSONObject }
  | { type: "usage"; input: number; output: number; cached?: number }
  /** How the step ends. Without it, a step with tool calls ends with `tool`, any other with `end`. */
  | { type: "stop"; reason: "end" | "tool" | "length" | "refusal" }
  /** Ends the step as a provider would fail: before anything is streamed, or partway. */
  | { type: "error"; kind: ErrorKind; status?: number; retryAfter?: number }
  | { type: "wait"; ms: number };

export interface ScriptTurn {
  when?: "contains";
  text?: string;
  /** A pause before each streamed piece, to test Stop and reconnecting. */
  delayMs?: number;
  events: ScriptEvent[];
}

export interface Script {
  turns: ScriptTurn[];
}

/** The scripted provider's key for its data in `meta`. */
export const SCRIPTED_META_KEY = "scripted";

/** The one key the scripted adapter accepts. */
export const SCRIPTED_KEY = "scripted-ok";

/**
 * The models the scripted provider lists, as a real provider's list is: not with the suggested one
 * first, and with one that cannot chat, which the picker leaves out (#355).
 */
export const SCRIPTED_MODELS: ModelInfo[] = [
  { id: "scripted-thorough", name: "Scripted, thorough" },
  { id: "scripted-voice", name: "Scripted, voice", chat: false },
  { id: "scripted-quick", name: "Scripted, quick", suggested: true },
];

/** What a step is answered with when the script has no turn for it. */
const NO_TURN: ScriptTurn = {
  events: [{ type: "text", text: "The script has no turn for this message." }],
};

const STATUS: Partial<Record<ErrorKind, number>> = {
  key_refused: 401,
  rate_limited: 429,
  provider_down: 503,
  bad_request: 400,
};

const FINISH: Record<"end" | "tool" | "length" | "refusal", LanguageModelV4FinishReason> = {
  end: { unified: "stop", raw: "end_turn" },
  tool: { unified: "tool-calls", raw: "tool_use" },
  length: { unified: "length", raw: "max_tokens" },
  refusal: { unified: "content-filter", raw: "refusal" },
};

const textOf = (message: LanguageModelV4Prompt[number] | undefined) =>
  message && message.role === "user"
    ? message.content
        .flatMap((p) => (p.type === "text" && !isContextText(p.text) ? [p.text] : []))
        .join("\n")
    : "";

/** The turn that answers this step of the conversation, and the step's number. */
export function turnFor(script: Script, prompt: LanguageModelV4Prompt): [ScriptTurn, number] {
  const steps = prompt.filter((m) => m.role === "assistant").length;
  let lastUser = -1;
  prompt.forEach((m, i) => {
    if (m.role === "user") lastUser = i;
  });
  const said = textOf(prompt[lastUser]).toLowerCase();
  const sinceSaid = prompt.slice(lastUser + 1).filter((m) => m.role === "assistant").length;
  const matched = script.turns.find(
    (t) => t.when === "contains" && t.text && said.includes(t.text.toLowerCase()),
  );
  if (matched) {
    const sequence = script.turns.filter((t) => t.when === "contains" && t.text === matched.text);
    return [sequence[sinceSaid] ?? NO_TURN, steps];
  }
  const ordered = script.turns.filter((t) => t.when === undefined);
  return [ordered[steps] ?? NO_TURN, steps];
}

/** `{{tool_name.path.to.value}}`: a value an earlier tool of the conversation returned. */
const REFERENCE = /^\{\{([A-Za-z0-9_-]+)((?:\.[^.{}]+)*)\}\}$/;

/** What each tool last returned in the conversation, by the tool's name. */
function resultsIn(prompt: LanguageModelV4Prompt): Map<string, unknown> {
  const results = new Map<string, unknown>();
  for (const message of prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type !== "tool-result") continue;
      const output = part.output as { type: string; value?: unknown };
      let value = output.value;
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
        } catch {
          // Text that is not JSON is the value itself.
        }
      }
      results.set(part.toolName, value);
    }
  }
  return results;
}

/**
 * A tool call's input with each `{{tool_name.path}}` string replaced by what that tool last
 * returned at that path (`rows.0.id`), so a script can act on what it read: start a flow for the
 * row it found, or approve the run it started. A reference that finds nothing is left as written.
 */
export function resolveInput(input: JSONValue, prompt: LanguageModelV4Prompt): JSONValue {
  const results = resultsIn(prompt);
  const resolve = (value: JSONValue): JSONValue => {
    if (typeof value === "string") {
      const found = REFERENCE.exec(value);
      if (!found || !results.has(found[1] as string)) return value;
      let at: unknown = results.get(found[1] as string);
      for (const key of (found[2] ?? "").split(".").slice(1)) {
        if (at === null || typeof at !== "object") return value;
        at = (at as Record<string, unknown>)[key];
      }
      return at === undefined ? value : (at as JSONValue);
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, one]) => [key, resolve(one as JSONValue)]),
      );
    }
    return value;
  };
  return resolve(input);
}

function failure(event: Extract<ScriptEvent, { type: "error" }>): Error {
  if (event.kind === "canceled") {
    return new DOMException("The script canceled the step", "AbortError");
  }
  if (event.kind === "unreachable") return new TypeError("fetch failed");
  const status = event.status ?? STATUS[event.kind] ?? 500;
  return new APICallError({
    message: `The script failed the step with ${status}`,
    url: "scripted:",
    requestBodyValues: {},
    statusCode: status,
    responseHeaders:
      event.retryAfter !== undefined ? { "retry-after": String(event.retryAfter) } : {},
    responseBody: JSON.stringify({ error: { type: event.kind } }),
  });
}

const sleep = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

const withMeta = (meta: JSONObject | undefined) =>
  meta ? { providerMetadata: { [SCRIPTED_META_KEY]: meta } } : {};

export interface ScriptedModelOptions {
  /** Called with what each step was asked, so a test can see what was sent back. */
  onCall?: (options: LanguageModelV4CallOptions) => void;
}

/** A model of the provider spec that plays `script`. */
export function scriptedModel(script: Script, options: ScriptedModelOptions = {}): LanguageModelV4 {
  return {
    specificationVersion: "v4",
    provider: "scripted",
    modelId: "scripted",
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error("The scripted model only streams")),
    async doStream(call) {
      options.onCall?.(call);
      const signal = call.abortSignal;
      if (signal?.aborted) throw signal.reason;
      const [turn, step] = turnFor(script, call.prompt);
      const first = turn.events[0];
      if (first?.type === "error") throw failure(first);
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          let closed = false;
          const abort = () => {
            if (closed) return;
            closed = true;
            controller.error(signal?.reason);
          };
          signal?.addEventListener("abort", abort, { once: true });
          const put = (part: LanguageModelV4StreamPart) => {
            if (!closed) controller.enqueue(part);
          };
          const play = async () => {
            put({ type: "stream-start", warnings: [] });
            let usage = { input: 10, output: 0, cached: undefined as number | undefined };
            let stop: keyof typeof FINISH | undefined;
            let calls = 0;
            for (const [i, event] of turn.events.entries()) {
              if (closed) return;
              const id = `s${step}_${i}`;
              switch (event.type) {
                case "text": {
                  put({ type: "text-start", id, ...withMeta(event.meta) });
                  for (const word of event.text.split(/(?<= )/)) {
                    await sleep(turn.delayMs ?? 0, signal);
                    put({ type: "text-delta", id, delta: word });
                    usage.output += 1;
                  }
                  put({ type: "text-end", id });
                  break;
                }
                case "reasoning":
                  put({ type: "reasoning-start", id });
                  await sleep(turn.delayMs ?? 0, signal);
                  put({ type: "reasoning-delta", id, delta: event.text });
                  put({ type: "reasoning-end", id, ...withMeta(event.meta) });
                  break;
                case "tool_call":
                  await sleep(turn.delayMs ?? 0, signal);
                  calls += 1;
                  put({
                    type: "tool-call",
                    toolCallId: event.id ?? `call_${id}`,
                    toolName: event.name,
                    input: JSON.stringify(resolveInput(event.input ?? {}, call.prompt)),
                    ...withMeta(event.meta),
                  });
                  break;
                case "usage":
                  usage = { input: event.input, output: event.output, cached: event.cached };
                  break;
                case "stop":
                  stop = event.reason;
                  break;
                case "wait":
                  await sleep(event.ms, signal);
                  break;
                case "error":
                  put({ type: "error", error: failure(event) });
                  closed = true;
                  signal?.removeEventListener("abort", abort);
                  controller.close();
                  return;
              }
            }
            if (closed) return;
            put({
              type: "finish",
              usage: {
                inputTokens: {
                  total: usage.input,
                  noCache: usage.input - (usage.cached ?? 0),
                  cacheRead: usage.cached,
                  cacheWrite: undefined,
                },
                outputTokens: { total: usage.output, text: usage.output, reasoning: undefined },
              },
              finishReason: FINISH[stop ?? (calls > 0 ? "tool" : "end")],
            });
            closed = true;
            signal?.removeEventListener("abort", abort);
            controller.close();
          };
          void play();
        },
      });
      return { stream };
    },
  };
}

export interface ScriptedAdapterOptions extends Partial<AdapterOptions>, ScriptedModelOptions {
  script: Script;
}

/**
 * The scripted adapter. Its `listModels` answers `SCRIPTED_MODELS`; its `checkKey` accepts
 * `scripted-ok` and refuses any other key. It makes no network call: aborting a step aborts the
 * signal its model was given, where a provider's model aborts its `fetch`.
 */
const SCRIPTED_REASONING: Record<Thinking, "low" | "medium" | "high"> = {
  light: "low",
  standard: "medium",
  thorough: "high",
};

export function scriptedAdapter(options: ScriptedAdapterOptions): ProviderAdapter {
  const model = scriptedModel(options.script, options);
  return modelAdapter(
    {
      id: "scripted",
      metaKey: SCRIPTED_META_KEY,
      model: () => model,
      // The setting as the spec's own, so a test sees which one a step was sent with.
      thinking: (level) => ({ reasoning: SCRIPTED_REASONING[level] }),
      listModels: async () => SCRIPTED_MODELS.map((m) => ({ ...m })),
      checkKey: async (key): Promise<KeyCheck> =>
        key === SCRIPTED_KEY
          ? { status: "ok" }
          : {
              status: "refused",
              words: `The scripted provider takes only the key ${SCRIPTED_KEY}.`,
            },
    },
    {
      fetch:
        options.fetch ?? (() => Promise.reject(new Error("The scripted adapter has no network"))),
      ...(options.baseURL !== undefined ? { baseURL: options.baseURL } : {}),
      ...(options.log ? { log: options.log } : {}),
    },
  );
}

const EVENT_TYPES = ["text", "reasoning", "tool_call", "usage", "stop", "error", "wait"];

/** What is wrong with a script, as sentences; empty when nothing is. */
export function scriptProblems(script: unknown): string[] {
  const problems: string[] = [];
  const turns = (script as { turns?: unknown } | null)?.turns;
  if (!Array.isArray(turns)) return ["A script is an object with a list of `turns`."];
  turns.forEach((turn: Partial<ScriptTurn>, t) => {
    const at = `Turn ${t + 1}`;
    if (turn.when !== undefined && turn.when !== "contains") {
      problems.push(`${at}: \`when\` can only be "contains".`);
    }
    if (turn.when === "contains" && (typeof turn.text !== "string" || turn.text === "")) {
      problems.push(`${at}: \`when: "contains"\` needs the \`text\` to look for.`);
    }
    if (!Array.isArray(turn.events)) {
      problems.push(`${at}: \`events\` must be a list.`);
      return;
    }
    turn.events.forEach((event: Partial<ScriptEvent>, e) => {
      const where = `${at}, event ${e + 1}`;
      if (!EVENT_TYPES.includes(String(event?.type))) {
        problems.push(`${where}: \`type\` must be one of ${EVENT_TYPES.join(", ")}.`);
      } else if (event.type === "error" && !ERROR_KINDS.includes(event.kind as ErrorKind)) {
        problems.push(`${where}: \`kind\` must be one of ${ERROR_KINDS.join(", ")}.`);
      } else if (event.type === "tool_call" && typeof event.name !== "string") {
        problems.push(`${where}: a tool call needs a \`name\`.`);
      } else if (
        (event.type === "text" || event.type === "reasoning") &&
        typeof event.text !== "string"
      ) {
        problems.push(`${where}: needs its \`text\`.`);
      }
    });
  });
  return problems;
}

/**
 * The scripts of a folder, as one script: every `.json` file in it, in the order of their names,
 * their turns one after another. A file that is not a script stops it, with what is wrong.
 */
export function loadScripts(dir: string): Script {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const turns: ScriptTurn[] = [];
  for (const name of files) {
    let script: unknown;
    try {
      script = JSON.parse(readFileSync(join(dir, name), "utf8"));
    } catch (error) {
      throw new Error(`${name} is not JSON: ${(error as Error).message}`);
    }
    const problems = scriptProblems(script);
    if (problems.length > 0) throw new Error(`${name} is not a script. ${problems.join(" ")}`);
    turns.push(...(script as Script).turns);
  }
  return { turns };
}
