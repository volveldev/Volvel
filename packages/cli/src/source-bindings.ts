import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  isSourceConnectorName,
  SOURCE_CONNECTOR_NAMES,
  type SourceConfig,
  type SourceConnectorName,
  SQLSERVER_SIGN_INS,
  type SqlServerSignInKind,
  signInSecretName,
  sourceConnector,
  sourcePointsElsewhere,
} from "@volvel/manifest";
import {
  type ApiReply,
  type Io,
  loadSettings,
  locate,
  refusal,
  request,
  wholeNumber,
} from "./cli.js";
import { CliError, Unfinished, UsageError } from "./errors.js";
import { isProxys, patientRequest } from "./patience.js";

/**
 * `volvel sources bind | test | unbind`: where a data source points in one workspace, set from a
 * terminal or a CI job (#612). Each calls the route the console's Data sources screen calls, so
 * its permissions and audit are the route's; nothing here adds any.
 *
 * A secret (a password, a client secret, or a certificate with its key) is never an argument: it
 * would stay in the shell's history and in the list of processes. It is read from standard input,
 * a file, an environment variable the command names, or typed at a hidden prompt.
 */

/** The exit code of a Test no worker of the source's pool was online to make (decision 0024). */
export const NO_WORKER_EXIT = 5;

/** SQL Server's ways of signing in (decision 0025 §1), in the order they are offered: the manifest's. */
const SIGN_INS = SQLSERVER_SIGN_INS;
type SignInKind = SqlServerSignInKind;

/** A binding as `GET …/data-source-bindings` lists it: what these commands read of it. */
interface Binding {
  path: string;
  bound: boolean;
  connector: SourceConnectorName | null;
  declaredConnector: SourceConnectorName | null;
  config: Record<string, unknown> | null;
  hasPassword: boolean;
  reach: "instance" | "workers" | null;
  pool: string | null;
  readBy?: { pool: string | null; by: "binding" | "definition" | "default" };
  workers?: { online: boolean; lastSeenAt: string | null } | null;
  setUpAgain?: string | null;
}

/** The flags that say where a source is, each with the config field it sets. */
const SETTING_FLAGS = [
  "host",
  "port",
  "database",
  "user",
  "schema",
  "tls",
  "sign-in",
  "entra-tenant",
  "client-id",
] as const;
type SettingFlag = (typeof SETTING_FLAGS)[number];

/** The flags that give the sign-in's one secret. */
const SECRET_FLAGS = [
  "password-stdin",
  "password-file",
  "password-env",
  "certificate-file",
  "no-password",
] as const;
type SecretFlag = (typeof SECRET_FLAGS)[number];

/** The settings each kind of database takes (decision 0023 §2), and SQL Server's per sign-in. */
function settingsTaken(connector: SourceConnectorName, signIn: SignInKind): SettingFlag[] {
  if (connector === "postgres") return ["host", "port", "database", "user", "schema", "tls"];
  if (connector === "mysql") return ["host", "port", "database", "user", "tls"];
  const common: SettingFlag[] = ["host", "port", "database", "schema", "tls", "sign-in"];
  if (signIn === "sql-login") return [...common, "user"];
  if (signIn === "azure-identity") return [...common, "client-id"];
  return [...common, "entra-tenant", "client-id"];
}

/** How each sign-in's secret is given; none for the worker's Azure identity. */
function secretsTaken(connector: SourceConnectorName, signIn: SignInKind): SecretFlag[] {
  if (connector !== "sqlserver" || signIn === "sql-login")
    return ["password-stdin", "password-file", "password-env", "no-password"];
  if (signIn === "entra-secret") return ["password-stdin", "password-file", "password-env"];
  if (signIn === "entra-certificate") return ["certificate-file"];
  return [];
}

/** The levels of `--tls` each kind of database takes: Postgres's `ssl` is off or verify. */
const tlsLevels = (connector: SourceConnectorName): readonly string[] =>
  sourceConnector(connector).tls;

const flagList = (flags: readonly string[]) => flags.map((flag) => `--${flag}`).join(", ");

/** What the secret is called, as the console says it: the manifest's words. */
const secretName = (connector: SourceConnectorName, signIn: SignInKind) =>
  connector === "sqlserver" ? signInSecretName({ kind: signIn }) : "password";

