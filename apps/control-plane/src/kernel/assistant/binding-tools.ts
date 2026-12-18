/**
 * The assistant sets up a data source or a connection (#379, decision 0010, 5 and 11): it drafts
 * the resource when nothing declares it, and binds it to where it points, through the routes' own
 * code (`bindSourceAs`, `bindConnectionAs`) and with the person's own permissions.
 *
 * **The password never passes through the model.** The tool's input holds only what is not
 * secret: a data source's host, port, database and user; a connection's settings, with no
 * secret-named key. The card has a secure field, and what the person types there comes with Do
 * it, from the browser to this instance, as the call's `secret`: never in the input, so never
 * sent to a provider, kept in the conversation, returned or audited. The model is told only that
 * it was bound and what the check found, with the secret cut out of the check's words.
 *
 * `set_up_binding` has the effect `bind`: it waits on a card in both modes, because only the
 * person can type the password, and Auto never binds by itself. A host is reached only through
 * the egress guard, as from the console.
 */
import {
  isSourceConnectorName,
  PATH_PATTERN,
  type SourceConnectorName,
  sourceConnector,
  sourceConnectorTitle,
  sourceUser,
  validateJson,
} from "@volvel/manifest";
import type { Db } from "../audit.js";
import { bindSourceAs, checkSourceAs } from "../data/source-binding.js";
import {
  boundConnector,
  declaredConnector,
  POOL_NAME,
  pointsElsewhere,
  type SourceConfig,
  type SourceReach,
} from "../data/sources.js";
import { saveDraftAs } from "../drafts.js";
import { badRequest, conflict, HttpError } from "../errors.js";
import { addressChanged } from "../execution/bindings.js";
import {
  bindConnectionAs,
  connectionConfigSchema,
  connectionDeclaration,
  testConnectionAs,
} from "../execution/connection-binding.js";
import { isSecretKey, REDACTED } from "../execution/redact.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { codeSpan, literal } from "../tools/words.js";
import type { AssistantTool, Caller, ToolSource } from "./tools.js";

type Kind = "data_source" | "connection";

/** What every binding card says of the password (POLISH-010): where it goes, and where not. */
export const SECRET_STAYS =
  "Type the password on this card: it goes from your browser to this instance, sealed, and never to the assistant.";

/**
 * A SQL Server's other ways of signing in (decision 0025), said when its config does not fit
 * rather than in the tool's description, which every request carries.
 */
const SQLSERVER_SIGN_IN_WORDS =
  ' Its signIn is one of {kind: "sql-login", user}, {kind: "entra-secret" or "entra-certificate", tenantId, clientId} (a Microsoft Entra service principal; the person gives its secret or certificate on the card), or {kind: "azure-identity", clientId?} (the worker\'s own Azure identity, with reach "workers" only).';

/** How long Do it waits for a worker to test a connection, before saying the Test goes on. */
export const TEST_WAIT = { ms: 20_000 };

