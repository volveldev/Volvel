/**
 * Errors are mapped to kinds once, here, from the provider packages' shared `APICallError`, and
 * each kind has its words here. Adapters never write their own sentences: an adapter may only
 * say which kind a provider's own error code is (`BodyCode`).
 */
import { APICallError } from "@ai-sdk/provider";
import type { ErrorCause, ErrorKind, TurnError } from "./events.js";

/**
 * An adapter's reading of a provider's own error code in a response body, such as OpenAI's
 * `insufficient_quota` or Gemini's `API_KEY_INVALID`, which the status alone does not tell.
 * Answers a kind, a kind with a cause that changes its words, or nothing to let the status decide.
 */
export type BodyCode = (
  status: number | undefined,
  body: string,
) => ErrorKind | { kind: ErrorKind; cause: ErrorCause } | undefined;

/**
 * The words for each kind. Each says what happened, what to do next and who can do it. A cause
 * changes them where waiting would not help, such as a provider account out of credit.
 */
export function errorWords(kind: ErrorKind, retryAfter?: number, cause?: ErrorCause): string {
  if (cause === "out_of_credit") {
    return "The provider account has run out of credit. A tenant admin can add credit with the provider, or change the key in Governance › AI assistant.";
  }
  switch (kind) {
    case "key_refused":
      return "The provider refused the key. A tenant admin can change it in Governance › AI assistant.";
    case "rate_limited":
      return retryAfter !== undefined && retryAfter > 0
        ? `The provider is busy. Try again in ${seconds(retryAfter)}.`
        : "The provider is busy. Try again in a minute.";
    case "provider_down":
      return retryAfter !== undefined && retryAfter > 0
        ? `The provider is having trouble. Try again in ${seconds(retryAfter)}.`
        : "The provider is having trouble. Try again in a few minutes; if it goes on, the provider's status page says why.";
    case "bad_request":
      return "The provider could not take this request. Try again in a new chat; if it goes on, a tenant admin can choose another model in Governance › AI assistant.";
    case "unreachable":
      return "The instance could not reach the provider. Try again; if it goes on, an operator can check that the instance may reach it.";
    case "canceled":
      return "Stopped. Nothing more was asked of the provider.";
  }
}

const seconds = (n: number) => {
  const whole = Math.ceil(n);
  if (whole < 120) return `${whole} ${whole === 1 ? "second" : "seconds"}`;
  const minutes = Math.ceil(whole / 60);
  return `${minutes} minutes`;
};

export function turnError(
  kind: ErrorKind,
  status?: number,
  retryAfter?: number,
  cause?: ErrorCause,
): TurnError {
  // Waiting does not help an account out of credit, so no wait is given with it.
  const wait = cause === "out_of_credit" ? undefined : retryAfter;
  return {
    kind,
    ...(status !== undefined ? { status } : {}),
    ...(wait !== undefined ? { retryAfter: wait } : {}),
    ...(cause !== undefined ? { cause } : {}),
    words: errorWords(kind, wait, cause),
  };
}

const reading = (coded: ReturnType<BodyCode>) =>
  coded === undefined
    ? undefined
    : typeof coded === "string"
      ? { kind: coded, cause: undefined }
      : coded;

const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

/**
 * Seconds to wait, from `retry-after` (seconds or a date) or OpenAI's `retry-after-ms`.
 * Header names are lowercase in `APICallError`.
 */
export function retryAfterOf(headers: Record<string, string> | undefined): number | undefined {
  if (!headers) return undefined;
  const ms = Number(headers["retry-after-ms"]);
  if (headers["retry-after-ms"] !== undefined && Number.isFinite(ms) && ms >= 0) {
    return Math.ceil(ms / 1000);
  }
  const given = headers["retry-after"];
  if (given === undefined || given.trim() === "") return undefined;
  const n = Number(given);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const at = Date.parse(given);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : undefined;
}

function kindOfStatus(status: number): ErrorKind {
  if (status === 401 || status === 403) return "key_refused";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "provider_down";
  return "bad_request";
}

/**
 * The one mapping from what a provider package threw or streamed to an error the loop acts on.
 * - Anything after the signal was aborted, or an abort, is `canceled`.
 * - An `APICallError` is read from its status, its `retry-after` and, through `bodyCode`, its body.
 * - Anything else thrown before an answer (the egress guard's refusal, a failed lookup, a reset)
 *   is `unreachable`; an error the provider streamed after answering is `provider_down`.
 *
 * Only the kind, the status and the wait are kept: never the message, the address or the body,
 * which may echo what was sent.
 */
export function mapError(
  error: unknown,
  signal: AbortSignal | undefined,
  options: { bodyCode?: BodyCode | undefined; answered?: boolean } = {},
): TurnError {
  if (signal?.aborted || isAbort(error)) return turnError("canceled");
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    const retryAfter = retryAfterOf(error.responseHeaders);
    const coded = reading(
      options.bodyCode && error.responseBody !== undefined
        ? options.bodyCode(status, error.responseBody)
        : undefined,
    );
    const kind = coded?.kind ?? (status === undefined ? "unreachable" : kindOfStatus(status));
    return turnError(
      kind,
      status,
      kind === "rate_limited" || kind === "provider_down" ? retryAfter : undefined,
      coded?.cause,
    );
  }
  if (options.answered) {
    const body = safeJson(error);
    const coded = reading(body !== undefined ? options.bodyCode?.(undefined, body) : undefined);
    return turnError(coded?.kind ?? "provider_down", undefined, undefined, coded?.cause);
  }
  return turnError("unreachable");
}

function safeJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}
