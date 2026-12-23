/**
 * Landing rows (decision 0016, #515): how the work of a model run hands the platform many rows.
 *
 * Code never sees a chunk. It gives rows, as objects by column name (`write`, `landRows`) or as
 * Postgres's text in column order (`writeText`, for a reader that already has text); the
 * `Lander` writes them as Postgres's CSV with a header row, cuts a chunk at 10,000 rows or 4 MB,
 * gzips it, sends up to four at a time, waits when told to, sends a chunk again on a failure
 * with the same sequence (the control plane takes it once), and commits when the rows end.
 *
 * How a chunk reaches the control plane is a `LandingTransport`: over HTTP with the worker's
 * credential (`httpLanding`), or from a script's process through its worker (`ipcLanding`).
 */
import { gzip } from "node:zlib";
import { SENT_REASON_CHARS } from "./channel.js";

/** A column of the derived table, as the session names it: the CSV's header, in order. */
export interface LandingColumn {
  name: string;
  /** Its Postgres type, as Postgres writes it: `bigint`, `timestamp with time zone`, `text[]`. */
  type: string;
}

/** A session as the control plane answers it. */
export interface LandingSession {
  session: string;
  /**
   * `open`, or none from a control plane before 0.15.0. Anything else is the session of an earlier
   * attempt that committed the run's rows, with what it landed.
   */
  status?: string;
  chunks?: number;
  rows?: number;
  columns: LandingColumn[];
  limits: {
    rows: number;
    megabytes: number;
    chunkRows: number;
    chunkBytes: number;
    inFlight: number;
  };
}