/** What the card draws its secure field from (#379): read by the console's `ActionCard`. */
export interface BindingProposal {
  binding: {
    kind: Kind;
    path: string;
    /** The connection's connector: `http`, `smtp`, `oauth2` or a connector resource's path. */
    connector: string;
    /** A secret is stored now. */
    stored: boolean;
    /** Leaving the field empty keeps the stored one: it still points the same way. */
    keepsStored: boolean;
    /**
     * How a SQL Server data source signs in (decision 0025): the card names its secret by it (a
     * password, a client secret or a certificate), and draws none for the worker's Azure identity.
     */
    signIn?: string;
  };
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** `text` with every copy of `secret` cut out: a check's words never carry what was typed. */
export const withoutSecret = (text: string, secret: string | undefined) =>
  secret && secret.length >= 4 ? text.split(secret).join(REDACTED) : text;

export const bindingTools: ToolSource = async (kernel, caller, workspace) => {
  if (!workspace) return [];
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const kinds: Kind[] = [];
  if (await caller.allowed("data_source:write", at)) kinds.push("data_source");
  if (await caller.allowed("connection:write", at)) kinds.push("connection");
  return kinds.length > 0 ? [setUpBinding(kernel, caller, workspace, kinds)] : [];
};

function setUpBinding(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
  kinds: Kind[],
): AssistantTool {
  const db = kernel.db as Db;
  const where = { tenantId: workspace.tenantId, workspaceId: workspace.id };

  /** What the call will do, checked without writing: the card's words and its field. */
  const prepare = async (input: Record<string, unknown>) => {
    const kind = input.kind as Kind;
    const path = String(input.path);
    const config = (input.config ?? {}) as Record<string, unknown>;
    if (!kinds.includes(kind)) {
      throw new HttpError(
        403,
        "forbidden",
        `You may not set up a ${kind === "data_source" ? "data source" : "connection"} in \`${workspace.slug}\`: that needs \`${kind}:write\`.`,
      );
    }
    const secretKeys = Object.keys(config).filter(isSecretKey);
    if (secretKeys.length > 0) {
      throw badRequest(
        `Leave ${secretKeys.map((key) => `\`${key}\``).join(", ")} out of the config: a password, token or key is never given to you. The person types it on the card.`,
      );
    }
    const workspaceRow = await db
      .selectFrom("workspace")
      .select("type")
      .where("id", "=", workspace.id)
      .executeTakeFirstOrThrow();
    // What is at the path now, deployed or drafted, of any kind.
    const [deployed, drafted] = await Promise.all([
      db
        .selectFrom("resource")
        .select(["kind", "body"])
        .where("workspace_id", "=", workspace.id)
        .where("path", "=", path)
        .executeTakeFirst(),
      db
        .selectFrom("resource_draft")
        .select(["kind", "deleted", "body"])
        .where("workspace_id", "=", workspace.id)
        .where("path", "=", path)
        .executeTakeFirst(),
    ]);
    const there = drafted && !drafted.deleted ? drafted.kind : deployed?.kind;
    if (there && there !== kind) {
      throw conflict(`\`${path}\` is a ${there.replaceAll("_", " ")} here. Choose another path.`);
    }

    if (kind === "data_source") {
      // The kind of database: what declares it here, drafted or deployed, else what was asked.
      const declaration = drafted && !drafted.deleted ? drafted : deployed;
      const connector: SourceConnectorName =
        there === kind
          ? declaredConnector(declaration?.body)
          : isSourceConnectorName(input.connector)
            ? input.connector
            : "postgres";
      const described = sourceConnector(connector);
      const issues = validateJson(described.configSchema, config);
      if (issues.length > 0) {
        const takes = Object.keys(
          (described.configSchema as { properties: Record<string, unknown> }).properties,
        );
        throw badRequest(
          `The data source's config does not fit a ${described.title} database: ${issues
            .slice(0, 5)
            .map((issue) => `${issue.path || "config"} ${issue.message}`)
            .join(
              "; ",
            )}. It takes ${takes.join(", ")}.${connector === "sqlserver" ? SQLSERVER_SIGN_IN_WORDS : ""}`,
        );
      }
      const existing = await db
        .selectFrom("data_source_binding")
        .select(["config", "credential", "connector"])
        .where("workspace_id", "=", workspace.id)
        .where("path", "=", path)
        .executeTakeFirst();
      const now = config as unknown as SourceConfig;
      const stored = Boolean(existing?.credential);
      const keepsStored =
        stored &&
        existing !== undefined &&
        !pointsElsewhere(existing.config as unknown as SourceConfig, now, {
          was: boundConnector(existing),
          now: connector,
        });
      const encrypted = connector === "postgres" ? (now as { ssl?: boolean }).ssl === true : true;
      // Who reaches it (decision 0024 §1): left out, as it is now.
      const reach =
        input.reach === "workers" || input.reach === "instance" ? input.reach : undefined;
      const pool = typeof input.pool === "string" && input.pool !== "" ? input.pool : undefined;
      if (pool !== undefined && (!POOL_NAME.test(pool) || pool === "default")) {
        throw badRequest(
          `\`${pool}\` is not a pool a data source can name: lowercase letters, digits and dashes, and not \`default\` (leave it out for the default pool).`,
        );
      }
      return {
        kind,
        path,
        config,
        connector,
        reach,
        pool,
        declared: there === kind,
        dev: workspaceRow.type === "dev",
        existing: existing !== undefined,
        stored,
        keepsStored,
        signIn:
          connector === "sqlserver"
            ? String((now as { signIn?: { kind?: unknown } }).signIn?.kind ?? "")
            : undefined,
        // What the model gave is shown as it is on the card, never drawn as Markdown.
        where: `${connector === "postgres" ? "" : `the ${sourceConnectorTitle(connector)} database `}${literal(`${now.host}:${now.port ?? described.defaultPort}/${now.database}`)} as ${codeSpan(String(sourceUser(now)))}${encrypted ? ", encrypted" : ""}${reach === "workers" ? `, reached only through workers${pool ? ` of the ${codeSpan(String(pool))} pool` : ""}, read-only` : ""}`,
      };
    }