/** What a pool is called in a sentence, as the console says it. */
const poolPhrase = (pool: string | null | undefined) =>
  pool ? `the "${pool}" pool` : "the default pool";

const options = {
  tenant: { type: "string" },
  workspace: { type: "string" },
  json: { type: "boolean" },
} as const;

const bindOptions = {
  ...options,
  connector: { type: "string" },
  host: { type: "string" },
  port: { type: "string" },
  database: { type: "string" },
  user: { type: "string" },
  schema: { type: "string" },
  tls: { type: "string" },
  "sign-in": { type: "string" },
  "entra-tenant": { type: "string" },
  "client-id": { type: "string" },
  reach: { type: "string" },
  pool: { type: "string" },
  "no-pool": { type: "boolean" },
  "password-stdin": { type: "boolean" },
  "password-file": { type: "string" },
  "password-env": { type: "string" },
  "certificate-file": { type: "string" },
  "no-password": { type: "boolean" },
  // Taken only to be refused by name: a secret given here is already in the shell's history.
  password: { type: "string" },
  "client-secret": { type: "string" },
  certificate: { type: "string" },
} as const;

/** Reads the workspace's bindings and finds the one at `path`. */
async function bindingAt(
  settings: { url: string; token: string },
  base: string,
  path: string,
): Promise<Binding | undefined> {
  const listed = await request(settings.url, `${base}/data-source-bindings`, settings.token);
  if (listed.status !== 200) throw refusal(listed, "list the data sources");
  return (listed.body.items as Binding[]).find((item) => item.path === path);
}

/** One source, named once: the commands take exactly one path. */
function onePath(positionals: string[], command: string): string {
  const [path, ...extra] = positionals;
  if (!path || extra.length > 0)
    throw new UsageError(`Name one data source: volvel sources ${command} <path>.`);
  return path;
}

/** Strips the one line end a file or a pipe ends with: the secret is the rest, as it is. */
const oneLine = (text: string) => text.replace(/\r?\n$/, "");

/**
 * The secret given by a flag, or undefined when none was. Never echoed: a refusal names the flag,
 * not what it read.
 */
async function givenSecret(
  values: Partial<Record<SecretFlag, string | boolean>>,
  io: Io,
): Promise<string | undefined> {
  if (values["password-stdin"]) {
    if (!io.stdin) throw new UsageError("--password-stdin needs standard input to read from.");
    const read = oneLine(await io.stdin());
    if (read === "") throw new CliError("Standard input held no password: nothing was changed.");
    return read;
  }
  const file = (values["password-file"] ?? values["certificate-file"]) as string | undefined;
  if (file !== undefined) {
    const flag = values["password-file"] !== undefined ? "--password-file" : "--certificate-file";
    const text = await readFile(resolve(file), "utf8").catch(() => {
      throw new CliError(`${flag}: there is no file at ${resolve(file)} that can be read.`);
    });
    // A PEM is sent whole; a password file is one line.
    const read = flag === "--certificate-file" ? text.trim() : oneLine(text);
    if (read === "") throw new CliError(`${flag}: ${resolve(file)} is empty: nothing was changed.`);
    if (flag === "--certificate-file" && !read.includes("-----BEGIN")) {
      throw new CliError(
        `--certificate-file: ${resolve(file)} is not PEM. Give the certificate and its unencrypted private key, each between -----BEGIN and -----END lines.`,
      );
    }
    return read;
  }
  const name = values["password-env"] as string | undefined;
  if (name !== undefined) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new UsageError(
        `--password-env takes the name of an environment variable, such as SOURCE_PASSWORD, not "${name}".`,
      );
    }
    const read = io.env[name];
    if (read === undefined || read === "") {
      throw new CliError(`The environment variable ${name} is not set: nothing was changed.`);
    }
    return read;
  }
  return undefined;
}

/** The sign-in kind a SQL Server binding has, or will have. */
function signInOf(config: Record<string, unknown> | null | undefined): SignInKind {
  const kind = (config?.signIn as { kind?: string } | undefined)?.kind;
  return (SIGN_INS as readonly string[]).includes(kind ?? "") ? (kind as SignInKind) : "sql-login";
}

