/**
 * Every environment variable the control plane reads, declared once. The
 * loader can read only what is here, and the documentation's page of settings
 * is drawn from this list, so the two cannot differ.
 *
 * This file imports nothing, so that whatever draws the page need not load
 * the control plane to read it.
 */

export interface ConfigVar {
  /** What it is for, in a sentence or two. Markdown, as a page of documentation is. */
  description: string;
  /** What is used when it is not set, as the page shows it. */
  default?: string;
  /** The instance does not start without it. */
  required?: true;
  /** Its value must never be logged or shown. */
  secret?: true;
  group:
    | "Address"
    | "Database"
    | "Files"
    | "Secrets"
    | "First start"
    | "Apps"
    | "Workers"
    | "Limits"
    | "Mail"
    | "Assistant"
    | "Retention"
    | "Telemetry"
    | "Network"
    | "Worker host"
    | "Files of the image";
}

export const CONFIG_VARS = {
  PUBLIC_URL: {
    group: "Address",
    required: true,
    description:
      "The address people type to reach the console, such as `https://volvel.example.com`.",
  },
  HOST: { group: "Address", default: "0.0.0.0", description: "The address the server listens on." },
  PORT: { group: "Address", default: "8080", description: "The port the server listens on." },
  LOG_LEVEL: {
    group: "Address",
    default: "info",
    description:
      "How much is logged: `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.",
  },
  DOCS_URL: {
    group: "Address",
    description:
      "The address of the documentation on the web, such as `https://docs.example.com`. With it, each page of the console's help offers to open online. Without it, the help is only the copy the instance carries.",
  },

  DATABASE_URL: {
    group: "Database",
    required: true,
    secret: true,
    description:
      "The Postgres the instance keeps everything in, as `postgres://user:password@host:port/database`.",
  },
  DATABASE_POOL_SIZE: {
    group: "Database",
    default: "10",
    description: "Connections for the instance's own work, for each replica.",
  },
  DATA_POOL_SIZE: {
    group: "Database",
    default: "10",
    description: "Connections for every tenant's table requests, for each replica.",
  },
  DATA_TENANT_CONNECTIONS: {
    group: "Database",
    default: "A third of `DATA_POOL_SIZE`, at least 2",
    description: "Table requests one tenant may have open at once, for each replica.",
  },
  DATA_STATEMENT_TIMEOUT_MS: {
    group: "Database",
    default: "15000",
    description: "How long one request for rows may take, in milliseconds.",
  },
  SQL_STATEMENT_TIMEOUT_MS: {
    group: "Database",
    default: "15000",
    description: "How long one query written in SQL may run before it is stopped, in milliseconds.",
  },
  MODEL_POOL_SIZE: {
    group: "Database",
    default: "2",
    description:
      "Connections for model runs, for each database that holds tenants' tables and each replica. Apart from table requests, so a long run never holds one a page needs.",
  },
  MODEL_STATEMENT_TIMEOUT_MS: {
    group: "Database",
    default: "300000",
    description:
      "How long one statement of a model's run may take, in milliseconds, up to 3600000. Past it the run fails and the table keeps the rows it had.",
  },
  MODEL_ROWS_MOST: {
    group: "Database",
    default: "1000000",
    description:
      "The most rows one model run may write. A run whose SELECT gives more fails, and the table keeps the rows it had.",
  },
  SOURCE_SCHEMA_READ_HOURS: {
    group: "Database",
    default: "6",
    description:
      "How often, in hours, a worker reads again the data source tables that extracts copy, from 1 to 168. A change that breaks an extract or a model downstream is said, and alerted, before the next run fails. Each read is one task per data source and two catalog statements on it.",
  },
  BACKFILL_SLICES_MOST: {
    group: "Database",
    default: "366",
    description:
      "The most slices one backfill of a model may have: its range cut by day, week or month. A backfill asked for with more is refused, with the number. Each slice is a model run of its own, and `MODEL_ROWS_MOST` holds for each.",
  },
  MODEL_TEMP_FILE_LIMIT_MB: {
    group: "Database",
    default: "1024",
    description:
      "The most disk, in megabytes, one statement of a model's run may spill to Postgres's temporary files before it is stopped. 0 for no limit. Set on the models' connections when Postgres lets the data role have it (Postgres 15 and later, with the owner role able to grant it).",
  },
  MODEL_RUNS_AT_ONCE: {
    group: "Database",
    default: "2",
    description:
      "How many model runs a workspace runs at once, across every replica, unless the workspace's settings set Model runs at once (1 to 10).",
  },
  MODEL_RUNS_PER_REPLICA: {
    group: "Database",
    default: "2",
    description:
      "How many model runs one replica runs at once, whatever workspace they are of, so that one replica cannot use up its model connections.",
  },
  LANDING_SESSION_MB_MOST: {
    group: "Database",
    default: "2048",
    description:
      "The most a worker may land for one attempt of a model run (a code model's or an extract's), in megabytes of CSV before compression. Past it the run fails before anything is written, and the table keeps the rows it had. `MODEL_ROWS_MOST` bounds the same rows by count.",
  },
  LANDING_POOL_SIZE: {
    group: "Database",
    default: "2",
    description:
      "Connections for copying the rows workers land, for each database that holds tenants' tables and each replica. When all are copying, a worker is told to wait a second and send its rows again.",
  },

  S3_ENDPOINT: {
    group: "Files",
    description: "The address of the S3-compatible store. Left out, Amazon's own for the region.",
  },
  S3_REGION: { group: "Files", default: "us-east-1", description: "The store's region." },
  S3_BUCKET: { group: "Files", required: true, description: "The bucket files are kept in." },
  S3_ACCESS_KEY_ID: {
    group: "Files",
    required: true,
    description: "The key the store knows the instance by.",
  },
  S3_SECRET_ACCESS_KEY: {
    group: "Files",
    required: true,
    secret: true,
    description: "The secret that goes with `S3_ACCESS_KEY_ID`.",
  },
  S3_FORCE_PATH_STYLE: {
    group: "Files",
    default: "true",
    description:
      "`true` puts the bucket in the path, as most stores other than Amazon's need. `false` puts it in the hostname.",
  },

  AUTH_SECRET: {
    group: "Secrets",
    required: true,
    secret: true,
    description: "Signs session cookies. At least 32 characters: `openssl rand -hex 32`.",
  },
  MASTER_KEY: {
    group: "Secrets",
    required: true,
    secret: true,
    description:
      "Wraps every tenant's encryption key. 32 bytes, base64: `openssl rand -base64 32`. Keep a copy somewhere safe: without it no stored secret can be read again.",
  },
  MASTER_KEY_SECONDARY: {
    group: "Secrets",
    secret: true,
    description: "The other key while the master key is being rotated.",
  },
  METRICS_TOKEN: {
    group: "Secrets",
    secret: true,
    description:
      "Lets a scraper read the metrics with this token and no sign-in. At least 32 characters.",
  },

  BOOTSTRAP_ADMIN_EMAIL: {
    group: "First start",
    description:
      "The first operator, made when the instance has no members. Set with `BOOTSTRAP_ADMIN_PASSWORD`, and remove both after the first start.",
  },
  BOOTSTRAP_ADMIN_PASSWORD: {
    group: "First start",
    secret: true,
    description: "The first operator's password. At least 12 characters.",
  },

  APPS_URL: {
    group: "Apps",
    description:
      "A second address for apps written as code, such as `https://apps.example.com`. Without it they are served at the console's address. Either way each app's pages are sandboxed: they hold no cookie and reach no other page.",
  },

  MANAGED_WORKERS: {
    group: "Workers",
    default: "process",
    description:
      "How tenants' workers are started: `host` by the worker host, `process` by the control plane itself, or `false` for none.",
  },
  WORKER_HOST_TOKEN: {
    group: "Workers",
    secret: true,
    description:
      "What the worker host presents to ask for work. Needed when `MANAGED_WORKERS` is `host`.",
  },
  MANAGED_WORKER_USER: {
    group: "Workers",
    default: "own",
    description:
      "With `process`: `own` runs workers as a user of their own, `same` as the control plane's. `same` is for development, or where everyone who writes code works for the operator.",
  },
  MANAGED_WORKER_UID: {
    group: "Workers",
    default: "10001",
    description:
      "The first user workers run as. With a worker host each worker runs as a user of its own, from this one up, so that one tenant's script cannot read another's worker.",
  },
  MANAGED_WORKER_GID: {
    group: "Workers",
    default: "10001",
    description: "The first group workers run as. Each worker's group follows its user.",
  },
  MANAGED_WORKER_USERS: {
    group: "Workers",
    default: "256",
    description:
      "How many users, counted from `MANAGED_WORKER_UID`, the worker host may use: it never runs more workers at once than this. Read by the worker host, and by its firewall rules.",
  },
  MANAGED_WORKERS_MAX: {
    group: "Workers",
    default: "Twice the run slots",
    description: "With `process`: managed workers alive at once.",
  },
  RUN_SLOTS: {
    group: "Workers",
    default: "From memory: one for each 160 MB past the first 512 MB, at least 2",
    description: "Scripts running at once on this machine.",
  },
  RUN_MEMORY_FLOOR_MB: {
    group: "Workers",
    default: "A tenth of memory, at least 128",
    description: "Free memory below which no worker here takes more work. 0 turns the check off.",
  },

  SCHEDULE_BACKLOG_LIMIT: {
    group: "Limits",
    default: "200",
    description:
      "Queued runs in a workspace past which its schedules pass over their times. 0 is no limit.",
  },
  EXPORTS_AT_ONCE: {
    group: "Limits",
    default: "3",
    description:
      "Tenant exports each replica writes at once. Each holds two database connections until it ends. The next is answered 429 with `Retry-After: 30`.",
  },
  EXPORTS_PER_TENANT: {
    group: "Limits",
    default: "1",
    description: "Exports of one tenant written at once, across all replicas.",
  },
  EXPORT_STALL_SECONDS: {
    group: "Limits",
    default: "60",
    description:
      "Seconds an export's reader may take nothing before the export is ended and its connection given back.",
  },
  EXPORT_MAX_MINUTES: {
    group: "Limits",
    default: "30",
    description:
      "Minutes one export may take, however it is read, before it is ended. 0 is no limit.",
  },
  TRIGGERS_PAUSED: {
    group: "Limits",
    default: "false",
    description: "`true` pauses every trigger of the instance, whatever the console says.",
  },
  ASSISTANT_OFF: {
    group: "Limits",
    default: "false",
    description:
      "`true` turns the assistant off for every tenant, whatever their settings say. Nothing is sent to a provider.",
  },

  SMTP_URL: {
    group: "Mail",
    secret: true,
    description:
      "Where mail is sent, as `smtp://user:password@host:port` or `smtps://…`. Set with `MAIL_FROM`.",
  },
  MAIL_FROM: { group: "Mail", description: "The address mail is sent from." },
  MAIL_CAPTURE_DIR: {
    group: "Mail",
    description: "A folder to write each mail to as a file, in place of sending it. For tests.",
  },

  ASSISTANT_SCRIPTS_DIR: {
    group: "Assistant",
    description:
      "A folder of scripts the assistant's scripted provider plays, in place of a real provider, so tests and walks need no key. With it, a tenant admin may choose the scripted provider. For tests.",
  },
  ASSISTANT_MAX_STEPS: {
    group: "Assistant",
    default: "20",
    description:
      "The most calls to the provider one reply of the assistant may make, from 1 to 200. Past it the reply stops and says so.",
  },
  ASSISTANT_AUTO_STEPS: {
    group: "Assistant",
    default: "25",
    description:
      "The most calls to the provider the assistant makes by itself on one task in Auto, from the person's last message, from 1 to 200. Past it the assistant stops and says so.",
  },
  ASSISTANT_TURN_SECONDS: {
    group: "Assistant",
    default: "300",
    description:
      "The most seconds one reply of the assistant may take, from 10 to 3600, not counting a confirmed change's own wait. Past it the reply stops and says so.",
  },
  ASSISTANT_TRIM_AT: {
    group: "Assistant",
    default: "40000",
    description:
      "About how many tokens of tool results the assistant sends back to its provider, from 1000 to 1000000. Past it, the oldest are sent as a one-line note, in large steps so the provider's prompt cache holds between them. The conversation kept and shown is not changed.",
  },

  RETENTION_RUNS_DAYS: {
    group: "Retention",
    default: "30",
    description: "How long runs and their logs are kept, unless a tenant says otherwise.",
  },
  RETENTION_EVENTS_DAYS: {
    group: "Retention",
    default: "30",
    description: "How long events are kept.",
  },
  RETENTION_REFUSALS_DAYS: {
    group: "Retention",
    default: "7",
    description: "How long refused requests are kept.",
  },
  RETENTION_AUDIT_DAYS: {
    group: "Retention",
    default: "400",
    description: "How long audit entries are kept. Never less than 90.",
  },
  RETENTION_FIGURES_DAYS: {
    group: "Retention",
    default: "90",
    description:
      "Days a tenant's figures are kept: its runs, waits, requests and refusals counted per five minutes, unless a tenant says otherwise.",
  },
  RETENTION_ASSISTANT_DAYS: {
    group: "Retention",
    default: "90",
    description:
      "Days a person's conversations with the assistant are kept after their last message, unless a tenant says otherwise.",
  },

  OTEL_EXPORTER_OTLP_ENDPOINT: {
    group: "Telemetry",
    description:
      "Where traces and metrics are sent, such as `http://collector:4318`. Without it, none are sent.",
  },
  OTEL_EXPORTER_OTLP_HEADERS: {
    group: "Telemetry",
    secret: true,
    description: "Headers to send with them, as `name=value,name=value`. A vendor's key goes here.",
  },
  OTEL_EXPORTER_OTLP_PROTOCOL: {
    group: "Telemetry",
    default: "http/json",
    description: "The protocol. `http/json` is the only one spoken.",
  },
  OTEL_SERVICE_NAME: {
    group: "Telemetry",
    default: "volvel",
    description: "What the instance calls itself.",
  },
  OTEL_TRACES_EXPORTER: { group: "Telemetry", description: "`none` sends no traces." },
  OTEL_METRICS_EXPORTER: { group: "Telemetry", description: "`none` sends no metrics." },
  OTEL_METRIC_EXPORT_INTERVAL: {
    group: "Telemetry",
    default: "60000",
    description: "How often metrics are sent, in milliseconds.",
  },
  METRICS_WORKSPACE_LABELS: {
    group: "Telemetry",
    default: "true",
    description:
      "`false` leaves the workspace out of each metric, where there are too many workspaces for the store that keeps them.",
  },

  EGRESS_ALLOW: {
    group: "Network",
    description:
      "Private networks and host names that the instance itself may reach for a tenant, as a list with commas: `10.0.0.0/8,db.internal`. That is identity providers, Git remotes, data sources, OAuth token addresses and hostname checks. Everything else private is refused. A script is not held to this list: what a script reaches is `WORKER_EGRESS_ALLOW` on its worker host.",
  },

  TRUSTED_PROXIES: {
    group: "Network",
    default: "1",
    description:
      "Whose forwarding headers are believed when the instance learns who is calling: a number of proxies in front of it, or the networks they are on, as a list with commas (`10.0.0.0/8,172.16.0.0/12`). With `1`, the address your one proxy adds last is the caller's. `0` believes none, for an instance reached directly. Rate limits and the audit log use this address. The proxy must put the caller's address in `X-Forwarded-For` itself, never pass on what the caller sent.",
  },

  CONTENT_SECURITY_POLICY: {
    group: "Network",
    default: "enforce",
    description:
      "What the browser does when a page of the console breaks its content security policy. With `enforce`, it refuses what breaks the policy: a script that is not one of the console's own files, for example. With `report-only`, it allows it and only reports it. In both modes the browser sends the report to the instance, and the instance writes it to its log. Use `report-only` only for a short time, when the console does not work in your browser and the log shows the policy as the cause.",
  },

  CONSOLE_DIR: {
    group: "Files of the image",
    description: "Where the console's built files are. The image sets it.",
  },
  SCREENS_DIR: {
    group: "Files of the image",
    description: "Where the built files of the app that draws interfaces are. The image sets it.",
  },
} as const satisfies Record<string, ConfigVar>;