/** A refusal or failure from the control plane, with its status when it answered. */
export class LandingError extends Error {
  constructor(
    message: string,
    /** The HTTP status; none when the request never got an answer. */
    readonly status?: number,
    /** For a 429 or 503: how long to wait, in seconds. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "LandingError";
  }
}

/** How a lander reaches the control plane. Each call throws a `LandingError` when refused. */
export interface LandingTransport {
  open(): Promise<LandingSession>;
  chunk(
    session: string,
    sequence: number,
    body: Uint8Array,
    firstRow: number,
  ): Promise<{ taken: boolean; rows?: number }>;
  commit(session: string, totals: { chunks: number; rows: number }): Promise<void>;
  abort(session: string, reason: string): Promise<void>;
}

export interface LanderOptions {
  signal?: AbortSignal;
  /** Rows in a chunk, at most: the session's limit, or fewer. */
  chunkRows?: number;
  /** Bytes of CSV in a chunk before compression, at most: the session's limit, or fewer. */
  chunkBytes?: number;
  /** Chunks sent at once: the session's limit, or fewer. */
  inFlight?: number;
  /** Tries of one chunk that failed for a reason that may pass (no answer, a 5xx), before giving up. */
  tries?: number;
  /** Waits for a busy control plane (429) per chunk, before giving up. */
  waits?: number;
  /** How long one wait after a failure starts at, in milliseconds; it doubles up to 8 s. */
  backoffMs?: number;
}

const gzipped = (data: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    gzip(data, { level: 6 }, (error, result) => (error ? reject(error) : resolve(result))),
  );

/** How often a call is made before it is given up on, and the first wait between two of them. */
const TRIES = 6;
const BACKOFF_MS = 500;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** One value quoted as CSV: every value is, so that an empty text (`""`) is not a null. */
const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`;

/** An element of a Postgres array literal. */
const arrayElement = (value: unknown, type: string): string => {
  if (value === null || value === undefined) return "NULL";
  if (Array.isArray(value)) return `{${value.map((one) => arrayElement(one, type)).join(",")}}`;
  const text = textOf(value, type);
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
};

/** A value as Postgres reads it for a column of `type`, before CSV quoting. */
function textOf(value: unknown, type: string): string {
  if (type === "json" || type === "jsonb") return JSON.stringify(value);
  if (type.endsWith("[]")) {
    if (!Array.isArray(value)) {
      throw new TypeError(`A ${type} column takes an array, not ${typeof value}.`);
    }
    return `{${value.map((one) => arrayElement(one, type.slice(0, -2))).join(",")}}`;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError("An invalid date was given.");
    return type === "date" ? value.toISOString().slice(0, 10) : value.toISOString();
  }
  switch (typeof value) {
    case "string":
      return value;
    case "bigint":
      return value.toString();
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (Number.isNaN(value)) return "NaN";
      if (value === Number.POSITIVE_INFINITY) return "Infinity";
      if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
      return String(value);
    case "object":
      return JSON.stringify(value);
    default:
      throw new TypeError(`A ${typeof value} cannot be written to a ${type} column.`);
  }
}

/** One CSV field: an unquoted empty for a null, the value quoted otherwise. */
export function csvField(value: unknown, type: string): string {
  if (value === null || value === undefined) return "";
  return quoted(textOf(value, type));
}

/** The CSV header of a session: its columns' names, in order. */
export const csvHeader = (columns: LandingColumn[]) =>
  `${columns.map((column) => quoted(column.name)).join(",")}\n`;

/**
 * Writes one session's rows, as chunks, then commits them. Made with `Lander.open`. `write` and
 * `writeText` wait while four chunks are on their way, so rows are never held without bound.
 */
export class Lander {
  readonly session: string;
  readonly columns: LandingColumn[];
  /** What an earlier attempt committed, when one did: this one then has nothing to land. */
  readonly landed: { chunks: number; rows: number } | undefined;
  readonly #transport: LandingTransport;
  readonly #options: Required<Omit<LanderOptions, "signal">> & { signal?: AbortSignal };
  readonly #header: string;
  readonly #index: Map<string, number>;
  #lines: string[] = [];
  #bytes = 0;
  #rows = 0;
  #chunkFirst = 1;
  #sequence = 0;
  readonly #inFlight = new Set<Promise<void>>();
  #failure: Error | undefined;
  #ended = false;

  private constructor(
    session: LandingSession,
    transport: LandingTransport,
    options: LanderOptions,
  ) {
    this.session = session.session;
    this.columns = session.columns;
    this.landed =
      (session.status ?? "open") === "open"
        ? undefined
        : { chunks: session.chunks ?? 0, rows: session.rows ?? 0 };
    this.#transport = transport;
    this.#options = {
      chunkRows: Math.max(1, Math.min(options.chunkRows ?? Infinity, session.limits.chunkRows)),
      chunkBytes: Math.max(1, Math.min(options.chunkBytes ?? Infinity, session.limits.chunkBytes)),
      inFlight: Math.max(1, Math.min(options.inFlight ?? Infinity, session.limits.inFlight)),
      tries: options.tries ?? TRIES,
      waits: options.waits ?? 600,
      backoffMs: options.backoffMs ?? BACKOFF_MS,
      ...(options.signal ? { signal: options.signal } : {}),
    };
    this.#header = csvHeader(session.columns);
    this.#index = new Map(session.columns.map((column, at) => [column.name, at]));
  }

  /**
   * Opens the attempt's session, for its columns. An opening whose answer was lost is sent again:
   * the second gets the session of the first.
   */
  static async open(transport: LandingTransport, options: LanderOptions = {}): Promise<Lander> {
    options.signal?.throwIfAborted();
    const session = await tried(() => transport.open(), {
      tries: options.tries ?? TRIES,
      backoffMs: options.backoffMs ?? BACKOFF_MS,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    return new Lander(session, transport, options);
  }

  /** Rows written so far. */
  get rows(): number {
    return this.#rows;
  }

  /**
   * Writes a row given by column name. A column the row leaves out is empty; a name the table
   * has no column for is refused, so that no value is dropped without a word.
   */
  async write(row: Record<string, unknown>): Promise<void> {
    const values: unknown[] = new Array(this.columns.length).fill(null);
    for (const [name, value] of Object.entries(row)) {
      const at = this.#index.get(name);
      if (at === undefined) {
        throw new TypeError(
          `Row ${(this.#rows + 1).toLocaleString("en-US")} has "${name}", which the table has no column for. Its columns are ${this.columns.map((column) => `"${column.name}"`).join(", ")}.`,
        );
      }
      values[at] = value;
    }
    let line: string;
    try {
      line = `${values.map((value, at) => csvField(value, (this.columns[at] as LandingColumn).type)).join(",")}\n`;
    } catch (error) {
      throw new TypeError(
        `Row ${(this.#rows + 1).toLocaleString("en-US")}: ${(error as Error).message}`,
      );
    }
    await this.#add(line);
  }

  /** Writes a row as Postgres's text of each column, in the session's order; null for empty. */
  async writeText(values: readonly (string | null)[]): Promise<void> {
    if (values.length !== this.columns.length) {
      throw new TypeError(
        `Row ${(this.#rows + 1).toLocaleString("en-US")} has ${values.length} values; the table has ${this.columns.length} columns.`,
      );
    }
    await this.#add(`${values.map((value) => (value === null ? "" : quoted(value))).join(",")}\n`);
  }

  /** Writes many rows by column name. */
  async writeMany(
    rows: Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>,
  ) {
    for await (const row of rows) await this.write(row);
  }

  async #add(line: string): Promise<void> {
    this.#usable();
    const size = Buffer.byteLength(line);
    if (size + Buffer.byteLength(this.#header) > this.#options.chunkBytes) {
      throw new TypeError(
        `Row ${(this.#rows + 1).toLocaleString("en-US")} is ${(size / 1024 / 1024).toFixed(1)} MB as CSV; a row may be at most ${(this.#options.chunkBytes / 1024 / 1024).toFixed(0)} MB.`,
      );
    }
    if (
      this.#lines.length >= this.#options.chunkRows ||
      this.#bytes + size + Buffer.byteLength(this.#header) > this.#options.chunkBytes
    ) {
      await this.#flush();
    }
    this.#lines.push(line);
    this.#bytes += size;
    this.#rows += 1;
  }

  #usable() {
    if (this.#failure) throw this.#failure;
    if (this.#ended) throw new Error("This landing has ended: it takes no more rows.");
    this.#options.signal?.throwIfAborted();
  }

  /** Sends the rows held as a chunk, waiting first while as many chunks as allowed are on their way. */
  async #flush(): Promise<void> {
    if (this.#lines.length === 0) return;
    while (this.#inFlight.size >= this.#options.inFlight) {
      await Promise.race(this.#inFlight);
      if (this.#failure) {
        await this.#settled();
        throw this.#failure;
      }
    }
    const csv = Buffer.from(this.#header + this.#lines.join(""));
    const count = this.#lines.length;
    const first = this.#chunkFirst;
    this.#sequence += 1;
    const sequence = this.#sequence;
    this.#chunkFirst += count;
    this.#lines = [];
    this.#bytes = 0;
    const sending: Promise<void> = gzipped(csv)
      .then((body) => this.#send(sequence, body, first))
      .catch((error: Error) => {
        // A 409 says the session had already ended, most often by another chunk's refusal still on
        // its way back: that refusal says why, so it takes the 409's place.
        if (!this.#failure || (ended(this.#failure) && !ended(error))) this.#failure = error;
      })
      .finally(() => this.#inFlight.delete(sending));
    this.#inFlight.add(sending);
  }

  /** Waits for every chunk on its way, so a failure is the one that says why. */
  async #settled(): Promise<void> {
    while (this.#inFlight.size > 0) await Promise.race(this.#inFlight);
  }

  /** Sends one chunk until it is taken, waiting when told to and trying again after a failure that may pass. */
  async #send(sequence: number, body: Uint8Array, first: number): Promise<void> {
    let failed = 0;
    let waited = 0;
    for (;;) {
      if (this.#failure) return;
      this.#options.signal?.throwIfAborted();
      try {
        await this.#transport.chunk(this.session, sequence, body, first);
        return;
      } catch (error) {
        const status = (error as LandingError).status;
        if (status === 429 || status === 503) {
          waited += 1;
          if (waited > this.#options.waits) throw error;
          const seconds = (error as LandingError).retryAfterSeconds ?? 1;
          await sleep(Math.min(Math.max(seconds, 0.05), 30) * 1000, this.#options.signal);
          continue;
        }
        if (status !== undefined && status < 500) throw error;
        failed += 1;
        if (failed >= this.#options.tries) throw error;
        await sleep(
          Math.min(this.#options.backoffMs * 2 ** (failed - 1), 8000),
          this.#options.signal,
        );
      }
    }
  }

  /** Sends what is held, waits for every chunk, and commits: the write is then queued. */
  async commit(): Promise<{ chunks: number; rows: number }> {
    this.#usable();
    await this.#flush();
    await this.#settled();
    if (this.#failure) throw this.#failure;
    this.#ended = true;
    const totals = { chunks: this.#sequence, rows: this.#rows };
    // A commit whose answer was lost is sent again: the second finds it committed.
    await tried(
      (failed) =>
        this.#transport.commit(this.session, totals).catch((error) => {
          if (failed === 0 || !ended(error)) throw error;
        }),
      this.#options,
    );
    return totals;
  }

  /** Drops the session: what was landed is not written. Safe to call after a failure. */
  async abort(reason: string): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    this.#lines = [];
    await Promise.allSettled([...this.#inFlight]);
    await this.#transport.abort(this.session, reason).catch(() => undefined);
  }
}

/**
 * Lands every row a source gives, then commits; on a failure, aborts the session and throws. When
 * an earlier attempt committed the run's rows, no row is asked for, and what it landed is returned.
 */
export async function landRows(
  transport: LandingTransport,
  rows: Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>,
  options: LanderOptions = {},
): Promise<{ chunks: number; rows: number }> {
  const lander = await Lander.open(transport, options);
  if (lander.landed) return lander.landed;
  try {
    await lander.writeMany(rows);
    return await lander.commit();
  } catch (error) {
    await lander.abort((error as Error).message ?? String(error));
    throw error;
  }
}

/**
 * Makes a call until it is answered: again, after a wait, when it got no answer or a 5xx. The
 * call is told how many times it has failed.
 */
async function tried<T>(
  call: (failed: number) => Promise<T>,
  options: { tries: number; backoffMs: number; signal?: AbortSignal },
): Promise<T> {
  for (let failed = 0; ; failed += 1) {
    try {
      return await call(failed);
    } catch (error) {
      const status = (error as LandingError).status;
      if ((status !== undefined && status < 500) || failed + 1 >= options.tries) throw error;
      await sleep(Math.min(options.backoffMs * 2 ** failed, 8000), options.signal);
    }
  }
}

/** A refusal because the session had already ended (409): the effect of a failure, not its cause. */
const ended = (error: Error) => (error as LandingError).status === 409;

/** A failed answer as a `LandingError`, with the control plane's own words. */
async function refused(response: Response, what: string): Promise<LandingError> {
  const text = await response.text().catch(() => "");
  let detail = text;
  try {
    detail = JSON.parse(text).detail ?? text;
  } catch {
    // Not a problem document.
  }
  const after = Number(response.headers.get("retry-after"));
  return new LandingError(
    `${what} answered ${response.status}: ${detail}`,
    response.status,
    Number.isFinite(after) && after > 0 ? after : undefined,
  );
}

/** A landing session's id, as the control plane gives one: a UUID. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Landing over HTTP, for the job a worker holds: `holder` is its path under the worker protocol,
 * `/runs/<id>` (with its attempt) or `/tasks/<id>`. A request that gets no answer throws a `LandingError` without a status.
 */
export function httpLanding(options: {
  /** The control plane's address. */
  url: string;
  /** The worker's credential. */
  token: string;
  holder: string;
  /** A run's attempt, which every landing call of a run names; none for a task. */
  attempt?: number;
  fetch?: typeof fetch;
}): LandingTransport {
  const send = options.fetch ?? fetch;
  const base = `${options.url.replace(/\/$/, "")}/api/v1/worker${options.holder}/landing`;
  const request = async (path: string, init: RequestInit, what: string) => {
    let response: Response;
    try {
      const query = options.attempt === undefined ? "" : `?attempt=${options.attempt}`;
      response = await send(`${base}${path}${query}`, {
        ...init,
        headers: { authorization: `Bearer ${options.token}`, ...(init.headers ?? {}) },
      });
    } catch (error) {
      throw new LandingError(`${what} got no answer: ${(error as Error).message}`);
    }
    if (!response.ok) throw await refused(response, what);
    return response;
  };
  const json = { "content-type": "application/json" };
  /**
   * The part of a landing call's path that names the session, and the chunk: a script's process
   * says them, so each is checked to be what the control plane hands out, a session's id and a
   * chunk's whole number, before it is part of a path.
   */
  const sessionPath = (session: unknown) => {
    if (typeof session !== "string" || !SESSION_ID.test(session)) {
      throw new LandingError("Name the landing session by the id that opening it returned.");
    }
    return `/${session}`;
  };
  const chunkNumber = (sequence: unknown) => {
    if (!Number.isSafeInteger(sequence) || (sequence as number) < 1) {
      throw new LandingError("Number the chunks 1, 2, 3 and so on.");
    }
    return sequence as number;
  };
  const rowNumber = (firstRow: unknown) => {
    if (!Number.isSafeInteger(firstRow) || (firstRow as number) < 1) {
      throw new LandingError("Number a chunk's first row from 1.");
    }
    return firstRow as number;
  };
  return {
    async open() {
      const response = await request(
        "",
        { method: "POST", headers: json, body: "{}" },
        "Opening the landing",
      );
      return (await response.json()) as LandingSession;
    },
    async chunk(session, sequence, body, firstRow) {
      const response = await request(
        `${sessionPath(session)}/chunks/${chunkNumber(sequence)}`,
        {
          method: "PUT",
          headers: {
            "content-type": "text/csv",
            "content-encoding": "gzip",
            "x-landing-first-row": String(rowNumber(firstRow)),
          },
          body: body as Uint8Array<ArrayBuffer>,
        },
        `Chunk ${sequence}`,
      );
      return (await response.json()) as { taken: boolean; rows?: number };
    },
    async commit(session, totals) {
      await request(
        `${sessionPath(session)}/commit`,
        { method: "POST", headers: json, body: JSON.stringify(totals) },
        "The commit",
      );
    },
    async abort(session, reason) {
      await request(
        `${sessionPath(session)}/abort`,
        {
          method: "POST",
          headers: json,
          body: JSON.stringify({ reason: reason.slice(0, SENT_REASON_CHARS) }),
        },
        "The abort",
      );
    },
  };
}

/** A landing call a script's process asks its worker to make (decision 0016 §8). */
export type LandingCall =
  | { op: "open" }
  | { op: "chunk"; session: string; sequence: number; body: Uint8Array; firstRow: number }
  | { op: "commit"; session: string; chunks: number; rows: number }
  | { op: "abort"; session: string; reason: string };

/** What the worker answers a landing call. */
export type LandingReply =
  | { ok: true; result?: unknown }
  | { ok: false; message: string; status?: number; retryAfterSeconds?: number };

/**
 * Landing from a script's process, through its worker: each call is a message, a chunk's bytes
 * a buffer in it (the channel is not JSON), and the worker makes it for its own job only.
 */
export function ipcLanding(ask: (call: LandingCall) => Promise<LandingReply>): LandingTransport {
  const made = async (call: LandingCall) => {
    const reply = await ask(call);
    if (!reply.ok) throw new LandingError(reply.message, reply.status, reply.retryAfterSeconds);
    return reply.result;
  };
  return {
    open: async () => (await made({ op: "open" })) as LandingSession,
    chunk: async (session, sequence, body, firstRow) =>
      (await made({ op: "chunk", session, sequence, body, firstRow })) as { taken: boolean },
    commit: async (session, totals) => {
      await made({ op: "commit", session, ...totals });
    },
    abort: async (session, reason) => {
      await made({ op: "abort", session, reason });
    },
  };
}

/** Makes a landing call a script's process asked for, on the transport of the job it is part of. */
export async function answerLanding(
  transport: LandingTransport,
  call: LandingCall,
): Promise<LandingReply> {
  try {
    switch (call.op) {
      case "open":
        return { ok: true, result: await transport.open() };
      case "chunk":
        return {
          ok: true,
          result: await transport.chunk(call.session, call.sequence, call.body, call.firstRow),
        };
      case "commit":
        await transport.commit(call.session, { chunks: call.chunks, rows: call.rows });
        return { ok: true };
      case "abort":
        await transport.abort(call.session, call.reason);
        return { ok: true };
      default:
        return { ok: false, message: "A landing call is one of open, chunk, commit or abort." };
    }
  } catch (error) {
    const failed = error as LandingError;
    return {
      ok: false,
      message: failed.message ?? String(error),
      ...(failed.status !== undefined ? { status: failed.status } : {}),
      ...(failed.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: failed.retryAfterSeconds }
        : {}),
    };
  }
}