/** What the console says once a source's reach was set: what happens next (decision 0024 §1). */
function reachDone(was: Binding | undefined, now: Binding) {
  const before = was?.bound ? was.reach : "instance";
  if (now.reach === "workers" && before !== "workers")
    return ` From now on Volvel does not connect to it: a worker of ${poolPhrase(now.readBy?.pool)} reads its tables, Test and health, once one is online. It is read-only.`;
  if (now.reach === "instance" && before === "workers")
    return " Volvel connects to it itself again: test it to see that it can.";
  return "";
}

/** Where a bound source points, in one line: the kind, the address, who signs in, the secret, the reach. */
export function describeBinding(binding: Binding): string {
  const connector = binding.connector ?? "postgres";
  const config = binding.config ?? {};
  const title = sourceConnector(connector).title;
  const port = config.port ?? sourceConnector(connector).defaultPort;
  const signIn = config.signIn as
    | { kind: string; user?: string; clientId?: string; tenantId?: string }
    | undefined;
  const who =
    signIn === undefined
      ? `as ${config.user}`
      : signIn.kind === "sql-login"
        ? `as ${signIn.user}`
        : signIn.kind === "azure-identity"
          ? `as the worker's Azure identity${signIn.clientId ? ` ${signIn.clientId}` : ""}`
          : `as the application ${signIn.clientId} of the Entra tenant ${signIn.tenantId}`;
  const tls =
    connector === "postgres"
      ? config.ssl === true
        ? "encrypted, certificate checked"
        : "not encrypted"
      : config.tls === "encrypt"
        ? "encrypted, certificate not checked"
        : "encrypted, certificate checked";
  const secret = secretName(connector, signInOf(config));
  const kept =
    signIn?.kind === "azure-identity"
      ? ""
      : ` ${secret[0]?.toUpperCase()}${secret.slice(1)} ${binding.hasPassword ? "set" : "not set"}.`;
  const reach =
    binding.reach === "workers"
      ? ` Reached only by workers of ${poolPhrase(binding.readBy?.pool)}, read-only.`
      : " Reached by Volvel itself.";
  return `${title}: ${config.database} on ${config.host}:${port}, ${who}; ${tls}.${kept}${reach}`;
}