/**
 * What the worker host, the start script of its image and a standalone worker read, which the
 * control plane does not. The page of settings draws these beside `CONFIG_VARS`.
 */
export const WORKER_VARS = {
  VOLVEL_URL: {
    group: "Worker host",
    description:
      "The control plane's address, for the worker host and a standalone worker. `--url` also sets it. The worker host's firewall lets workers reach this address, and the name servers, only.",
  },
  VOLVEL_WORKER_TOKEN: {
    group: "Worker host",
    secret: true,
    description:
      "A standalone worker's credential. Prefer `--token-file`: an environment is shown by `docker inspect`.",
  },
  WORKER_EGRESS_ALLOW: {
    group: "Worker host",
    description:
      "Private networks and host names that a tenant's scripts may reach, as a list with commas, such as an API inside your network: `10.20.0.0/16,api.internal`. Set on the worker host. Without it, a script reaches no private, loopback or link-local address, and that is the whole firewall; the control plane's address and the name servers are always open. Names are looked up when the host starts. It does nothing without the `NET_ADMIN` capability. It is not `EGRESS_ALLOW`, which is what the instance itself may reach.",
  },
  WORKER_SOURCE_ALLOW: {
    group: "Worker host",
    description:
      "Private networks and host names where tenants' data sources may be, as a list with commas: `10.30.0.0/16,db.internal`. Set on the worker host. A worker reads a data source itself for an extract model, and the host opens a source's address, on the source's port alone, to the worker of the tenant that bound it and to no other, when the address is inside this list. Without it, a managed worker reaches a source on a public address only. Loopback and the host's own addresses are never opened. It does nothing without the `NET_ADMIN` capability. It is not `WORKER_EGRESS_ALLOW`, which opens what it lists to every tenant's scripts.",
  },
} as const satisfies Record<string, ConfigVar>;

export type ConfigVarName = keyof typeof CONFIG_VARS;
