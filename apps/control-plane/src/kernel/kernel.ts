import { fileURLToPath } from "node:url";
import type { Database, JobQueue, Session, TenantRouter } from "@volvel/db";
import { KindRegistry } from "@volvel/manifest";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { ObjectStore } from "../storage.js";
import { Hosts } from "./apps/hosts.js";
import { RuntimeFiles } from "./apps/runtime.js";
import { AssistantTurns } from "./assistant/turns.js";
import type { Db } from "./audit.js";
import { type Auth, createAuth } from "./auth.js";
import { Vault } from "./crypto.js";
import { DataStores } from "./data/stores.js";
import { configureEgress } from "./egress.js";
import { registerExecutionHooks } from "./execution/triggers.js";
import { Figures } from "./figures.js";
import { Expressions } from "./flows/expressions.js";
import { DATA_ROLE_SECRET, instanceSecret } from "./instance-secrets.js";
import { type KindHook, registerDataHooks, registerKernelKinds } from "./kinds.js";
import { Mailer } from "./mail.js";
import { Metrics } from "./metrics.js";
import { StreamHub } from "./stream.js";
import { Telemetry } from "./telemetry.js";

/** Everything the kernel's routes and services share. */
export interface Kernel {
  db: Db;
  router: TenantRouter;
  auth: Auth;
  vault: Vault;
  /** Where each tenant's custom tables live. */
  data: DataStores;
  kinds: KindRegistry;
  hooks: Map<string, KindHook>;
  config: Config;
  queue: JobQueue;
  storage: ObjectStore;
  /** Evaluates the expressions in flows and event filters, in a sandbox. */
  expressions: Expressions;
  /** The core version, checked against each bundle's range. */
  version: string;
  /** Whether the platform database takes no writes now, such as when its disk is full. */
  readOnly(): Promise<boolean>;
  /** A connection to the platform database outside the pool, for locks that are held for long. */
  openSession(onLost: () => void): Promise<Session>;
  /** The highest database migration applied. An export can only be imported at the same level. */
  migrationLevel(): Promise<number>;
  log: FastifyBaseLogger;
  /** Which of the instance's addresses a request came to, and what may be reached there. */
  hosts: Hosts;
  mail: Mailer;
  /** The files of the app that draws interfaces. */
  screens: RuntimeFiles;
  /** What changes in runs, passed on to the browsers that may see it. */
  stream: StreamHub;
  /** The assistant's turns this replica runs, apart from the pages that read them (#725). */
  assistantTurns: AssistantTurns;
  /** What this replica counted: runs ended, waits, refusals. */
  metrics: Metrics;
  /** What happened in each tenant, counted and kept in buckets (#30). */
  figures: Figures;
  /** Traces and metrics sent by OTLP, when the operator named somewhere to send them. */
  telemetry: Telemetry;
}

export function createKernel(
  database: Database,
  storage: ObjectStore,
  version: string,
  config: Config,
  log: FastifyBaseLogger,
  /** Only to describe the API: nothing it makes reaches a database. */
  describing = false,
): Kernel {
  const db = database.router.platform();
  const kinds = new KindRegistry();
  const hooks = new Map<string, KindHook>();
  registerKernelKinds(kinds, hooks);
  const vault = new Vault(config.masterKey, config.masterKeySecondary);
  let roleSecret: Promise<Buffer> | undefined;
  const dataRoleSecret = () => {
    roleSecret ??= instanceSecret(db, vault, DATA_ROLE_SECRET, () => config.masterKey).catch(
      (error) => {
        roleSecret = undefined;
        throw error;
      },
    );
    return roleSecret;
  };
  const kernel: Kernel = {
    db,
    router: database.router,
    auth: createAuth(db, config, log, describing),
    vault,
    data: new DataStores(
      database,
      vault,
      dataRoleSecret,
      log,
      config.limits.dataTenantConnections ??
        Math.max(2, Math.floor(config.limits.dataPoolSize / 3)),
      config.limits.modelPoolSize,
      config.limits.modelTempFileLimitMb,
      config.limits.landingPoolSize,
      config.limits.modelStatementTimeoutMs,
    ),
    kinds,
    hooks,
    config,
    queue: database.queue,
    storage,
    expressions: new Expressions(),
    version,
    migrationLevel: () => database.migrationLevel(),
    readOnly: () => database.readOnly(),
    openSession: (onLost) => database.openSession(onLost),
    log,
    hosts: new Hosts(db, config),
    mail: new Mailer(config, log),
    stream: new StreamHub(database, log),
    assistantTurns: new AssistantTurns(db, log),
    metrics: new Metrics(),
    figures: new Figures(db, (error) =>
      log.warn({ err: error }, "figures could not be written: kept for the next try"),
    ),
    telemetry: new Telemetry(config.telemetry, version, log),
    screens: new RuntimeFiles(
      config.screensDir ??
        fileURLToPath(new URL("../../../../packages/screens/runtime/dist", import.meta.url)),
    ),
  };
  configureEgress(config.egressAllow);
  registerDataHooks(hooks, kernel.data);
  registerExecutionHooks(kernel);
  return kernel;
}
