import { describe, expect, test } from "vitest";
import { dataSourceKind, KindRegistry, validateJson } from "./index.js";
import {
  filledSourceConfig,
  SOURCE_CONNECTOR_NAMES,
  SOURCE_CONNECTORS,
  sourceIdentity,
  sourcePointsElsewhere,
  sourceSchema,
  sourceUser,
} from "./source-connectors.js";

const kinds = new KindRegistry().register(dataSourceKind);
const body = (value: Record<string, unknown>) =>
  kinds.validateManifest({
    kind: "data_source",
    schemaVersion: 1,
    path: "vetsupply",
    ownership: "code",
    body: value,
  });

describe("the data_source kind's connector (decision 0023)", () => {
  test("takes each of the three, from the one list", () => {
    expect(
      (dataSourceKind.body as { properties: { connector: { enum: string[] } } }).properties
        .connector.enum,
    ).toEqual([...SOURCE_CONNECTOR_NAMES]);
    for (const connector of ["postgres", "mysql", "sqlserver"]) {
      expect(body({ connector }).ok, connector).toBe(true);
    }
  });

  test("refuses another, naming the three it takes, and one left out", () => {
    const oracle = body({ connector: "oracle" });
    expect(oracle.ok).toBe(false);
    expect(oracle.ok ? [] : oracle.issues).toEqual([
      { path: "/body/connector", message: 'must be one of "postgres", "mysql", "sqlserver"' },
    ]);
    expect(body({ description: "x" }).ok).toBe(false);
  });
});

describe("each connector's binding settings", () => {
  const check = (connector: keyof typeof SOURCE_CONNECTORS, config: unknown) =>
    validateJson(SOURCE_CONNECTORS[connector].configSchema, config, "", true);

  test("Postgres's are 0.11's", () => {
    expect(
      check("postgres", {
        host: "db",
        port: 5432,
        database: "d",
        user: "u",
        schema: "s",
        ssl: true,
      }),
    ).toEqual([]);
    expect(check("postgres", { host: "db", database: "d", user: "u", tls: "verify" })).not.toEqual(
      [],
    );
  });

  test("MySQL has no schema and no plain connection", () => {
    expect(check("mysql", { host: "db", database: "d", user: "u", tls: "encrypt" })).toEqual([]);
    expect(check("mysql", { host: "db", database: "d", user: "u", schema: "s" })).toEqual([
      { path: "/", message: "must NOT have additional properties (schema)" },
    ]);
    expect(check("mysql", { host: "db", database: "d", user: "u", tls: "off" })).toEqual([
      { path: "/tls", message: 'must be one of "verify", "encrypt"' },
    ]);
  });

  test("SQL Server signs in with a SQL login, and has no instance name", () => {
    expect(
      check("sqlserver", {
        host: "db",
        database: "d",
        schema: "sales",
        signIn: { kind: "sql-login", user: "reader" },
        tls: "verify",
      }),
    ).toEqual([]);
    expect(check("sqlserver", { host: "db", database: "d", user: "u" })).not.toEqual([]);
    expect(
      check("sqlserver", {
        host: "db",
        database: "d",
        instance: "SQLEXPRESS",
        signIn: { kind: "sql-login", user: "u" },
      }),
    ).not.toEqual([]);
  });

  test("a source host that is a path is refused", () => {
    const settings = {
      postgres: { database: "d", user: "u" },
      mysql: { database: "d", user: "u" },
      sqlserver: { database: "d", signIn: { kind: "sql-login", user: "u" } },
    } as const;
    for (const connector of SOURCE_CONNECTOR_NAMES) {
      for (const host of ["/var/run/postgresql", "/tmp", "db/sock", "./db"]) {
        expect(
          check(connector, { host, ...settings[connector] }).map((one) => one.path),
          `${connector} ${host}`,
        ).toEqual(["/host"]);
      }
      for (const host of ["db", "db.example.com", "10.20.0.5", "::1", "[fe80::1]", "my_db"]) {
        expect(check(connector, { host, ...settings[connector] }), `${connector} ${host}`).toEqual(
          [],
        );
      }
    }
  });

  test("the port is written out with each one's default", () => {
    expect(filledSourceConfig("postgres", { host: "h", database: "d", user: "u" }).port).toBe(5432);
    expect(filledSourceConfig("mysql", { host: "h", database: "d", user: "u" }).port).toBe(3306);
    expect(
      filledSourceConfig("sqlserver", {
        host: "h",
        database: "d",
        signIn: { kind: "sql-login", user: "u" },
      }).port,
    ).toBe(1433);
    expect(
      filledSourceConfig("mysql", { host: "h", port: 3307, database: "d", user: "u" }).port,
    ).toBe(3307);
  });

  test("the schema offered and the user signed in as", () => {
    expect(sourceSchema("postgres", { host: "h", database: "d", user: "u" })).toBe("public");
    expect(sourceSchema("mysql", { host: "h", database: "shop", user: "u" })).toBe("shop");
    const sqlserver = {
      host: "h",
      database: "d",
      signIn: { kind: "sql-login" as const, user: "r" },
    };
    expect(sourceSchema("sqlserver", sqlserver)).toBe("dbo");
    expect(sourceUser(sqlserver)).toBe("r");
  });
});

describe("whether a stored password points elsewhere (D10)", () => {
  const pg = (config: Record<string, unknown>) => ({
    connector: "postgres" as const,
    config: { host: "db", database: "d", user: "u", ...config } as never,
  });
  const my = (config: Record<string, unknown>) => ({
    connector: "mysql" as const,
    config: { host: "db", database: "d", user: "u", ...config } as never,
  });

  test("Postgres: as before, a default port written out is the same port", () => {
    expect(sourcePointsElsewhere(pg({}), pg({ port: 5432 }))).toBe(false);
    expect(sourcePointsElsewhere(pg({ host: "DB" }), pg({}))).toBe(false);
    expect(sourcePointsElsewhere(pg({}), pg({ port: 6432 }))).toBe(true);
    expect(sourcePointsElsewhere(pg({}), pg({ user: "v" }))).toBe(true);
    expect(sourcePointsElsewhere(pg({ ssl: true }), pg({}))).toBe(true);
    expect(sourcePointsElsewhere(pg({}), pg({ ssl: true }))).toBe(false);
  });

  test("MySQL: its own default port, and a certificate no longer checked", () => {
    expect(sourcePointsElsewhere(my({}), my({ port: 3306 }))).toBe(false);
    expect(sourcePointsElsewhere(my({}), my({ tls: "encrypt" }))).toBe(true);
    expect(sourcePointsElsewhere(my({ tls: "encrypt" }), my({ tls: "verify" }))).toBe(false);
  });

  test("another kind of database, at the same address, is elsewhere", () => {
    expect(sourcePointsElsewhere(pg({ ssl: true, port: 3306 }), my({}))).toBe(true);
    expect(sourceIdentity("mysql", { host: "DB", database: "d", user: "u" })).toEqual({
      connector: "mysql",
      host: "db",
      port: 3306,
      user: "u",
      tls: "verify",
    });
  });
});