    const declared = await connectionDeclaration(kernel, workspace.id, "connection", path);
    const connector =
      declared?.name ?? (typeof input.connector === "string" ? input.connector : "http");
    const schema = await connectionConfigSchema(
      kernel,
      workspace.id,
      "connection",
      path,
      declared ?? { name: connector, connectors: await connectorsHere() },
    );
    const issues = validateJson(schema, config);
    if (issues.length > 0) {
      const properties = Object.entries(
        ((schema as { properties?: Record<string, { title?: string }> }).properties ??
          {}) as Record<string, { title?: string }>,
      ).map(([key, one]) => (one.title ? `${key} (${one.title})` : key));
      throw badRequest(
        `The config does not fit the \`${connector}\` connector: ${issues
          .slice(0, 5)
          .map((issue) => `${issue.path || "config"} ${issue.message}`)
          .join("; ")}. It takes: ${properties.join(", ")}.`,
      );
    }
    const existing = await db
      .selectFrom("connection_binding")
      .select(["config", "credential"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst();
    const stored = Boolean(existing?.credential);
    const keepsStored = stored && !addressChanged(existing?.config, config);
    const address = [config.baseUrl, config.host].find((one) => typeof one === "string");
    return {
      kind,
      path,
      config,
      connector,
      declared: declared !== undefined,
      signIn: undefined,
      dev: workspaceRow.type === "dev",
      existing: existing !== undefined,
      stored,
      keepsStored,
      where: address
        ? codeSpan(String(address))
        : `the ${codeSpan(connector)} connector's settings`,
    };
  };

  /** The connector resources here, deployed or drafted, for a connection nothing declares yet. */
  const connectorsHere = async () => {
    const [deployed, drafted] = await Promise.all([
      db
        .selectFrom("resource")
        .select(["kind", "path", "body"])
        .where("workspace_id", "=", workspace.id)
        .where("kind", "=", "connector")
        .execute(),
      db
        .selectFrom("resource_draft")
        .select(["kind", "path", "body"])
        .where("workspace_id", "=", workspace.id)
        .where("kind", "=", "connector")
        .where("deleted", "=", false)
        .execute(),
    ]);
    return [...drafted, ...deployed];
  };

  /** Whether a draft of the resource is saved with the binding: nothing declares it, in dev. */
  const draftsIt = async (prepared: Awaited<ReturnType<typeof prepare>>) =>
    !prepared.declared && prepared.dev && (await caller.allowed("resource:write", where));

  return {
    name: "set_up_binding",
    effect: "bind",
    permission: kinds.map((kind) => `${kind}:write`).join(" or "),
    takesSecret: true,
    // Offered with either permission (#390). Each kind is checked again at the call, and saving the
    // draft of a new one needs `resource:write` there, not to be offered the tool.
    needs: { any: ["data_source:write", "connection:write"] },
    description:
      'Sets up a data source (an outside database) or a connection here: drafts it if nothing declares it, and binds it. A data source\'s config is {host, port, database, user, schema, ssl}; MySQL: no schema; SQL Server: signIn {kind: "sql-login", user} for user; both: tls "verify"|"encrypt" for ssl. A connection\'s is its connector\'s settings. Never pass or ask for a password, token or key: the person types it on the card.',
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: kinds },
        path: { type: "string", pattern: PATH_PATTERN, maxLength: 255 },
        config: { type: "object" },
        connector: {
          type: "string",
          maxLength: 255,
          description:
            "A new connection's connector: http (default), smtp, oauth2 or a connector's path; a new data source's: postgres (default), mysql or sqlserver.",
        },
        description: { type: "string", maxLength: 500 },
        // A data source's (decision 0024), said once in the description: kept short, as every
        // request carries it.
        reach: { enum: ["instance", "workers"] },
        pool: { type: "string", maxLength: 63 },
      },
      required: ["kind", "path", "config"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const prepared = await prepare(input);
      const noun = prepared.kind === "data_source" ? "data source" : "connection";
      const drafts = await draftsIt(prepared);
      const first = drafts
        ? `Save a draft of the ${noun} \`${prepared.path}\`, and bind it`
        : prepared.existing
          ? `Change the binding of the ${noun} \`${prepared.path}\``
          : `Bind the ${noun} \`${prepared.path}\``;
      const kept = prepared.keepsStored
        ? " Leave the password empty to keep the stored one."
        : prepared.stored
          ? " The stored password was given for the old address, so it is dropped unless you type it again."
          : "";
      const after =
        prepared.connector === "oauth2"
          ? " Then a person authorizes it on its page."
          : prepared.kind === "data_source"
            ? " Then it is checked."
            : " Then a worker tests it.";
      const undeclared =
        !prepared.declared && !drafts
          ? ` Nothing here declares it yet: nothing uses it until a deploy${prepared.dev ? "" : " or a promotion"} does.`
          : "";
      const proposal: BindingProposal = {
        binding: {
          kind: prepared.kind,
          path: prepared.path,
          connector: prepared.connector,
          stored: prepared.stored,
          keepsStored: prepared.keepsStored,
          ...(prepared.signIn ? { signIn: prepared.signIn } : {}),
        },
      };
      return {
        summary: `${first} in \`${workspace.slug}\` to ${prepared.where}.${undeclared} ${SECRET_STAYS}${kept}${after}`,
        diff: proposal as unknown as Record<string, never>,
      };
    },
    call: async (input, options) => {
      const prepared = await prepare(input);
      const secret = options?.secret;
      const at = { ...where, path: prepared.path };
      const mutate = caller.mutate;
      let drafted = false;
      if (await draftsIt(prepared)) {
        await saveDraftAs(kernel, caller, workspace, {
          kind: prepared.kind,
          schemaVersion: 1,
          path: prepared.path,
          body: {
            connector: prepared.connector,
            ...(typeof input.description === "string" && input.description.trim() !== ""
              ? { description: input.description }
              : {}),
          },
          create: true,
        });
        drafted = true;
      }
      const answer: Record<string, unknown> = {
        kind: prepared.kind,
        path: prepared.path,
        bound: true,
        ...(drafted ? { drafted: true } : {}),
        // Whether one was typed, never what.
        password: secret ? "typed by the person" : prepared.keepsStored ? "kept" : "none",
      };
      if (prepared.kind === "data_source") {
        await bindSourceAs(
          kernel,
          mutate,
          at,
          prepared.config as unknown as SourceConfig,
          secret ?? undefined,
          prepared.connector as SourceConnectorName,
          { reach: prepared.reach as SourceReach | undefined, pool: prepared.pool },
        );
        let result: Awaited<ReturnType<typeof checkSourceAs>>;
        try {
          result = await checkSourceAs(kernel, mutate, at);
        } catch (error) {
          // A source only workers reach, with none of its pool online: bound, and not checked.
          if (error instanceof HttpError && error.problemCode === "no_worker") {
            return { ...answer, check: `not checked: ${error.message}` };
          }
          throw error;
        }
        return {
          ...answer,
          check: result.ok
            ? "passed"
            : `failed: ${withoutSecret(result.problem ?? "It could not be reached.", secret)}`,
        };
      }
      await bindConnectionAs(
        kernel,
        mutate,
        at,
        prepared.config,
        secret ?? undefined,
        prepared.connector,
      );
      if (prepared.connector === "oauth2") {
        return { ...answer, check: "not tested: a person authorizes it on its page first" };
      }
      const task = await testConnectionAs(kernel, mutate, at);
      return { ...answer, check: await testWords(db, task.id, secret) };
    },
  };
}

/** What a connection's Test found, once a worker ended it, or that it goes on. */
async function testWords(db: Db, taskId: string, secret: string | undefined): Promise<string> {
  const until = Date.now() + TEST_WAIT.ms;
  while (Date.now() < until) {
    const task = await db
      .selectFrom("task")
      .select(["status", "subject", "workspace_id"])
      .where("id", "=", taskId)
      .executeTakeFirst();
    if (task && (task.status === "succeeded" || task.status === "failed")) {
      const health = await db
        .selectFrom("health_check")
        .select(["ok", "problem"])
        .where("workspace_id", "=", task.workspace_id)
        .where("kind", "=", "connection")
        .where("path", "=", task.subject ?? "")
        .executeTakeFirst();
      if (health?.ok) return "passed";
      return `failed: ${withoutSecret(health?.problem ?? "No worker could test it.", secret)}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return `not finished after ${plural(TEST_WAIT.ms / 1000, "second")}: the Test goes on, and its page shows what it finds`;
}