/** `volvel sources bind <path>`: sets where the source points here, or changes only what is given. */
export async function bindSource(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: bindOptions });
  const path = onePath(positionals, "bind");
  for (const flag of ["password", "client-secret", "certificate"] as const) {
    if (values[flag] !== undefined) {
      throw new UsageError(
        `--${flag} is not taken: a secret on the command line stays in the shell's history and the list of processes. Give it with --password-stdin, --password-file <file> or --password-env <name>, or a certificate with --certificate-file <file>, or leave them out to be asked at the terminal.`,
      );
    }
  }
  if (values.connector !== undefined && !isSourceConnectorName(values.connector)) {
    throw new UsageError(
      `--connector is one of ${SOURCE_CONNECTOR_NAMES.join(", ")}, not "${values.connector}".`,
    );
  }
  if (values.reach !== undefined && values.reach !== "instance" && values.reach !== "workers") {
    throw new UsageError(`--reach is instance or workers, not "${values.reach}".`);
  }
  if (values.pool !== undefined && values["no-pool"]) {
    throw new UsageError("Give --pool <name> or --no-pool, not both.");
  }
  if (values.pool === "default") {
    throw new UsageError(
      "The default pool is not named: give --no-pool to leave the pool to the definition's `worker:`, else the default pool.",
    );
  }
  const secretFlags = SECRET_FLAGS.filter((flag) => values[flag] !== undefined);
  if (secretFlags.length > 1) {
    throw new UsageError(`Give one of ${flagList(secretFlags)}, not ${secretFlags.length}.`);
  }
  let port: number | undefined;
  try {
    port = values.port === undefined ? undefined : wholeNumber("--port", values.port, 1, 65535);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }

  const settings = await loadSettings(io.env);
  const { base } = await locate(settings, values.tenant, values.workspace);
  const was = await bindingAt(settings, base, path);
  const bound = was?.bound ? (was.connector ?? "postgres") : undefined;
  const connector: SourceConnectorName =
    (values.connector as SourceConnectorName | undefined) ??
    was?.declaredConnector ??
    bound ??
    "postgres";
  // Bound before for another kind of database: set up again, from nothing (as the console does).
  const again = bound !== undefined && bound !== connector;
  const kept = bound !== undefined && !again ? { ...(was?.config ?? {}) } : {};

  const signInWas = signInOf(kept);
  if (
    values["sign-in"] !== undefined &&
    !(SIGN_INS as readonly string[]).includes(values["sign-in"])
  ) {
    throw new UsageError(`--sign-in is one of ${SIGN_INS.join(", ")}, not "${values["sign-in"]}".`);
  }
  const signIn = (values["sign-in"] as SignInKind | undefined) ?? signInWas;
  const title = sourceConnector(connector).title;

  // A flag the kind of database does not take is refused, naming those it does.
  const takes = settingsTaken(connector, signIn);
  const extra = SETTING_FLAGS.filter((flag) => values[flag] !== undefined && !takes.includes(flag));
  if (extra.length > 0) {
    const what = connector === "sqlserver" ? `${title} signed in by ${signIn}` : title;
    throw new UsageError(`${what} does not take ${flagList(extra)}. It takes ${flagList(takes)}.`);
  }
  const secrets = secretsTaken(connector, signIn);
  const wrongSecret = secretFlags.filter((flag) => !secrets.includes(flag));
  if (wrongSecret.length > 0) {
    throw new UsageError(
      secrets.length === 0
        ? `The worker's Azure identity signs in with no secret: ${flagList(wrongSecret)} is not taken.`
        : `${title}${connector === "sqlserver" ? ` signed in by ${signIn}` : ""} takes its ${secretName(connector, signIn)} with ${flagList(secrets.filter((flag) => flag !== "no-password"))}, not ${flagList(wrongSecret)}.`,
    );
  }
  if (values.tls !== undefined && !tlsLevels(connector).includes(values.tls)) {
    throw new UsageError(
      `--tls for ${title} is ${tlsLevels(connector).join(" or ")}, not "${values.tls}".`,
    );
  }

  // The config: what is kept, with what was given over it. The route checks it whole.
  const config: Record<string, unknown> = { ...kept };
  if (values.host !== undefined) config.host = values.host;
  if (port !== undefined) config.port = port;
  if (values.database !== undefined) config.database = values.database;
  if (values.schema !== undefined) config.schema = values.schema;
  if (connector === "postgres") {
    if (values.user !== undefined) config.user = values.user;
    // A new binding is encrypted unless said otherwise, as the console's form starts. One set up
    // already keeps what it has: a stored binding with no `ssl` is not encrypted.
    if (values.tls !== undefined) config.ssl = values.tls === "verify";
    else if (bound === undefined || again) config.ssl = true;
  } else {
    if (values.tls !== undefined) config.tls = values.tls;
    if (connector === "mysql") {
      if (values.user !== undefined) config.user = values.user;
    } else {
      // Another way of signing in starts again: nothing of the one before is kept.
      const before = (signIn === signInWas ? (kept.signIn ?? {}) : {}) as Record<string, unknown>;
      const next: Record<string, unknown> = { ...before, kind: signIn };
      if (values.user !== undefined) next.user = values.user;
      if (values["entra-tenant"] !== undefined) next.tenantId = values["entra-tenant"];
      if (values["client-id"] !== undefined) next.clientId = values["client-id"];
      config.signIn = next;
    }
  }

  // What a new binding cannot go without, said as flags before the route says it as fields.
  const missing: string[] = [];
  for (const [field, flag] of [
    ["host", "--host"],
    ["database", "--database"],
  ] as const) {
    if (config[field] === undefined) missing.push(flag);
  }
  if (connector !== "sqlserver" && config.user === undefined) missing.push("--user");
  const signedIn = config.signIn as Record<string, unknown> | undefined;
  if (connector === "sqlserver" && signIn === "sql-login" && signedIn?.user === undefined)
    missing.push("--user");
  if (connector === "sqlserver" && (signIn === "entra-secret" || signIn === "entra-certificate")) {
    if (signedIn?.tenantId === undefined) missing.push("--entra-tenant");
    if (signedIn?.clientId === undefined) missing.push("--client-id");
  }
  if (missing.length > 0) {
    throw new UsageError(
      `${again ? `${path} was set up for ${sourceConnector(bound).title}: setting it up for ${title} needs` : bound ? `${path} needs` : `Connecting ${path} needs`} ${flagList(missing.map((flag) => flag.slice(2)))}.`,
    );
  }

  // The secret: given, kept, asked for at the terminal, or refused.
  let secret = await givenSecret(values, io);
  const none = values["no-password"] === true;
  const needsOne =
    connector === "sqlserver" && (signIn === "entra-secret" || signIn === "entra-certificate");
  const noSecret = connector === "sqlserver" && signIn === "azure-identity";
  const storedGoes =
    was?.hasPassword === true &&
    (again ||
      bound === undefined ||
      sourcePointsElsewhere(
        { connector: bound, config: kept as unknown as SourceConfig },
        { connector, config: config as unknown as SourceConfig },
      ));
  const storedKept = was?.hasPassword === true && !storedGoes;
  const name = secretName(connector, signIn);
  // What the stored secret is: what it was given for, before this change.
  const nameWas = secretName(bound ?? connector, signInWas);
  if (secret === undefined && !none && !noSecret && !storedKept) {
    const why = storedGoes
      ? again
        ? `The stored ${nameWas} was given for another kind of database, so it will not be sent to ${title}.`
        : connector === "sqlserver" && signIn !== signInWas
          ? `The way of signing in changed, so the stored ${nameWas} will not be sent. ${path} now needs its ${name}.`
          : `The ${connector === "sqlserver" && signIn !== "sql-login" ? "host, port, Entra tenant, client ID" : "host, port, user"} or encryption changed, so the stored ${nameWas} will not be sent there.`
      : undefined;
    if (io.secret && signIn !== "entra-certificate") {
      if (why) io.err(why);
      secret = await io.secret(
        needsOne
          ? `Client secret of ${String(signedIn?.clientId)}: `
          : `Password for ${String(signIn === "sql-login" && connector === "sqlserver" ? signedIn?.user : config.user)} (empty for none): `,
      );
      if (secret === "") {
        if (needsOne) throw new CliError(`${path} needs its client secret: nothing was changed.`);
        secret = undefined;
      }
    } else {
      const how =
        signIn === "entra-certificate" && connector === "sqlserver"
          ? "Give the certificate and its private key with --certificate-file <file>."
          : `Give it with --password-stdin, --password-file <file> or --password-env <name>${needsOne ? "" : ", or --no-password for a database that lets its user in without one"}.`;
      throw new CliError(`${why ?? `${path} needs its ${name}.`} ${how} Nothing was changed.`);
    }
  }

  const body: Record<string, unknown> = {
    // Postgres's is what the route takes when none is said, as the console sends it.
    ...(connector === "postgres" ? {} : { connector }),
    config,
    ...(secret !== undefined ? { password: secret } : none ? { password: null } : {}),
    ...(values.reach !== undefined ? { reach: values.reach } : {}),
    ...(values.pool !== undefined
      ? { pool: values.pool }
      : values["no-pool"]
        ? { pool: null }
        : {}),
  };
  const put = await request(settings.url, `${base}/data-source-bindings/${path}`, settings.token, {
    method: "PUT",
    body,
  });
  if (put.status !== 204) throw refusal(put, `set up ${path}`);
  const now = await bindingAt(settings, base, path);
  if (!now)
    throw new CliError(`${path} was set up, and is not listed: run volvel sources to see it.`);
  if (values.json) {
    io.out(JSON.stringify(now));
    return 0;
  }
  const done = again
    ? `${path} was set up again.`
    : bound !== undefined
      ? `${path} was changed.`
      : `${path} was connected.`;
  io.out(`${done}${reachDone(was, now)}`);
  io.out(describeBinding(now));
  if (now.setUpAgain) io.out(`! ${now.setUpAgain}`);
  return 0;
}

