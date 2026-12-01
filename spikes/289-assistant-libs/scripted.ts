/**
 * #256's scripted adapter as a `LanguageModelV4`: it plays a script of steps, each a list of
 * stream parts, chosen by the conversation so far. Because it sits below `streamTurn`, tests and
 * walks run the same conversion and event code a real provider does, with no key and no network.
 */
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";

export type Step = { when?: string; parts: LanguageModelV4StreamPart[]; delayMs?: number };

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };

export const say = (text: string): LanguageModelV4StreamPart[] => [
  { type: "text-start", id: "t" },
  ...text.split(" ").map((w, i) => ({ type: "text-delta" as const, id: "t", delta: (i ? " " : "") + w })),
  { type: "text-end", id: "t" },
  { type: "finish", usage, finishReason: { unified: "stop", raw: "end" } },
];

export const call = (id: string, name: string, input: unknown): LanguageModelV4StreamPart[] => [
  { type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) },
  { type: "finish", usage, finishReason: { unified: "tool-calls", raw: "tool" } },
];

export function scripted(steps: Step[]): LanguageModelV4 {
  let next = 0;
  return {
    specificationVersion: "v4",
    provider: "scripted",
    modelId: "scripted-1",
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error("The scripted model only streams")),
    async doStream(options: LanguageModelV4CallOptions) {
      const last = JSON.stringify(options.prompt.at(-1));
      const step = steps.find((s, i) => i >= next && (!s.when || last.includes(s.when))) ?? steps[steps.length - 1]!;
      next = steps.indexOf(step) + 1;
      const signal = options.abortSignal;
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          for (const part of step.parts) {
            if (signal?.aborted) return controller.error(signal.reason);
            if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
            controller.enqueue(part);
          }
          controller.close();
        },
      });
      return { stream };
    },
  };
}
