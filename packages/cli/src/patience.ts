/**
 * What the CLI does when the instance does not answer. While it waits for something that goes on
 * without it (a run, a read of a source, a turn to export), one lost request says nothing about
 * that thing: it asks again for two minutes. A request that changes something is not sent again:
 * see `request` in cli.ts, which says that it is not known whether it was done.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type { ApiReply, Io, RequestOptions, Settings } from "./cli.js";
import { request } from "./cli.js";
import { NoAnswer } from "./errors.js";

/** How long to ask again before giving up: longer than an upgrade's restart takes. */
const PATIENCE_MS = 120_000;
const PATIENCE_WORDS = `${PATIENCE_MS / 60_000} minutes`;
/** How long one look may take. A connection to a machine that is gone can otherwise hang for minutes. */
const LOOK_MS = 30_000;
const LONGEST_WAIT_MS = 5000;

/** Whether a status answers the question. 401, 403 and 404 do; a 502, or "too many", asks to try later. */
export const isAnswer = (status: number) => status < 500 && status !== 408 && status !== 429;

/** Whether this 5xx is a proxy's and not the instance's own, which always says a code. */
export const isProxys = (status: number, body: unknown) =>
  status >= 500 && typeof (body as { code?: unknown } | null)?.code !== "string";

/** Waits, or until `signal` aborts. */
const pause = (io: Io, ms: number, signal?: AbortSignal): Promise<void> =>
  io.sleep ? io.sleep(ms) : sleep(ms, undefined, signal ? { signal } : {}).catch(() => {});

interface Patience {
  /** What to throw after two minutes without an answer, given what happened last and for how long. */
  gaveUp: (happened: string, long: string) => Error;
  /** Ctrl+C, and what to throw then. */
  signal?: AbortSignal | undefined;
  stopped?: () => Error;
}

/**
 * Tries until there is an answer, for two minutes. An attempt gives its answer, or what happened
 * instead. The first miss is tried again without a word; the second says so, once.
 */
export async function patiently<T>(
  io: Io,
  { gaveUp, signal, stopped }: Patience,
  attempt: () => Promise<{ answer: T } | { happened: string }>,
): Promise<T> {
  let spent = 0;
  for (let miss = 1; ; miss++) {
    const from = Date.now();
    const got = await attempt();
    if ("answer" in got) return got.answer;
    if (signal?.aborted && stopped) throw stopped();
    const wait = Math.min(1000 * 2 ** (miss - 1), LONGEST_WAIT_MS);
    spent += Date.now() - from + wait;
    if (spent > PATIENCE_MS) throw gaveUp(got.happened, PATIENCE_WORDS);
    if (miss === 2) io.err(`${got.happened}. Trying again for up to ${PATIENCE_WORDS}.`);
    await pause(io, wait, signal);
    if (signal?.aborted && stopped) throw stopped();
  }
}

/**
 * `request`, asked again while there is no answer. Only for what is safe to send twice: a read,
 * or a request that changes nothing.
 */
export function patientRequest(settings: Settings, io: Io, patience: Patience) {
  return (
    path: string,
    send?: RequestOptions & {
      /** Whether a reply is the answer. Left out: any but a 5xx, a 408 and a 429. */
      answers?: (reply: ApiReply) => boolean;
      /** False for a request whose answer can take long. */
      hurry?: false;
    },
  ): Promise<ApiReply> =>
    patiently(io, patience, async () => {
      const signals = [
        ...(patience.signal ? [patience.signal] : []),
        ...(send?.hurry === false ? [] : [AbortSignal.timeout(LOOK_MS)]),
      ];
      try {
        const reply = await request(settings.url, path, settings.token, {
          ...send,
          signal: AbortSignal.any(signals),
        });
        if (send?.answers ? send.answers(reply) : isAnswer(reply.status)) return { answer: reply };
        const detail = reply.body?.detail;
        return {
          happened: `${settings.url} answered ${reply.status}${
            typeof detail === "string" ? ` (${detail.replace(/\.$/, "")})` : ""
          }`,
        };
      } catch (error) {
        if (error instanceof NoAnswer) return { happened: error.happened };
        throw error;
      }
    });
}
