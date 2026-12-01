import type { FetchFunction } from "@ai-sdk/provider-utils";
import { guardedFetch } from "../../apps/control-plane/src/kernel/egress.ts";

/**
 * The control plane's egress guard as the `fetch` a provider package takes.
 *
 * Question 1 of #289: does `guardedFetch` fit the `fetch` option? It takes a string or URL and
 * returns undici's `Response`, while the option is `typeof globalThis.fetch`. Node's own fetch is
 * undici too, so the objects are the same at run time; only the declared types differ. The
 * provider packages always call `fetch(url: string, init)`, never with a `Request`, so a thin
 * wrapper is all it takes. The signal is always the loop's own (Stop and the turn limit), never
 * the guard's 10-second default, which would cut a long streamed reply.
 */
export function egressFetch(loopSignal: AbortSignal): FetchFunction {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (input instanceof Request) throw new Error("The provider packages pass a URL, not a Request");
    const signal = init?.signal ? AbortSignal.any([init.signal, loopSignal]) : loopSignal;
    // biome-ignore lint/suspicious/noExplicitAny: undici's RequestInit and the DOM's differ only in types.
    return guardedFetch(input, { ...(init as any), signal }) as unknown as Response;
  }) as FetchFunction;
}
