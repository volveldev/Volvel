import type { ReasoningPart, TextPart, ToolCallPart } from "./conversation.js";

/**
 * Why a step ended:
 * - `end`: the reply is done;
 * - `tool`: it wants the tool calls of this step run;
 * - `length`: it hit the reply's token limit;
 * - `refusal`: the provider declined to answer;
 * - `error`: see the error's kind.
 */
export type StopReason = "end" | "tool" | "length" | "refusal" | "error";

/** What went wrong, in kinds the loop and the words can act on. */
export type ErrorKind =
  | "key_refused"
  | "rate_limited"
  | "provider_down"
  | "bad_request"
  | "unreachable"
  | "canceled";

export const ERROR_KINDS: readonly ErrorKind[] = [
  "key_refused",
  "rate_limited",
  "provider_down",
  "bad_request",
  "unreachable",
  "canceled",
];

/**
 * What changes an error's words beyond its kind: `out_of_credit` is a provider account with no
 * credit left (OpenAI's `insufficient_quota`), which waiting does not fix.
 */
export type ErrorCause = "out_of_credit";

export interface TurnError {
  kind: ErrorKind;
  /** Set when the words differ from the kind's own. */
  cause?: ErrorCause;
  /** The provider's HTTP status, when it answered. */
  status?: number;
  /** Seconds to wait before trying again, when the provider said. */
  retryAfter?: number;
  /** What the person reads: what happened, what to do next and who can do it. */
  words: string;
}

/**
 * What one step of an adapter emits, in this order: `text` deltas as they come; each `tool_call`
 * whole, with its input parsed; each `part` to keep, whole, with its provider data; one `usage`;
 * then exactly one `stop`. An error before the step finishes ends it with `stop: error` and no
 * `usage`. Nothing in an event ever holds the key.
 */
export type TurnEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ToolCallPart }
  | { type: "part"; part: TextPart | ReasoningPart }
  | { type: "usage"; input: number; output: number; cached?: number }
  | {
      type: "stop";
      reason: StopReason;
      /** The provider's own reason, kept for the log. */
      raw?: string;
      error?: TurnError;
    };