/** `volvel sources test <path>`: the binding's Test, from the instance or a worker of its pool. */
export async function testSource(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options });
  const path = onePath(positionals, "test");
  const settings = await loadSettings(io.env);
  const { base } = await locate(settings, values.tenant, values.workspace);
  const binding = await bindingAt(settings, base, path);
  if (!binding?.bound) {
    throw new CliError(
      `${path} is not set up in this workspace: there is nothing to test. Run volvel sources bind ${path} first.`,
    );
  }
  if (binding.reach === "workers" && !values.json) {
    io.out(`Asking a worker of ${poolPhrase(binding.readBy?.pool)}…`);
  }
  // A test changes nothing, so it is sent again when no answer comes. The instance's own refusal,
  // such as no worker online, is an answer.
  const ask = patientRequest(settings, io, {
    gaveUp: (happened, long) =>
      new Unfinished(
        `${happened} for ${long}, so this command does not know whether ${path} can be reached. Run it again when the instance answers.`,
      ),
  });
  const checked: ApiReply = await ask(`${base}/data-source-checks/${path}`, {
    method: "POST",
    body: {},
    changes: false,
    hurry: false,
    answers: (reply) => !isProxys(reply.status, reply.body),
  });
  if (checked.status === 503 && checked.body?.code === "no_worker") {
    const words = String(checked.body?.detail ?? "No worker of its pool is online.");
    if (values.json) io.out(JSON.stringify({ ok: false, code: "no_worker", problem: words }));
    else io.err(`${path}: ${words}`);
    return NO_WORKER_EXIT;
  }
  if (checked.status !== 200) throw refusal(checked, `test ${path}`);
  const result = checked.body as {
    ok: boolean;
    problem: string | null;
    latencyMs: number | null;
    checkedAt: string;
  };
  if (values.json) io.out(JSON.stringify(result));
  else if (result.ok)
    io.out(`${path}: reached${result.latencyMs !== null ? ` in ${result.latencyMs} ms` : ""}.`);
  else io.err(`${path}: ${result.problem ?? "not reached"}`);
  return result.ok ? 0 : 1;
}

