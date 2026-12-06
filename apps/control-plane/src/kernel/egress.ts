/**
 * The egress guard (decision 0001, Rule 2). The control plane reaches a
 * destination a tenant chose only through here: a host whose address is
 * loopback, private, link-local (which includes cloud metadata), shared or
 * reserved is refused, unless the operator allowed it with `EGRESS_ALLOW`.
 *
 * The check is made inside the connection's own address lookup, so the address
 * checked is the address connected to: a name cannot pass the check and then
 * point somewhere else. Redirects are looked up, and checked, the same way.
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { type AddressAllow, AddressGuard, parseAddressAllow } from "@volvel/manifest/addresses";
import { Agent, Headers, type RequestInit, type Response, fetch as undiciFetch } from "undici";

/**
 * Why a destination was refused. Its message is for people. It names the host the tenant gave,
 * and never the address a name resolved to: that would let a tenant map the instance's network
 * by trying names. The address is kept in `address`, for the server's log.
 */
export class EgressRefused extends Error {
  readonly host: string;
  readonly address: string;
  constructor(host: string, address: string) {
    super(
      `${host} ${address === host ? "is" : "resolves to"} a private or internal address, ` +
        "which the instance does not reach for a tenant. An operator can allow it with EGRESS_ALLOW.",
    );
    this.name = "EgressRefused";
    this.host = host;
    this.address = address;
  }
}

/** What the operator allows despite the rules: networks and names. */
export type EgressAllow = AddressAllow;

let guard = new AddressGuard();

/** Sets what the operator allows. Called once, when the kernel is made. */
export function configureEgress(allow: EgressAllow) {
  guard = new AddressGuard(allow);
}

/** Reads `EGRESS_ALLOW`: a comma-separated list of CIDRs and host names. */
export function parseEgressAllow(value: string | undefined): EgressAllow | string {
  return parseAddressAllow(value, "EGRESS_ALLOW");
}

/** Whether the instance may reach `address` for `host`. */
export function addressAllowed(host: string, address: string): boolean {
  return guard.allows(host, address);
}

/**
 * A DNS lookup that refuses internal addresses: given to a connection, it makes
 * the connection itself refuse them.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const list = addresses as { address: string; family: number }[];
    const refused = list.find((one) => !addressAllowed(hostname, one.address));
    if (refused || list.length === 0) {
      return callback(
        new EgressRefused(hostname, refused?.address ?? hostname) as NodeJS.ErrnoException,
        "",
        0,
      );
    }
    if ((options as { all?: boolean }).all) {
      return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    }
    const first = list[0] as { address: string; family: number };
    callback(null, first.address, first.family);
  });
};

/** Refuses a host named by its address before anything is sent, as a lookup would. */
function refuseLiteral(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !addressAllowed(host, host)) throw new EgressRefused(host, host);
}

const agent = new Agent({ connect: { lookup: guardedLookup }, connectTimeout: 10_000 });

/**
 * `fetch` for destinations a tenant chose. Internal addresses are refused,
 * redirects included, and every request has a time limit.
 */
export async function guardedFetch(
  input: string | URL,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  const signal = rest.signal ?? AbortSignal.timeout(timeoutMs ?? 10_000);
  // Redirects are followed here, one at a time: an address in a redirect is never looked
  // up, so each hop is checked before it is taken.
  const follow = (rest.redirect ?? "follow") === "follow";
  let url = new URL(input);
  let method = rest.method ?? "GET";
  let body = rest.body;
  let headers = rest.headers;
  for (let hop = 0; ; hop += 1) {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error(`Only http and https addresses can be reached, not ${url.protocol}`);
    }
    refuseLiteral(url);
    let response: Response;
    try {
      response = await undiciFetch(url, {
        ...rest,
        ...(headers ? { headers } : {}),
        method,
        body: body ?? null,
        redirect: follow ? "manual" : (rest.redirect as "manual" | "error"),
        dispatcher: agent,
        signal,
      });
    } catch (error) {
      // undici wraps what the lookup refused; the refusal is what a person needs to read.
      const cause = (error as { cause?: unknown }).cause;
      if (cause instanceof EgressRefused) throw cause;
      throw error;
    }
    const location = response.headers.get("location");
    if (!follow || response.status < 300 || response.status >= 400 || !location) return response;
    if (hop >= MAX_REDIRECTS)
      throw new Error(`More than ${MAX_REDIRECTS} redirects from ${input}.`);
    await response.body?.cancel();
    const next = new URL(location, url);
    // As browsers and `fetch` do: what proves who is asking stays with the origin it was meant for.
    // As browsers do: after a 303, or a 301 or 302 to a POST, the next request is a GET.
    const asGet =
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === "POST");
    if (next.origin !== url.origin) {
      // Any other redirect asks for the same request again, body included. Sending what the
      // caller meant for one address (a token request with its client secret) to another is
      // not done.
      if (!asGet && body != null && !bodyless(method)) {
        throw new Error(
          `${input} redirected to another address, and the request has a body that is not sent there.`,
        );
      }
      headers = withoutCredentials(headers);
    }
    url = next;
    if (asGet) {
      method = "GET";
      body = undefined;
    }
  }
}

const bodyless = (method: string) => ["GET", "HEAD"].includes(method.toUpperCase());

/** Headers that carry a credential: the standard ones, and any named like a key, token or secret. */
const CREDENTIAL_HEADER =
  /^(authorization|proxy-authorization|cookie|cookie2)$|key|token|secret|auth/i;

function withoutCredentials(headers: RequestInit["headers"]): RequestInit["headers"] {
  if (!headers) return headers;
  const kept = new Headers(headers);
  for (const name of [...kept.keys()]) if (CREDENTIAL_HEADER.test(name)) kept.delete(name);
  return kept;
}

/** Redirects a guarded request follows before it gives up. */
const MAX_REDIRECTS = 5;

/**
 * Checks a host before a connection that cannot take a lookup of its own is
 * made to it. Resolves to nothing, or throws `EgressRefused`.
 */
export function checkHost(host: string): Promise<void> {
  if (isIP(host)) {
    return addressAllowed(host, host)
      ? Promise.resolve()
      : Promise.reject(new EgressRefused(host, host));
  }
  return new Promise((resolve, reject) =>
    guardedLookup(host, { all: true }, (error) => (error ? reject(error) : resolve())),
  );
}
