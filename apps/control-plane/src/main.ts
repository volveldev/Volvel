import { Database } from "@volvel/db";
import { buildApp } from "./app.js";
import { commandOf, USAGE } from "./commands.js";
import { ConfigError, loadConfig } from "./config.js";
import { bootstrapAdmin, recoverOperator } from "./kernel/bootstrap.js";
import { setWorkerUserMode } from "./kernel/execution/isolation.js";
import { convertPipelineFiles } from "./kernel/folder-files.js";
import { rekey, rekeyDataRole, rekeyIfRotating } from "./kernel/rekey.js";
import { S3ObjectStore } from "./storage.js";
import { version } from "./version.js";
import { createWriter } from "./writer.js";

// What was asked for, before anything is read or opened. `--help` and a word that is not a
// command stop here: an unknown word never starts the instance.
const command = commandOf(process.argv.slice(2));
if (command.run === "help") {
  console.log(USAGE);
  process.exit(0);
}
if (command.run === "unknown") {
  console.error(`${command.word} is not a command.\n\n${USAGE}`);
  process.exit(2);
}

function loadConfigOrExit() {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

const config = loadConfigOrExit();
if (command.run === "check-config") {
  console.log("The settings are valid.");
  process.exit(0);
}
const storage = new S3ObjectStore(config.s3);
const database = new Database({
  connectionString: config.databaseUrl,
  maxConnections: config.limits.databasePoolSize,
  dataConnections: config.limits.dataPoolSize,
  modelConnections: config.limits.modelPoolSize,
  modelTempFileLimitMb: config.limits.modelTempFileLimitMb,
  modelStatementTimeoutMs: config.limits.modelStatementTimeoutMs,
  landingConnections: config.limits.landingPoolSize,
  onConnectionError: (error) =>
    console.warn(`An idle database connection failed: ${error.message}`),
});
// Migrations run before anything else looks at the database.
const migrations = await database.migrate().catch(async (error) => {
  console.error(
    `Boot failed while migrating the database: ${error instanceof Error ? error.message : error}`,
  );
  await database.close();
  process.exit(1);
});
if (command.run === "migrate") {
  console.log(
    migrations.applied.length > 0
      ? `Migrations applied: ${migrations.applied.length}. The database is at level ${migrations.level}.`
      : `The database is up to date, at level ${migrations.level}.`,
  );
  await database.close();
  process.exit(0);
}
// A database taking no writes, such as one whose disk is full, still lets the instance
// start: it serves what reads alone can, and starts the rest once writes come back.
const readOnlyAtStart = await database.readOnly().catch(() => false);
if (!readOnlyAtStart) await database.queue.start();
const app = await buildApp({ database, storage, version, config, logLevel: config.logLevel });
// An instance upgraded from 0.12 has pipeline files deployed: they are folder files now.
if (!readOnlyAtStart) await convertPipelineFiles(database.router.platform(), app.log);
const writer = createWriter({
  database,
  kernel: app.kernel,
  log: app.log,
  config,
});
const startWriting = writer.start;

// `node dist/main.js rekey`: seals again with MASTER_KEY whatever is sealed with
// MASTER_KEY_SECONDARY, says what it did, and exits. 1 when a value opens with neither.
// With `--data-role` it also changes the seed of the data role's password: stop every replica
// first, and start them again after.
if (command.run === "rekey") {
  const { dataRole } = command;
  const result = await (async () => {
    if (dataRole) await rekeyDataRole(app.kernel);
    return rekey(app.kernel);
  })().catch(async (error) => {
    console.error(`The rewrap failed: ${error instanceof Error ? error.message : error}`);
    await app.close();
    process.exit(1);
  });
  console.log(
    JSON.stringify(
      {
        masterKey: app.kernel.vault.fingerprints,
        ...(dataRole ? { dataRole: "changed" } : {}),
        ...result,
      },
      null,
      2,
    ),
  );
  if (dataRole) {
    console.error(
      "The data role's seed is changed. Restart every replica now: until it is, it cannot read tenants' tables.",
    );
  }
  await app.close();
  process.exit(result.unopened.length > 0 ? 1 : 0);
}

// `node dist/main.js recover-operator <email>`: the way back for an instance with no operator who
// can sign in. Enables that account, makes it an operator admin, and prints a new password once.
if (command.run === "recover-operator") {
  const { email } = command;
  if (!email) {
    console.error("Say whose account: node dist/main.js recover-operator <email>");
    await app.close();
    process.exit(2);
  }
  const done = await recoverOperator(app.kernel, email).catch(async (error) => {
    console.error(`Recovery failed: ${error instanceof Error ? error.message : error}`);
    await app.close();
    process.exit(1);
  });
  console.log(`${done.email} is an enabled operator admin. Its password is now: ${done.password}`);
  console.log("Sign in with it and change it. Every earlier sign-in of that account has ended.");
  await app.close();
  process.exit(0);
}

app.addHook("onClose", async () => {
  await writer.close();
  await database.close();
  storage.close();
});

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, "shutting down");
    // First, while the server still answers: managed workers finish what they run and report
    // it, which they do over HTTP. Once `close` is called every request is answered 503, and a
    // script in progress at a deploy or a restart could not say it had ended: it failed half a
    // minute later as not heard from (STR-08).
    const drained = writer.close().catch((error) => {
      app.log.error({ err: error }, "managed workers could not be stopped");
    });
    void drained
      .then(() => app.close())
      .then(
        () => process.exit(0),
        (error) => {
          app.log.error({ err: error }, "shutdown failed");
          process.exit(1);
        },
      );
  });
}

try {
  app.log.info(
    { applied: migrations.applied, migrationLevel: migrations.level },
    migrations.applied.length > 0 ? "migrations applied" : "database is up to date",
  );
  await storage.ensureBucket();
  app.log.info({ bucket: config.s3.bucket }, "object store is ready");
  // In host mode a worker host of its own starts managed workers; this process starts none.
  if (config.managedWorkers === "host") setWorkerUserMode("host");
  if (readOnlyAtStart) {
    // The sign-in for row requests was set up when the database last took writes.
    await app.kernel.data.platform({ setUp: false });
    await app.listen({ host: config.host, port: config.port });
    app.log.error(
      "the database takes no writes: its disk may be full. Serving reads only; the queue " +
        "and background work start when writes come back",
    );
  } else {
    await bootstrapAdmin(app.kernel, app.log);
    // During a rotation, what the other key sealed is sealed again before anything else uses it.
    await rekeyIfRotating(app.kernel);
    // Sets up the sign-in for row requests. Done now, not by the first request that needs it.
    await app.kernel.data.platform();
    await app.listen({ host: config.host, port: config.port });
    await startWriting({ atBoot: true });
  }
  // Only now: a start that takes long (a slow store) has no second loop begun beside it, and
  // `rekey` and `recover-operator` never get here.
  writer.watch(() => stopping);
  app.log.info({ version, managedWorkers: config.managedWorkers }, "control plane started");
} catch (error) {
  app.log.fatal({ err: error }, "boot failed");
  await app.close().catch(() => {});
  process.exit(1);
}