/** `volvel sources unbind <path>`: removes the binding here, once confirmed. */
export async function unbindSource(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...options, yes: { type: "boolean" } },
  });
  const path = onePath(positionals, "unbind");
  const settings = await loadSettings(io.env);
  const { base } = await locate(settings, values.tenant, values.workspace);
  const binding = await bindingAt(settings, base, path);
  if (!binding?.bound) {
    throw new CliError(`${path} is not set up in this workspace: there is nothing to remove.`);
  }
  // The extracts that copy it, said before it goes: they fail until it is set up again.
  const schema = await request(settings.url, `${base}/data-source-schemas/${path}`, settings.token);
  const copiedBy =
    schema.status === 200
      ? [
          ...new Set(
            ((schema.body?.tables ?? []) as { copiedBy?: string[] }[]).flatMap(
              (table) => table.copiedBy ?? [],
            ),
          ),
        ].sort()
      : [];
  const copies =
    copiedBy.length > 0
      ? `It is copied by ${copiedBy.length === 1 ? "the extract" : "the extracts"} ${copiedBy.join(", ")}: ${copiedBy.length === 1 ? "it fails" : "they fail"} until it is set up again.`
      : undefined;
  if (!values.yes) {
    if (!io.confirm) {
      throw new UsageError(
        `Removing ${path} asks first, and there is no terminal to ask at. Give --yes to remove it.${copies ? ` ${copies}` : ""}`,
      );
    }
    if (copies) io.err(copies);
    const sure = await io.confirm(
      `Remove "${path}" from here? Scripts that use it will fail until it is set up again. Nothing in that database changes.`,
    );
    if (!sure) {
      io.err("Nothing was removed.");
      return 1;
    }
  }
  const removed = await request(
    settings.url,
    `${base}/data-source-bindings/${path}`,
    settings.token,
    { method: "DELETE" },
  );
  if (removed.status !== 204) throw refusal(removed, `remove ${path}`);
  if (values.json) {
    io.out(JSON.stringify({ path, removed: true, copiedBy }));
    return 0;
  }
  io.out(`${path} was removed from here. Nothing in that database changed.`);
  if (copies) io.out(copies);
  return 0;
}
