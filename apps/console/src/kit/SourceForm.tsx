/**
 * The one form that binds a data source (#598, POLISH-002, POLISH-013): its fields per kind of
 * database (decision 0023 §2), SQL Server's ways of signing in (decision 0025), who reaches it
 * (decision 0024), and what it sends. Every place that binds a source draws it from here:
 *
 * - the Data sources list's Connect database and each row's Connect (`screens/Data.tsx`);
 * - a bound source's Change and Set up again, on its row and its page (`screens/Data.tsx`);
 * - the extract editor's source that is not set up yet (`pipelines/ExtractEditor.tsx`);
 * - the assistant's binding card, for the name of its one secret (`assistant/ActionCard.tsx`).
 */
import {
  SOURCE_TLS_LEVELS,
  type SourceConfig,
  type SourceConnectorName,
  SQLSERVER_SIGN_IN_TITLES,
  SQLSERVER_SIGN_INS,
  type SqlServerSignIn,
  type SqlServerSignInKind,
  signInSecretName,
  sourceConnector,
  sourceIdentity,
  sourcePointsElsewhere,
  sourceReadOnlyWords,
  sourceUser,
} from "@volvel/manifest";
import { Button, Notice, SelectField } from "@volvel/ui";
import { useId, useState } from "react";
import { ApiError, api } from "../api.ts";
import { type CreateConfig, CreateDialog } from "../ListScreen.tsx";
import { useNeeds } from "./Can.tsx";
import { SOURCE_PASSWORD } from "./credentialWords.ts";
import type { Health } from "./health.tsx";
import { SecretField } from "./SecretField.tsx";
import { Time } from "./Time.tsx";

export interface SourceBinding {
  path: string;
  description: string;
  /** Some resource of the workspace declares it, so there is a declaration to edit. */
  defined: boolean;
  bound: boolean;
  /** Declared by a workspace linked to this one: it arrives with the next promotion. */
  arrives?: boolean;
  /** The kind of database its binding here was made for. An older instance does not say: Postgres. */
  connector?: SourceConnectorName | null;
  /** The kind of database its definition declares. */
  declaredConnector?: SourceConnectorName | null;
  /** Why the binding is not used until it is set up again, when it was made for another kind. */
  setUpAgain?: string | null;
  /** Who reaches it here (decision 0024): Volvel itself, or only workers of its pool. */
  reach?: SourceReach | null;
  /** The pool its binding here names. Null: its definition's, else the default pool. */
  pool?: string | null;
  /** The pool of workers that reads it here, and who names it. */
  readBy?: { pool: string | null; by: "binding" | "definition" | "default" };
  /** For a source only workers reach: whether a worker of its pool is online to read it. */
  workers?: { online: boolean; lastSeenAt: string | null } | null;
  health?: Health | null;
  config: {
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    schema?: string;
    ssl?: boolean;
    tls?: "verify" | "encrypt";
    signIn?: SqlServerSignIn;
  } | null;
  hasPassword: boolean;
  /** When the stored password or secret was set, and by whom. Null when none is stored. */
  credentialSetAt?: string | null;
  credentialSetBy?: string | null;
}

/** The kind of database a source's form is for: what declares it, else what it was set up for. */
export const formConnector = (
  row: Pick<SourceBinding, "declaredConnector" | "connector"> | undefined,
): SourceConnectorName => row?.declaredConnector ?? row?.connector ?? "postgres";

/** Who reaches a data source (decision 0024): Volvel itself, or only workers of its pool. */
export type SourceReach = "instance" | "workers";

/** Whether a source is reached only by workers here. */
export const byWorkers = (row: Pick<SourceBinding, "reach"> | undefined) =>
  row?.reach === "workers";

/** What a pool is called in a sentence. */
export const poolPhrase = (pool: string | null | undefined) =>
  pool ? `the "${pool}" pool` : "the default pool";

/** The pool a definition names, shown where the binding's own is left empty. */
export const declaredPool = (row: Pick<SourceBinding, "readBy"> | undefined) =>
  row?.readBy?.by === "definition" ? (row.readBy.pool ?? null) : null;

/** What is said once a source's reach was set: what happens next (decision 0024 §1). */
export function reachDone(
  was: Pick<SourceBinding, "reach" | "readBy"> | undefined,
  values: Record<string, string>,
) {
  const now: SourceReach = values.reach === "workers" ? "workers" : "instance";
  const pool = values.pool?.trim() || declaredPool(was) || null;
  if (now === "workers" && !byWorkers(was))
    return ` From now on Volvel does not connect to it: a worker of ${poolPhrase(pool)} reads its tables, Test and health, once one is online. It is read-only.`;
  if (now === "instance" && byWorkers(was))
    return " Volvel connects to it itself again: test it to see that it can.";
  return "";
}

/**
 * What a MySQL or SQL Server binding's form says first (POLISH-009, POLISH-010): Volvel only
 * reads it, in the words a refused write and its table's page use.
 */
