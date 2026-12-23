import type { Connector } from "./extensions.js";

/** The configuration of an `http` connection: its address, the headers sent with every request and how the credential is sent. */
export interface HttpConfig {
  baseUrl: string;
  /** Sent with every request. Not for credentials. */
  headers?: Record<string, string>;
  /** A path under the base address that a Test asks for, such as `/health`. Left out, the Test asks for the base address itself. */
  testPath?: string;
  /** How the connection's credential is sent. */
  auth?:
    | { type: "bearer" }
    | { type: "header"; name: string }
    | { type: "basic"; username: string };
}

/** What a request of an `HttpClient` may say beside its path: the method, headers, a query and a body. */
export interface HttpRequest {
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  /** Sent as a JSON body. */
  json?: unknown;
  body?: string;
  /** Do not throw on a 4xx or 5xx status. */
  allowFailure?: boolean;
}

/** What an `HttpClient` gets back: the status, the headers, the body as text and a way to read it as JSON. */
export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text: string;
  /** The body parsed as JSON. Throws if it is not JSON. */
  json<T = unknown>(): T;
}

/** What a script is given for an `http` or `oauth2` connection: requests to the connection's own address. */
export interface HttpClient {
  request(path: string, options?: HttpRequest): Promise<HttpResponse>;
  get(path: string, options?: HttpRequest): Promise<HttpResponse>;
  post(path: string, json?: unknown, options?: HttpRequest): Promise<HttpResponse>;
}

