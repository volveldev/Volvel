import type { BundleManifest } from "@volvel/manifest";
import type { SourceConnectorName } from "@volvel/manifest/source-connectors";
import {
  type Connector,
  httpConnector,
  oauth2Connector,
  type ScriptContext,
  type TableClient,
} from "@volvel/sdk";
import { smtpConnector } from "./smtp.js";

/** A run as the control plane hands it out. */
export interface Job {
  /** Absent from a control plane older than 0.6.0. */
  kind?: "run";
  runId: string;
  attempt: number;
  workspaceId: string;
  script: { path: string; entry: string };
  input: unknown;
  bundle: { id: string; digest: string };
  timeoutSeconds: number;
  heartbeatSeconds: number;
  idempotencyKey: string;
  trigger: { type: string; [detail: string]: unknown };
  /** Absent from a control plane older than 0.4.0. */
  startedBy?: { type: string; id: string | null };
  /** The most memory the script may use. Absent from an older control plane. */
  memoryMb?: number;
  /** The trace the run is part of, as a W3C `traceparent`. Absent from an older control plane. */
  traceparent?: string;
  /**
   * A code model's run (decision 0017): `script.entry` exports the model's `rows(ctx)` and
   * `output`. Its rows are checked and landed under the run's attempt.
   */
  model?: true;
  /** A preview of a code model's draft: its rows are returned, at most these, and nothing is landed. */
  preview?: { rows: number; bytes: number };
}