export const readOnlyNote = (connector: SourceConnectorName) =>
  `${sourceReadOnlyWords(connector)} Extracts, browsing, widgets and the assistant read it; nothing writes to it.`;

/** How a SQL Server is signed in to, from a form's values: a SQL login unless another is chosen. */
const signInKind = (values: Record<string, string | undefined>): SqlServerSignInKind =>
  (SQLSERVER_SIGN_INS as readonly string[]).includes(values.signIn ?? "")
    ? (values.signIn as SqlServerSignInKind)
    : "sql-login";

/**
 * Each way of signing in as the choice names it: short enough for a phone's select (POLISH-005).
 * The hint under it says the rest, Microsoft's whole name included.
 */
const SIGN_IN_LABELS: Record<SqlServerSignInKind, string> = {
  "sql-login": SQLSERVER_SIGN_IN_TITLES["sql-login"],
  "entra-secret": "Entra service principal, secret",
  "entra-certificate": "Entra service principal, certificate",
  "azure-identity": SQLSERVER_SIGN_IN_TITLES["azure-identity"],
};

/** What each way of signing in to a SQL Server means, said under the choice while it is chosen. */
const SIGN_IN_HINTS: Record<SqlServerSignInKind, string> = {
  "sql-login":
    "A login made on the server (CREATE LOGIN), and its password. A login that may only read is safest.",
  "entra-secret":
    "An app registered in Microsoft Entra ID, made a user of the database (CREATE USER … FROM EXTERNAL PROVIDER), signing in with one of its client secrets. Volvel asks Entra for a token; the secret never leaves this instance.",
  "entra-certificate":
    "An app registered in Microsoft Entra ID, made a user of the database, signing in with a certificate uploaded to its registration. Volvel asks Entra for a token; the certificate never leaves this instance.",
  "azure-identity":
    "The managed identity of the Azure machine the worker runs on, made a user of the database. Nothing secret is stored here. Only for a source that only workers reach.",
};

/** Whether a way of signing in is a Microsoft Entra service principal's: a tenant, an app and a secret. */
const servicePrincipal = (kind: string | undefined) =>
  kind === "entra-secret" || kind === "entra-certificate";

/** The form's field that holds the secret of a way of signing in, if it keeps one. */
const secretField = (
  connector: SourceConnectorName,
  values: Record<string, string | undefined>,
): "password" | "clientSecret" | "certificate" | undefined => {
  if (connector !== "sqlserver") return "password";
  const kind = signInKind(values);
  return kind === "entra-secret"
    ? "clientSecret"
    : kind === "entra-certificate"
      ? "certificate"
      : kind === "azure-identity"
        ? undefined
        : "password";
};

/**
 * What a binding's secret is called, and what to say of it, by how it signs in: the form's field
 * and the assistant's binding card say the same (POLISH-013). None for the worker's Azure identity.
 */
export function sourceSecretWords(
  signIn: string | undefined,
): { label: string; hint: string } | undefined {
  if (signIn === "azure-identity") return undefined;
  if (signIn === "entra-secret")
    return {
      label: "Client secret",
      hint: "One of the app's client secrets, from its registration's Certificates & secrets. Its value, not its ID.",
    };
  if (signIn === "entra-certificate")
    return {
      label: "Certificate",
      hint: "The certificate uploaded to the app's registration and its private key, unencrypted, as PEM text in one file (at most 16 KB).",
    };
  return SOURCE_PASSWORD;
}

/** A setting of a SQL Server's sign-in, as its schema checks it (POLISH-011). */
function signInPattern(kind: SqlServerSignInKind, key: "tenantId" | "clientId"): RegExp {
  const schema = sourceConnector("sqlserver").configSchema as {
    properties: {
      signIn: {
        oneOf?: { properties: Record<string, { const?: string; pattern?: string }> }[];
      };
    };
  };
  const one = schema.properties.signIn.oneOf?.find(
    (option) => option.properties.kind?.const === kind,
  );
  const pattern = one?.properties[key]?.pattern;
  return pattern ? new RegExp(pattern) : /.*/;
}

/**
 * A SQL Server's sign-in settings, checked as its schema does, each problem said at its field in
 * words that say where the value is found: the schema's own would say "must match oneOf".
 */