/** An address without its query, fragment and credentials. What is not an address is kept as it is. */
function withoutQuery(address: string): string {
  try {
    const url = new URL(address);
    url.username = "";
    url.password = "";
    return `${url.origin}${url.pathname}`;
  } catch {
    return address.split(/[?#]/)[0] ?? address;
  }
}

/** A request that came back with a 4xx or 5xx status. */
export class HttpError extends Error {
  readonly status: number;
  readonly response: HttpResponse;
  constructor(method: string, url: string, response: HttpResponse) {
    // The query is left out: an API key in it would be written into every log and alert.
    super(`${method} ${withoutQuery(url)} answered ${response.status}.`);
    this.name = "HttpError";
    this.status = response.status;
    this.response = response;
  }
}

/** A name and a colon with no slash after it: how a path such as `messages:send` begins. */
const COLON_IN_FIRST_PART = /^[a-z][a-z0-9+.-]*:(?![/\\])/i;
/** The schemes whose address `new URL` reads as a full one, even with no slashes after the colon. */
const WEB_SCHEME = /^(https?|wss?|ftp|file):/i;
/** `new URL` drops a tab and a line break wherever they are, so what follows one is not what it seems. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it looks for
const CONTROL = /[\u0000-\u001f]/;

/**
 * The address a path means on a connection, or an error when it is not on the connection's own
 * scheme, host and port. This is what keeps a connection's credential at its own address.
 *
 * `new URL` reads `messages:send` as an address of the scheme `messages:`. Such a path, common in
 * Google's APIs, is read as `./messages:send`, which is always under the base URL. Everything else
 * is read as `new URL` reads it, so a full address is seen as one, and refused.
 */
export function addressUnder(path: string, baseUrl: string): URL {
  // An empty path means the base URL exactly as given, which is what a chat webhook needs.
  if (path === "") return new URL(baseUrl);
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const rest = path.replace(/^\/+/, "");
  const colon = COLON_IN_FIRST_PART.test(rest) && !WEB_SCHEME.test(rest) && !CONTROL.test(rest);
  const url = new URL(colon ? `./${rest}` : rest, base);
  if (url.origin !== base.origin || url.protocol !== base.protocol) {
    const other =
      url.origin === "null" ? `an address that starts with "${url.protocol}"` : url.origin;
    throw new Error(`A connection can only call its own base URL, not ${other}.`);
  }
  return url;
}

/** How many redirects of one request are followed. */
const MAX_REDIRECTS = 5;

/** The built-in connector for any HTTP API. */
export const httpConnector: Connector<HttpConfig, HttpClient> = {
  name: "http",
  configSchema: {
    type: "object",
    properties: {
      baseUrl: {
        type: "string",
        pattern: "^https?://",
        title: "Address",
        description:
          "Where the API is. Every request goes under it, and a script cannot call any other address through the connection.",
      },
      headers: {
        type: "object",
        additionalProperties: { type: "string" },
        title: "Headers sent with every request",
        description:
          "Sent with every request. Not for credentials: the connection's secret has its own place.",
      },
      testPath: {
        type: "string",
        title: "Test path",
        description:
          "A path under the address that the Test asks for, such as `/health`. Left out, the Test asks for the address itself, and an API with nothing there answers 404.",
      },
      auth: {
        title: "How the credential is sent",
        description:
          "How the connection's secret goes to the API. Left out, no credential is sent.",
        oneOf: [
          {
            type: "object",
            title: "Authorization: Bearer",
            properties: {
              type: {
                const: "bearer",
                description: "Sends the secret as `Authorization: Bearer <secret>`.",
              },
            },
            required: ["type"],
            additionalProperties: false,
          },
          {
            type: "object",
            title: "In a header of your choice",
            properties: {
              type: {
                const: "header",
                description: "Sends the secret in a header of your choice.",
              },
              name: {
                type: "string",
                minLength: 1,
                title: "Header name",
                description: "The header that carries the secret, such as `x-api-key`.",
              },
            },
            required: ["type", "name"],
            additionalProperties: false,
          },
          {
            type: "object",
            title: "HTTP Basic",
            properties: {
              type: {
                const: "basic",
                description: "Sends the user name and the secret as HTTP Basic credentials.",
              },
              username: {
                type: "string",
                title: "User name",
                description: "The user to sign in as. The secret is its password.",
              },
            },
            required: ["type", "username"],
            additionalProperties: false,
          },
        ],
      },
    },
    required: ["baseUrl"],
    additionalProperties: false,
  },
  create(config, credential, signal) {
    const base = config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`;
    const authHeaders: Record<string, string> = {};
    if (config.auth && credential !== undefined) {
      if (config.auth.type === "bearer") authHeaders.authorization = `Bearer ${credential}`;
      else if (config.auth.type === "header") authHeaders[config.auth.name] = credential;
      else {
        authHeaders.authorization = `Basic ${Buffer.from(`${config.auth.username}:${credential}`).toString("base64")}`;
      }
    }

    const request = async (path: string, options: HttpRequest = {}): Promise<HttpResponse> => {
      const url = addressUnder(path, config.baseUrl);
      for (const [name, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined) url.searchParams.set(name, String(value));
      }
      const method = (
        options.method ?? (options.json !== undefined || options.body ? "POST" : "GET")
      ).toUpperCase();
      // Names are compared without case: the connection's own header replaces a caller's of the same name.
      const sent = new Map<string, [string, string]>();
      const put = (headers: Record<string, string> | undefined) => {
        for (const [name, value] of Object.entries(headers ?? {})) {
          sent.set(name.toLowerCase(), [name, value]);
        }
      };
      put(config.headers);
      if (options.json !== undefined) put({ "content-type": "application/json" });
      put(options.headers);
      put(authHeaders);
      const headers = Object.fromEntries(sent.values());
      const payload =
        options.json !== undefined
          ? JSON.stringify(options.json)
          : options.body !== undefined
            ? options.body
            : undefined;
      // Redirects are followed by hand: the key and the headers go only where the connection points.
      const own = new URL(base).origin;
      let target = url;
      let response = await fetch(target, {
        method,
        signal,
        headers,
        redirect: "manual",
        ...(payload !== undefined ? { body: payload } : {}),
      });
      for (let hops = 0; response.status >= 300 && response.status < 400; hops++) {
        const location = response.headers.get("location");
        if (!location) break;
        const next = new URL(location, target);
        if (next.origin !== own) {
          throw new Error(
            `${own} sent the request on to ${next.origin}. A connection only calls its own address, so the request was not sent there. Change the connection's address if that is where it should go.`,
          );
        }
        if (hops >= MAX_REDIRECTS) {
          throw new Error(`${own} sent the request on more than ${MAX_REDIRECTS} times.`);
        }
        // As a browser does: a POST answered with 301, 302 or 303 is asked again as a GET.
        const again =
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === "POST");
        await response.body?.cancel();
        target = next;
        response = await fetch(target, {
          method: again ? "GET" : method,
          signal,
          headers,
          redirect: "manual",
          ...(!again && payload !== undefined ? { body: payload } : {}),
        });
      }
      const text = await response.text();
      const result: HttpResponse = {
        status: response.status,
        ok: response.ok,
        headers: Object.fromEntries(response.headers),
        text,
        json: <T>() => JSON.parse(text) as T,
      };
      if (!response.ok && !options.allowFailure)
        throw new HttpError(method, url.toString(), result);
      return result;
    };

    return {
      request,
      get: (path, options) => request(path, { ...options, method: "GET" }),
      post: (path, json, options) => request(path, { ...options, method: "POST", json }),
    };
  },
  /**
   * Asks for `testPath`, or for the base URL when there is none. Only a 2xx or 3xx answer is
   * reached and working. Any other answer fails with its status and what to check: the server
   * answered, but that is not a working connection.
   */
  async test(config, credential, signal) {
    const target = config.testPath ?? "";
    const where = `${config.baseUrl}${target ? `/${target.replace(/^\/+/, "")}` : ""}`;
    const response = await httpConnector
      .create(config, credential, signal)
      .get(target, { allowFailure: true });
    if (response.ok) return { status: response.status };
    const status = response.status;
    const check = config.testPath
      ? "Check the base URL and the test path."
      : "Check the base URL, or set a test path the service answers.";
    const said =
      status === 401 || status === 403 || status === 407
        ? `${where} answered ${status}: the service was reached and refused the credentials. Check the secret.`
        : status === 404 || status === 410
          ? `${where} answered ${status}: the service was reached, but nothing is at that address. ${check}`
          : status >= 500
            ? `${where} answered ${status}: the service was reached but is failing. Try again later.`
            : `${where} answered ${status}: the service was reached but did not accept the request. ${check}`;
    throw Object.assign(new Error(said), { status });
  },
};