/** The kinds of task this worker does for the control plane (decision 0001). */
export const TASK_KINDS = [
  "describe",
  "deliver",
  "test-connection",
  "describe-source",
  "extract",
  "read-source",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * The kinds a person often waits for (decision 0024 §3): one slot of a worker of more than one
 * claims only these, so a read never waits behind an hour-long extract or script.
 */
export const SHORT_TASK_KINDS: readonly TaskKind[] = [
  "read-source",
  "describe-source",
  "test-connection",
];

/**
 * The databases this worker has a reader for, said in its claim (decision 0023 §9): a task that
 * reads a data source is given only to a worker that names the source's connector.
 */
export const READ_CONNECTORS: readonly SourceConnectorName[] = ["postgres", "mysql", "sqlserver"];

/** A bundle a task loads code from. */
export interface TaskBundle {
  id: string;
  digest: string;
}

/**
 * Work the control plane asks of a worker that is not a run: reading what a
 * script's code declares, sending through a connection, trying a connection.
 */
export interface TaskJob {
  kind: TaskKind;
  taskId: string;
  workspaceId: string;
  request: {
    /** `describe`: the bundle and the script in it. */
    bundle?: TaskBundle;
    entry?: string;
    /** `deliver`, `test-connection`: the connection, by path. */
    connection?: string;
    /** `deliver`: what is posted. */
    payload?: unknown;
    /** `extract`, `describe-source`: the data source read, by path (decision 0018). */
    source?: string;
    /** `describe-source`: the tables of the source's schema to describe; all of them when left out. */
    tables?: string[];
    /**
     * `describe-source`: list the schema's tables by name instead, past `after` if it is given
     * (#607). The control plane then asks for their columns in parts.
     */
    list?: { after?: string };
    /** `extract`: the model whose run it is, the table it reads, and how (see `ExtractRequest`). */
    model?: string;
    table?: string;
    [field: string]: unknown;
  };
  timeoutSeconds: number;
  memoryMb: number;
  heartbeatSeconds: number;
}

/** Whatever a claim hands out. */
export type Claimed = Job | TaskJob;

export function isTask(job: Claimed): job is TaskJob {
  return job.kind !== undefined && job.kind !== "run";
}

export interface LogEntry {
  time: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  fields?: Record<string, unknown>;
}

/** A bundle as a runner holds it: what its code exports, and what it says it contains. */
export interface Loaded {
  exports: Record<string, unknown>;
  manifests: BundleManifest[];
}

/** A call to the control plane under the worker protocol, made for the run in hand. */
export type Call = <T>(method: "GET" | "POST", path: string, body?: unknown) => Promise<T>;

/** The connectors every worker has. A bundle may bring more. */
const BUILTIN = new Map<string, Connector<unknown, unknown>>([
  ["http", httpConnector as Connector<unknown, unknown>],
  ["smtp", smtpConnector as Connector<unknown, unknown>],
  ["oauth2", oauth2Connector as Connector<unknown, unknown>],
]);

export interface Bound {
  connector: string;
  config: unknown;
  credential?: string;
}

/**
 * The connector a connection names: one every worker has, or one the bundle in
 * hand carries, so code uses the connector it was deployed with.
 */
export function connectorFor(
  loaded: Loaded | undefined,
  name: string,
): Connector<unknown, unknown> {
  const builtin = BUILTIN.get(name);
  if (builtin) return builtin;
  const manifest = loaded?.manifests.find(
    (candidate) => candidate.kind === "connector" && candidate.path === name,
  );
  const entry = (manifest?.body as { entry?: string } | undefined)?.entry;
  const own = entry
    ? (loaded?.exports[entry] as Partial<Connector<unknown, unknown>> | undefined)
    : undefined;
  if (typeof own?.create !== "function") {
    throw new Error(
      `There is no connector "${name}": it is not one every worker has, and this bundle does not carry it.`,
    );
  }
  return own as Connector<unknown, unknown>;
}

/**
 * What a script is handed as `ctx`. Every reach outside the script goes through
 * `call`, scoped to the script's own run; the worker credential is never here.
 */
export function buildContext({
  job,
  call,
  loaded,
  signal,
  write,
}: {
  job: Job;
  call: Call;
  loaded: Loaded;
  signal: AbortSignal;
  write: (entry: LogEntry) => void;
}): ScriptContext {
  const runPath = `/runs/${job.runId}`;
  const log = (level: LogEntry["level"]) => (message: string, fields?: Record<string, unknown>) =>
    write({
      time: new Date().toISOString(),
      level,
      message: String(message),
      ...(fields ? { fields } : {}),
    });

  const data = async <T>(
    table: string,
    source: string | undefined,
    as: string | undefined,
    op: string,
    args: object,
  ) =>
    (
      await call<{ result: T }>("POST", `${runPath}/data`, {
        attempt: job.attempt,
        table,
        ...(source ? { source } : {}),
        ...(as ? { as } : {}),
        op,
        args,
      })
    ).result;
  const tableClient = <Row, Insert>(
    table: string,
    source: string | undefined,
    as: string | undefined,
  ): TableClient<Row, Insert> => ({
    find: async (options = {}) =>
      (await data<{ items: Row[] }>(table, source, as, "find", options)).items,
    get: (id) => data<Row | null>(table, source, as, "get", { id }),
    insert: async (row) =>
      (await data<Row[]>(table, source, as, "insert", { rows: [row] }))[0] as Row,
    insertMany: (rows) => data<Row[]>(table, source, as, "insert", { rows }),
    update: (id, patch) => data<Row>(table, source, as, "update", { id, patch }),
    delete: async (id) => {
      await data<null>(table, source, as, "delete", { id });
    },
    aggregate: (options = {}) =>
      data(table, source, as, "aggregate", {
        group: options.group,
        measure: options.measures,
        filter: options.filter,
        sort: options.sort,
        limit: options.limit,
      }),
    as: (principalId) => tableClient<Row, Insert>(table, source, principalId),
  });
  const read = async <T>(path: string) =>
    call<T>("GET", `${runPath}${path}?attempt=${job.attempt}`);
  /**
   * The client for a bound connection. Its connector is one every worker has,
   * or one the run's own bundle carries, so a run uses the connector code it
   * was deployed with.
   */
  const connect = (bound: Bound) =>
    connectorFor(loaded, bound.connector).create(bound.config, bound.credential, signal);

  return {
    connection: async <Client>(path: string) =>
      connect(await read<Bound>(`/connections/${path}`)) as Client,
    connections: <Client>(group: string | { path: string }) => {
      const path = typeof group === "string" ? group : group.path;
      return {
        get: async (key: string) =>
          connect(
            await read<Bound>(`/connection-group-members/${encodeURIComponent(key)}/${path}`),
          ) as Client,
        keys: async () =>
          (await read<{ items: { key: string; label: string }[] }>(`/connection-groups/${path}`))
            .items,
      };
    },
    secret: async (name) =>
      (await read<{ value: string }>(`/secrets/${encodeURIComponent(name)}`)).value,
    variable: async (path) => (await read<{ value: string }>(`/variables/${path}`)).value,
    table: <Row, Insert>(table: string | { path: string }) =>
      tableClient<Row, Insert>(
        typeof table === "string" ? table : table.path,
        undefined,
        undefined,
      ),
    source: (source) => ({
      table: (name) =>
        tableClient<Record<string, unknown>, Partial<Record<string, unknown>>>(
          name,
          typeof source === "string" ? source : source.path,
          undefined,
        ),
    }),
    files: {
      put: async (name, content, contentType) => {
        const bytes =
          typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
        const stored = await call<{ id: string }>("POST", `${runPath}/files`, {
          attempt: job.attempt,
          name,
          ...(contentType ? { contentType } : {}),
          base64: bytes.toString("base64"),
        });
        return { id: stored.id };
      },
      get: async (id) => {
        const file = await read<{ name: string; contentType: string; base64: string }>(
          `/files/${id}`,
        );
        return {
          name: file.name,
          contentType: file.contentType,
          content: new Uint8Array(Buffer.from(file.base64, "base64")),
        };
      },
    },
    events: {
      publish: async (event: string, payload: Record<string, unknown>) => {
        await call("POST", `${runPath}/events`, { attempt: job.attempt, event, payload });
      },
    },
    log: {
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
    },
    run: {
      id: job.runId,
      attempt: job.attempt,
      idempotencyKey: job.idempotencyKey,
      trigger: job.trigger,
      startedBy: job.startedBy ?? { type: "system", id: null },
      tag: async (...tags: string[]) => {
        await call("POST", `${runPath}/tags`, { attempt: job.attempt, tags });
      },
    },
    signal,
  };
}

/** What a run's code may read through its worker, by the first part of the path. */
const RUN_READS = [
  "connections",
  "connection-group-members",
  "connection-groups",
  "secrets",
  "variables",
  "files",
];
/** What it may write: each is the whole of the path after the run's own. */
const RUN_WRITES = ["data", "files", "events", "tags"];

/**
 * The path the worker sends for a call a runner asks it to make, or undefined when the call is
 * not one the runner's own run may make: reads and writes of its own run's connections, secrets,
 * variables, data, files and events. Never its heartbeat, logs or result, which only the worker
 * reports, and never another run.
 *
 * Each name in the path is one path segment. The worker builds the address itself, from the
 * run's own and those names, each encoded whole. A name is not empty, `.` or `..`, and holds no
 * control character or `\`.
 */
export function ownCall(job: Job, method: string, path: string): string | undefined {
  const own = `/runs/${encodeURIComponent(job.runId)}/`;
  if (typeof path !== "string" || !path.startsWith(own)) return undefined;
  const at = path.indexOf("?");
  const rest = at === -1 ? path.slice(own.length) : path.slice(own.length, at);
  const names: string[] = [];
  for (const segment of rest.split("/")) {
    let name: string;
    try {
      name = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    if (name === "" || name === "." || name === ".." || /[\p{Cc}\\]/u.test(name)) {
      return undefined;
    }
    names.push(name);
  }
  const [first] = names;
  // A model's code reads: it stores no files and publishes no events (decision 0017 §3).
  if (job.model && (first === "files" || first === "events")) return undefined;
  if (method === "GET") {
    if (!RUN_READS.includes(first as string)) return undefined;
  } else if (method === "POST") {
    if (names.length !== 1 || !RUN_WRITES.includes(first as string)) return undefined;
  } else {
    return undefined;
  }
  const built = `${own}${names.map(encodeURIComponent).join("/")}`;
  // The address sent is the one built here, as a URL reads it.
  if (new URL(built, "http://worker.invalid").pathname !== built) return undefined;
  const query = at === -1 ? "" : new URLSearchParams(path.slice(at + 1)).toString();
  return query ? `${built}?${query}` : built;
}

/** Whether a runner may ask its worker to make this call. See `ownCall`. */
export function allowedCall(job: Job, method: string, path: string): boolean {
  return ownCall(job, method, path) !== undefined;
}