function checkSignIn(connector: SourceConnectorName, values: Record<string, string | undefined>) {
  if (connector !== "sqlserver") return;
  const kind = signInKind(values);
  const errors: { path: string; message: string }[] = [];
  const at = (name: string, message: string) => errors.push({ path: `/body/${name}`, message });
  if (kind === "entra-secret" || kind === "entra-certificate") {
    const tenant = values.tenantId?.trim() ?? "";
    const client = values.clientId?.trim() ?? "";
    if (!signInPattern(kind, "tenantId").test(tenant))
      at(
        "tenantId",
        "Not a GUID or a domain. Copy the Directory (tenant) ID from the app registration's Overview.",
      );
    if (!signInPattern(kind, "clientId").test(client))
      at(
        "clientId",
        "Not a GUID. Copy the Application (client) ID from the app registration's Overview.",
      );
  }
  if (kind === "azure-identity") {
    const client = values.identityClientId?.trim() ?? "";
    if (client && !signInPattern(kind, "clientId").test(client))
      at(
        "identityClientId",
        "Not a GUID. Copy the identity's client ID from its Overview in the Azure portal, or leave it empty.",
      );
    if (values.reach !== "workers")
      at(
        "signIn",
        "The worker's Azure identity signs in only from a worker of your own running in Azure: set Reached by to Workers only, with the pool of those workers.",
      );
  }
  if (errors.length > 0)
    throw new ApiError(400, { detail: "Check the fields marked.", errors: errors });
}

/** When a bound source's secret was set, by whom, and whether the form's values still keep it. */
interface SecretSet {
  setAt?: string | null | undefined;
  setBy?: string | null | undefined;
  keeps: (values: Record<string, string>) => boolean;
}

/**
 * A secret field drawn as every stored secret is (kit/SecretField.tsx, POLISH-002): "Stored ·
 * set … by …" with Replace while the stored one is kept; a plain field otherwise.
 */
function storedSecret(
  label: string,
  name: string,
  set: SecretSet | undefined,
  hint?: string,
): Partial<CreateConfig["fields"][number]> {
  if (!set) return {};
  return {
    render: ({ value, values, error, onChange }) => (
      <div className="flex min-w-0 flex-col gap-1">
        <SecretField
          label={label}
          name={name}
          stored={set.keeps(values)}
          setAt={set.setAt}
          setBy={set.setBy}
          value={value}
          onChange={onChange}
          {...(hint && !set.keeps(values) ? { hint } : {})}
        />
        {error ? (
          <span role="alert" className="text-meta text-danger">
            {error}
          </span>
        ) : null}
      </div>
    ),
  };
}

/** The certificate stored for a bound SQL Server, as its thumbprint and end date say it. */
type StoredCertificate = { thumbprint?: string; notAfter?: string };

/**
 * Reads a certificate file as PEM text, its line breaks kept: the field holds the text, as a
 * password field would, and never shows it. The binding form and the assistant's card use it.
 */
export function CertificateField({
  value,
  error,
  stored,
  disabled = false,
  after = "",
  setAt,
  setBy,
  onChange,
}: {
  value: string;
  error: string | undefined;
  /** A certificate is stored and kept unless one is chosen; what is known of it, when anything. */
  stored: StoredCertificate | undefined;
  disabled?: boolean;
  /** Said after the field's own hint. */
  after?: string;
  /** When the stored one was set, and by whom. */
  setAt?: string | null | undefined;
  setBy?: string | null | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [file, setFile] = useState<string>();
  const words = sourceSecretWords("entra-certificate") as { label: string; hint: string };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-body-sm font-medium">
        {words.label}
      </label>
      <input
        id={id}
        type="file"
        name="certificate"
        accept=".pem,.crt,.cer,.key,text/plain,application/x-pem-file"
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        {...(error ? { "aria-invalid": true } : {})}
        className="min-w-0 text-body-sm [overflow-wrap:anywhere] file:mr-3 file:rounded-control file:border file:border-line-control file:bg-field file:px-3 file:py-1.5 file:text-ink"
        onChange={async (event) => {
          const chosen = event.currentTarget.files?.[0];
          setFile(chosen?.name);
          onChange(chosen ? await chosen.text() : "");
        }}
      />
      <span id={`${id}-hint`} className="text-meta text-ink-muted [overflow-wrap:anywhere]">
        {value && file
          ? `${file} is read, and sent sealed when this is saved. `
          : stored
            ? "Choose a file only to replace the stored certificate. "
            : ""}
        {words.hint} A .pfx file is turned into one with:{" "}
        <span className="font-mono">openssl pkcs12 -in app.pfx -out app.pem -nodes</span>.{after}
      </span>
      {stored?.thumbprint && !value ? (
        <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">
          Stored: thumbprint (SHA-256) <span className="font-mono">{stored.thumbprint}</span>
          {stored.notAfter ? (
            <>
              , runs out <Time value={stored.notAfter} />
            </>
          ) : null}
          {setAt ? (
            <>
              ; set <Time value={setAt} mode="ago" />
              {setBy ? ` by ${setBy}` : ""}
            </>
          ) : null}
          .
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-meta text-danger">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** What the form says above its fields, while the kind of database it is for is one Volvel only reads. */
function ReadOnlyLine({ connector }: { connector: SourceConnectorName }) {
  return <Notice tone="info">{readOnlyNote(connector)}</Notice>;
}

/**
 * The fields of a source's form, for the kind of database `connectorOf` says (decision 0023 §2):
 * MySQL has no schema and is always encrypted; SQL Server is always encrypted and signs in with a
 * SQL login, a Microsoft Entra service principal or the worker's Azure identity (decision 0025).
 * `fixed` is the kind when the form is for one source, so the defaults can be shown in place.
 */
export function sourceFields(
  connectorOf: (values: Record<string, string>) => SourceConnectorName,
  options: {
    fixed?: SourceConnectorName | undefined;
    /** The pool its definition names, shown in place of an empty pool. */
    definitionPool?: string | null | undefined;
    /** The certificate stored now, for a bound SQL Server signed in to with one. */
    certificate?: StoredCertificate | undefined;
    /** A secret is stored now, so leaving its field empty may keep it. */
    stored?: boolean | undefined;
    /**
     * For a bound source: when its secret was set and by whom, and whether the form's values
     * still keep it (the same way of signing in, pointing the same way). While they do, the
     * secret's field says "Stored · set … by …" with Replace, as every stored secret does.
     */
    setSecret?: SecretSet | undefined;
  } = {},
): CreateConfig["fields"] {
  const { fixed, definitionPool, certificate, stored = false, setSecret } = options;
  const one = fixed ? sourceConnector(fixed) : undefined;
  const sqlserver = (values: Record<string, string>) => connectorOf(values) === "sqlserver";
  const signingIn = (values: Record<string, string>) =>
    sqlserver(values) ? signInKind(values) : undefined;
  // A service principal: its tenant and app. The worker's Azure identity has neither.
  const entra = (values: Record<string, string>) => servicePrincipal(signingIn(values));
  const password = sourceSecretWords("sql-login") as { label: string; hint: string };
  const secret = sourceSecretWords("entra-secret") as { label: string; hint: string };
  return [
    {
      // Said where it acts, before anything is typed (POLISH-010): not a field, a line.
      name: "readOnly",
      label: "Read-only",
      when: (values) => connectorOf(values) !== "postgres",
      render: ({ values }) => <ReadOnlyLine connector={connectorOf(values)} />,
    },
    { name: "host", label: "Host", placeholder: "db.example.com" },
    {
      name: "port",
      label: "Port",
      type: "number",
      required: false,
      ...(one
        ? { placeholder: String(one.defaultPort) }
        : { hint: "Left empty: 5432 for PostgreSQL, 3306 for MySQL, 1433 for SQL Server." }),
    },
    {
      name: "database",
      label: "Database",
      ...(fixed === "mysql"
        ? { hint: "Its tables are the ones offered: a MySQL database is its own schema." }
        : {}),
    },
    {
      name: "schema",
      label: "Schema",
      required: false,
      when: (values) => connectorOf(values) !== "mysql",
      ...(one?.defaultSchema
        ? { placeholder: one.defaultSchema, hint: "The schema whose tables are offered." }
        : {
            hint: "The schema whose tables are offered. Left empty: public for PostgreSQL, dbo for SQL Server.",
          }),
    },
    {
      // Decision 0024: said by the binding, never guessed from failures. Asked before how it
      // signs in: the worker's Azure identity is offered only to a source only workers reach.
      name: "reach",
      label: "Reached by",
      initial: "instance",
      options: [
        {
          value: "instance",
          label: "This instance",
          hint: "Volvel connects to it itself, behind its egress guard: its tables and rows are read here.",
        },
        {
          value: "workers",
          label: "Workers only",
          hint: "Only a worker on the database's own network reaches it. Volvel never connects to it: its tables, Test and health go through a worker of its pool, and it is read-only.",
        },
      ],
    },
    {
      name: "pool",
      label: "Worker pool",
      required: false,
      placeholder: definitionPool ?? "default",
      hint: definitionPool
        ? `The pool of workers that reads it in this workspace. Left empty: "${definitionPool}", the one its definition names.`
        : "The pool of workers that reads it in this workspace, for extracts and, when only workers reach it, everything else. Left empty: the pool its definition names, else the default pool.",
    },
    {
      // Decision 0025: NTLM is never offered; no Windows account in this version.
      name: "signIn",
      label: "Sign in with",
      initial: "sql-login",
      when: sqlserver,
      render: ({ value, values, error, onChange }) => {
        const kind = signInKind({ signIn: value });
        const workers = values.reach === "workers";
        // Offered while only workers reach it; kept in the list while chosen, so a change of
        // Reached by is said at this field rather than lost.
        const offered = SQLSERVER_SIGN_INS.filter(
          (option) => option !== "azure-identity" || workers || kind === "azure-identity",
        );
        return (
          <SelectField
            name="signIn"
            label="Sign in with"
            value={kind}
            options={offered.map((option) => ({
              value: option,
              label: SIGN_IN_LABELS[option],
            }))}
            hint={`${SIGN_IN_HINTS[kind]}${workers ? "" : " The worker's Azure identity is offered when Reached by is Workers only."}`}
            {...(error ? { error } : {})}
            onChange={onChange}
          />
        );
      },
    },
    {
      name: "user",
      label: fixed === "sqlserver" ? "SQL login" : "User",
      when: (values) => !sqlserver(values) || signingIn(values) === "sql-login",
      // Decision 0018: an extract hands the password to a worker of this workspace for its read.
      hint: "For a source that extract models copy from, a user that may only read (select) is safest: a worker is given its password for each copy.",
    },
    {
      name: "password",
      label: password.label,
      type: "password",
      required: false,
      when: (values) => !sqlserver(values) || signingIn(values) === "sql-login",
      ...storedSecret(password.label, "password", setSecret),
    },
    {
      name: "tenantId",
      label: "Directory (tenant) ID",
      when: entra,
      placeholder: "72f988bf-86f1-41af-91ab-2d7cd011db47",
      hint: "The Microsoft Entra tenant the app is registered in: a GUID, or its domain such as contoso.onmicrosoft.com.",
    },
    {
      name: "clientId",
      label: "Application (client) ID",
      when: entra,
      placeholder: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
      hint: "On the app registration's Overview. The app must be a user of the database, with read access.",
    },
    {
      name: "clientSecret",
      label: secret.label,
      type: "password",
      // An app always signs in with one: asked for unless one is stored.
      required: !stored,
      when: (values) => signingIn(values) === "entra-secret",
      hint: secret.hint,
      ...storedSecret(secret.label, "clientSecret", setSecret, secret.hint),
    },
    {
      name: "certificate",
      label: "Certificate",
      when: (values) => signingIn(values) === "entra-certificate",
      render: ({ value, error, onChange }) => (
        <CertificateField
          value={value}
          error={error}
          stored={certificate}
          setAt={setSecret?.setAt}
          setBy={setSecret?.setBy}
          onChange={onChange}
        />
      ),
    },
    {
      name: "identityClientId",
      label: "Identity's client ID",
      required: false,
      when: (values) => signingIn(values) === "azure-identity",
      placeholder: "system-assigned",
      hint: "For a user-assigned identity, its client ID (a GUID). Left empty: the machine's system-assigned identity.",
    },
    {
      name: "ssl",
      label: "Encrypt the connection",
      // A new source starts encrypted. The server's certificate is checked, so a database with a
      // private certificate authority needs No until that is arranged (D41).
      initial: "yes",
      hint: "The server's certificate is checked. Choose No for a database whose certificate a public authority did not sign. Turning it off drops the stored password: it is then typed again.",
      when: (values) => connectorOf(values) === "postgres",
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ],
    },
    {
      // MySQL and SQL Server are always encrypted (decision 0023 §2): only the check is a choice.
      name: "tls",
      label: "Check the server's certificate",
      initial: "verify",
      when: (values) => connectorOf(values) !== "postgres",
      options: [
        {
          value: "verify",
          label: "Yes",
          hint: "Always encrypted, never plain. Yes: the server's certificate is checked against a public authority, the safest, and the default.",
        },
        {
          value: "encrypt",
          label: "No",
          hint: "Always encrypted, never plain. No: the certificate is not checked, for a server whose certificate a public authority did not sign, such as one a company signs itself. Changing a bound source to No drops its stored password or secret: it is then typed again.",
        },
      ],
    },
  ];
}

/** The config a form of a source's details makes, for the kind of database it is. */
export function sourceConfig(
  connector: SourceConnectorName,
  values: Record<string, string | undefined>,
): SourceConfig {
  const { host = "", port, database = "", user = "", schema, ssl, tls } = values;
  const at = { host, port: port ? Number(port) : sourceConnector(connector).defaultPort, database };
  const check = tls === "encrypt" ? ("encrypt" as const) : ("verify" as const);
  if (connector === "mysql") return { ...at, user, tls: check };
  if (connector === "sqlserver")
    return {
      ...at,
      ...(schema ? { schema } : {}),
      signIn: signInOf(values),
      tls: check,
    };
  return { ...at, user, ...(schema ? { schema } : {}), ...(ssl === "yes" ? { ssl: true } : {}) };
}

/** A SQL Server's sign-in, from the form's values. A certificate's thumbprint is the server's to read. */
function signInOf(values: Record<string, string | undefined>): SqlServerSignIn {
  const kind = signInKind(values);
  const tenantId = values.tenantId?.trim() ?? "";
  const clientId = values.clientId?.trim() ?? "";
  if (kind === "entra-secret" || kind === "entra-certificate") return { kind, tenantId, clientId };
  if (kind === "azure-identity") {
    const identity = values.identityClientId?.trim();
    return { kind, ...(identity ? { clientId: identity } : {}) };
  }
  return { kind, user: values.user ?? "" };
}

/** The one secret the form's values give for how the source signs in: what was typed for another is not sent. */
const secretOf = (connector: SourceConnectorName, values: Record<string, string | undefined>) => {
  const field = secretField(connector, values);
  return field ? values[field] || undefined : undefined;
};

/**
 * What a form of a source's details sends. Who reaches it and its pool are sent when they differ
 * from what it is now (`was`; a new binding: the instance, its definition's pool): left out, the
 * server keeps them.
 */
export function sourceBody(
  connector: SourceConnectorName,
  values: Record<string, string | undefined>,
  was?: Pick<SourceBinding, "reach" | "pool">,
) {
  checkSignIn(connector, values);
  const reach: SourceReach = values.reach === "workers" ? "workers" : "instance";
  const pool = values.pool?.trim() || null;
  const secret = secretOf(connector, values);
  return {
    // Postgres's is what the server takes when none is said, as before other kinds could be bound.
    ...(connector === "postgres" ? {} : { connector }),
    config: sourceConfig(connector, values),
    ...(secret ? { password: secret } : {}),
    ...(reach !== (was?.reach ?? "instance") ? { reach } : {}),
    ...(pool !== (was?.pool ?? null) ? { pool } : {}),
  };
}

/** Whether a secret kept for the source would reach somewhere else: the server's own rule (D10). */
function pointsElsewhere(
  row: SourceBinding,
  connector: SourceConnectorName,
  now: Record<string, string | undefined>,
) {
  if (!row.config) return false;
  return sourcePointsElsewhere(
    { connector: row.connector ?? "postgres", config: row.config as SourceConfig },
    { connector, config: sourceConfig(connector, now) },
  );
}

/** What changed that sends a stored secret nowhere, in a list a sentence can hold. */
function whatChanged(
  row: SourceBinding,
  connector: SourceConnectorName,
  now: Record<string, string | undefined>,
): string {
  if (!row.config) return "";
  const was = row.connector ?? "postgres";
  const before = sourceIdentity(was, row.config as SourceConfig);
  const after = sourceIdentity(connector, sourceConfig(connector, now));
  const [kindBefore, tenantBefore] = (before.signIn ?? "").split(":");
  const [kindAfter, tenantAfter] = (after.signIn ?? "").split(":");
  const who =
    kindAfter === "azure-identity"
      ? "the identity"
      : servicePrincipal(kindAfter)
        ? "the application"
        : "the user";
  const changed = [
    before.connector !== after.connector ? "the kind of database" : null,
    before.host !== after.host ? "the host" : null,
    before.port !== after.port ? "the port" : null,
    kindBefore !== kindAfter ? "how it signs in" : null,
    kindBefore === kindAfter && tenantBefore !== tenantAfter ? "the tenant" : null,
    kindBefore === kindAfter && before.user !== after.user ? who : null,
    SOURCE_TLS_LEVELS.indexOf(after.tls) < SOURCE_TLS_LEVELS.indexOf(before.tls)
      ? connector === "postgres"
        ? "the encryption"
        : "the certificate check"
      : null,
  ].filter((one): one is string => one !== null);
  if (changed.length <= 1) return changed[0] ?? "where it points";
  return `${changed.slice(0, -1).join(", ")} and ${changed.at(-1)}`;
}

/**
 * What a change to a bound source does to its stored secret, said before it is saved (POLISH-010):
 * nothing while it still points the same way; otherwise what changed, and what to type again.
 */
function dropWords(
  row: SourceBinding,
  connector: SourceConnectorName,
  values: Record<string, string | undefined>,
): string | undefined {
  if (!row.hasPassword || !pointsElsewhere(row, connector, values)) return undefined;
  const stored = signInSecretName(row.config?.signIn);
  const words = sourceSecretWords(connector === "sqlserver" ? signInKind(values) : undefined);
  const why = `${whatChanged(row, connector, values)} changed`;
  const first = `${why.charAt(0).toUpperCase()}${why.slice(1)}, so the stored ${stored} will not be sent there`;
  if (!words) return `${first}: it is dropped, as the worker's Azure identity keeps none.`;
  if (secretOf(connector, values))
    return `${first}: the ${words.label.toLowerCase()} typed here replaces it.`;
  // "Again" only for the same kind of secret: a client secret was never typed for a SQL login.
  const again = words.label.toLowerCase() === stored ? " again" : "";
  return `${first}. ${words.label === "Certificate" ? "Choose the certificate file" : `Type the ${words.label.toLowerCase()}`}${again}.`;
}

/** The certificate a bound SQL Server signs in with, as its config lists it. */
const storedCertificate = (row: SourceBinding): StoredCertificate | undefined => {
  const signIn = row.config?.signIn;
  return signIn?.kind === "entra-certificate" && row.hasPassword
    ? {
        ...(signIn.thumbprint ? { thumbprint: signIn.thumbprint } : {}),
        ...(signIn.notAfter ? { notAfter: signIn.notAfter } : {}),
      }
    : undefined;
};

/** Who a bound source signs in as, whichever kind of database it is. */
export const boundUser = (config: SourceBinding["config"]) =>
  config ? sourceUser(config as SourceConfig) : undefined;

/**
 * Who a bound source signs in as, in a sentence, and the ID an Entra sign-in is known by, said on
 * a line of its own: a GUID in the sentence makes the row tall (decision 0025).
 */
export function boundAs(config: SourceBinding["config"]): { as: string; id?: string } {
  const signIn = config?.signIn;
  if (signIn?.kind === "entra-secret" || signIn?.kind === "entra-certificate")
    return { as: "a Microsoft Entra app", id: `App ${signIn.clientId}` };
  if (signIn?.kind === "azure-identity")
    return {
      as: "the worker's Azure identity",
      ...(signIn.clientId ? { id: `Identity ${signIn.clientId}` } : {}),
    };
  return { as: boundUser(config) ?? "" };
}

/** What a source's form holds when it opens for a bound source: what it is now. */
function initialValues(row: SourceBinding, again: boolean): Record<string, string> {
  const config = row.config;
  const signIn = config?.signIn;
  const entra = signIn?.kind === "entra-secret" || signIn?.kind === "entra-certificate";
  return {
    host: config?.host ?? "",
    // Another kind of database listens on its own port: the old one is not carried over.
    port: config?.port !== undefined && !again ? String(config.port) : "",
    database: config?.database ?? "",
    user: signIn ? (signIn.kind === "sql-login" ? signIn.user : "") : (config?.user ?? ""),
    schema: again ? "" : (config?.schema ?? ""),
    ssl: config?.ssl ? "yes" : "no",
    tls: config?.tls ?? "verify",
    reach: row.reach ?? "instance",
    pool: row.pool ?? "",
    signIn: signIn?.kind ?? "sql-login",
    tenantId: entra ? signIn.tenantId : "",
    clientId: entra ? signIn.clientId : "",
    identityClientId: signIn?.kind === "azure-identity" ? (signIn.clientId ?? "") : "",
  };
}

/** What the server asks to test, connect, change or remove a source here: `data_source:write`. */
export function useSourceWrite(root: string) {
  return useNeeds({
    base: root,
    permission: "data_source:write",
    what: "this workspace's data sources",
  });
}

/** Changes how a connected source is reached, from what it is now. The secret stays unless one is typed. */
export function ChangeSource({
  root,
  row,
  onDone,
  need,
}: {
  root: string;
  row: SourceBinding;
  onDone: () => void;
  need: { can: boolean; reason?: string | undefined };
}) {
  const [open, setOpen] = useState(false);
  const connector = formConnector(row);
  // Made for another kind of database than it is now declared as: set up again, for that kind.
  const again = Boolean(row.setUpAgain);
  const title = sourceConnector(connector).title;
  const stored = signInSecretName(row.config?.signIn);
  return (
    <>
      <Button
        size="small"
        {...(again ? { variant: "primary" as const } : {})}
        disabled={!need.can}
        {...(need.reason ? { tooltip: need.reason } : {})}
        {...(again ? { "aria-label": `Set up ${row.path} again` } : {})}
        onClick={() => setOpen(true)}
      >
        {again ? "Set up again" : "Change"}
      </Button>
      <CreateDialog
        open={open}
        onClose={() => setOpen(false)}
        initial={initialValues(row, again)}
        onCreated={() => {
          setOpen(false);
          onDone();
        }}
        config={{
          action: again ? `Set up ${row.path} again` : `Change ${row.path}`,
          description: again
            ? `${row.path} is now declared as a ${title} database. Where this workspace reaches it, as a ${title} database: type the password again, as the stored one was given for the other kind. Nothing is sent to it until this is done.`
            : `How ${row.path} is reached. Leave the ${stored} empty to keep the stored one. It is dropped when the host, port, user or way of signing in changes or ${connector === "postgres" ? "encryption is turned off" : "the certificate is no longer checked"}: then type it again. Scripts that use it read the new details at once.`,
          fields: [
            ...sourceFields(() => connector, {
              fixed: connector,
              definitionPool: declaredPool(row),
              certificate: storedCertificate(row),
              stored: row.hasPassword,
              ...(row.hasPassword
                ? {
                    setSecret: {
                      setAt: row.credentialSetAt,
                      setBy: row.credentialSetBy,
                      keeps: (values: Record<string, string>) =>
                        !pointsElsewhere(row, connector, values),
                    },
                  }
                : {}),
            }),
            {
              // Before it is saved, not after (POLISH-010): what the change does to the stored secret.
              name: "drops",
              label: "Stored secret",
              when: (values) => dropWords(row, connector, values) !== undefined,
              render: ({ values }) => (
                <Notice tone="attention">{dropWords(row, connector, values)}</Notice>
              ),
            },
            ...(row.hasPassword
              ? [
                  {
                    name: "removePassword",
                    label: "Remove the stored password",
                    type: "checkbox" as const,
                    required: false,
                    // A SQL login or a database user may sign in without one; an Entra app never.
                    when: (values: Record<string, string>) =>
                      secretField(connector, values) === "password",
                    hint: "For a database that lets this user in without one. Scripts that use it then connect with no password.",
                  },
                ]
              : []),
          ],
          done: (_result, values) =>
            `${again ? `${row.path} was set up again.` : `${row.path} was changed.`}${reachDone(row, values)}`,
          submit: (values) => {
            const typed = secretOf(connector, values);
            const words = sourceSecretWords(
              connector === "sqlserver" ? signInKind(values) : undefined,
            );
            // The stored secret does not go to another address: it is asked for here, not lost in silence.
            if (row.hasPassword && !typed && words && pointsElsewhere(row, connector, values))
              throw new Error(
                again
                  ? `The stored password was given for another kind of database, so it will not be sent to ${title}. Type the ${words.label.toLowerCase()} again.`
                  : `${dropWords(row, connector, values) ?? ""}`,
              );
            needsSecret(
              connector,
              values,
              row.hasPassword && !pointsElsewhere(row, connector, values),
            );
            const body = sourceBody(connector, values, row);
            const removing =
              values.removePassword === "true" && secretField(connector, values) === "password";
            if (removing && typed)
              throw new Error("Either type a new password or remove the stored one, not both.");
            return api.put(
              `${root}/data-source-bindings/${row.path}`,
              removing ? { ...body, password: null } : body,
            );
          },
        }}
      />
    </>
  );
}

/**
 * An Entra service principal signs in with its secret or certificate, never without (decision
 * 0025): one is asked for at its field unless the stored one is kept. A password may be empty.
 */
function needsSecret(
  connector: SourceConnectorName,
  values: Record<string, string | undefined>,
  keeps: boolean,
) {
  const field = secretField(connector, values);
  if (keeps || (field !== "clientSecret" && field !== "certificate") || values[field]) return;
  throw new ApiError(400, {
    detail: "Check the fields marked.",
    errors: [
      {
        path: `/body/${field}`,
        message:
          field === "certificate"
            ? "Choose the certificate file: the certificate and its private key, as PEM."
            : "Type one of the app's client secrets: the app signs in with it.",
      },
    ],
  });
}

/** Opens the one form that connects a source declared and not yet reached, with its name already in. */
export function ConnectSource({
  root,
  row,
  onDone,
  label = "Connect",
}: {
  root: string;
  row: Pick<SourceBinding, "path" | "declaredConnector" | "connector" | "readBy">;
  onDone: () => void;
  /** The button's words, where "Connect" alone would not say what. */
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const need = useSourceWrite(root);
  const connector = formConnector(row);
  return (
    <>
      <Button
        size="small"
        variant="primary"
        disabled={!need.can}
        {...(need.reason ? { tooltip: need.reason } : {})}
        aria-label={`Connect ${row.path}`}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <CreateDialog
        open={open}
        onClose={() => setOpen(false)}
        onCreated={() => {
          setOpen(false);
          onDone();
        }}
        config={connectConfig(root, row.path, () => connector, {
          action: `Connect ${row.path}`,
          description: `Where this workspace reaches the ${sourceConnector(connector).title} database. Its password or secret is stored sealed and never shown again. Volvel never changes the database's structure.`,
          fixed: connector,
          definitionPool: declaredPool(row),
          asksSecret: true,
        })}
      />
    </>
  );
}

/**
 * The Connect form, for one source (`path` given) or for the one chosen in its first field (the
 * list's Connect database, whose fields follow the kind of database of the source chosen).
 */
export function connectConfig(
  root: string,
  path: string | ((values: Record<string, string>) => string),
  connectorOf: (values: Record<string, string>) => SourceConnectorName,
  options: {
    action: string;
    description: string;
    fixed?: SourceConnectorName;
    definitionPool?: string | null;
    /** No secret is stored yet, so an Entra app's is asked for here, not refused by the server. */
    asksSecret?: boolean;
    /** Fields asked first, such as which source. */
    first?: CreateConfig["fields"];
  },
): CreateConfig {
  const pathOf = (values: Record<string, string>) =>
    typeof path === "string" ? path : path(values);
  return {
    action: options.action,
    description: options.description,
    fields: [
      ...(options.first ?? []),
      ...sourceFields(connectorOf, {
        fixed: options.fixed,
        definitionPool: options.definitionPool,
      }),
    ],
    done: (_result, values) => `${pathOf(values)} was connected.${reachDone(undefined, values)}`,
    submit: (values) => {
      const connector = connectorOf(values);
      if (options.asksSecret) needsSecret(connector, values, false);
      return api.put(
        `${root}/data-source-bindings/${pathOf(values)}`,
        sourceBody(connector, values),
      );
    },
  };
}

/**
 * What a source keeps sealed, as the list's Secret column says it for each way of signing in: the
 * password, client secret or certificate stored, "None", or none needed for the worker's Azure
 * identity. Empty for a source that is not connected.
 */
export function storedSecretWords(
  row: Pick<SourceBinding, "bound" | "hasPassword" | "config">,
): string {
  if (!row.bound) return "";
  if (row.config?.signIn?.kind === "azure-identity") return "None needed";
  if (!row.hasPassword) return "None";
  const name = signInSecretName(row.config?.signIn);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} stored`;
}
