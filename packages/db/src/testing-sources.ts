import { randomBytes } from "node:crypto";
import { createServer, Socket } from "node:net";
import { duplexPair } from "node:stream";
import { createSecureContext, TLSSocket } from "node:tls";
import mysql from "mysql2/promise";
import { Connection, Request } from "tedious";

/**
 * Throwaway MySQL and SQL Server databases for tests, beside `createTestDatabase` (`./testing.ts`).
 *
 * Each server is named by an address in the environment, else the dev stack's, started with
 * `docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d`:
 *   - MySQL 8.4: TEST_MYSQL_URL, `mysql://root:<password>@<host>:<port>`, else 127.0.0.1:33069;
 *   - SQL Server 2022: TEST_MSSQL_URL, `mssql://sa:<password>@<host>:<port>`, else 127.0.0.1:14339.
 *
 * When the variable is unset and the dev port does not answer, the engine is missing: a test
 * that passes its context to the helper is skipped with a message that says how to start it, so
 * `pnpm test` passes on a machine without them. When the variable is set, a server that does not
 * answer fails the test: CI sets it, and must never skip quietly.
 *
 * CI runs every test that uses these in the job "Unit tests against MySQL and SQL Server"
 * (`scripts/source-engines.mjs` finds them by their use of `createTestMysql` or `createTestMssql`).
 */

export type SourceEngine = "mysql" | "mssql";

/** The dev stack's passwords (`deploy/compose/compose.dev.yaml`, profile `sources`). */
const DEV = {
  mysql: "mysql://root:volvel-dev@127.0.0.1:33069",
  mssql: "mssql://sa:Volvel-dev-1@127.0.0.1:14339",
} as const;

const VARIABLE = { mysql: "TEST_MYSQL_URL", mssql: "TEST_MSSQL_URL" } as const;
const NAME = { mysql: "MySQL", mssql: "SQL Server" } as const;

/** A test's context, as Vitest passes it: `skip` ends the test as skipped. */
export interface SkipsTests {
  skip(note?: string): never;
}

function serverUrl(engine: SourceEngine): URL {
  return new URL(process.env[VARIABLE[engine]] || DEV[engine]);
}

function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host, () => done(true));
  });
}

const missing = new Map<SourceEngine, Promise<string | undefined>>();

/**
 * Why the tests of `engine` cannot run here, or undefined when they can. For a whole suite:
 * `describe.skipIf(await sourceEngineMissing("mysql"))(...)`.
 */
export function sourceEngineMissing(engine: SourceEngine): Promise<string | undefined> {
  let found = missing.get(engine);
  if (!found) {
    found = (async () => {
      if (process.env[VARIABLE[engine]]) return undefined;
      const url = serverUrl(engine);
      if (await answers(url.hostname, Number(url.port))) return undefined;
      return `${NAME[engine]} is not running: start it with "docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d", or set ${VARIABLE[engine]}.`;
    })();
    missing.set(engine, found);
  }
  return found;
}

/** What to say when the server answers and refuses the sign-in. */
function refused(engine: SourceEngine, server: URL): string {
  const fix = process.env[VARIABLE[engine]]
    ? `check the user and password in ${VARIABLE[engine]}`
    : `the dev stack's password did not work: set ${VARIABLE[engine]} to the server's address`;
  return `Could not sign in to ${NAME[engine]} at ${server.host}: ${fix}.`;
}

async function present(engine: SourceEngine, test?: SkipsTests): Promise<URL> {
  const why = await sourceEngineMissing(engine);
  if (why) {
    if (test) test.skip(why);
    throw new Error(why);
  }
  return serverUrl(engine);
}

/** A name of our own: `test_` and 16 hex digits, or TEST_SOURCES_PREFIX's prefix. */
function throwawayName(): string {
  return `${process.env.TEST_SOURCES_PREFIX || "test"}_${randomBytes(8).toString("hex")}`;
}

function withCredentials(
  scheme: string,
  host: string,
  port: number,
  user: string,
  password: string,
  database: string,
): string {
  const url = new URL(`${scheme}://${host}:${port}/${database}`);
  url.username = user;
  url.password = password;
  return url.toString();
}

/** A throwaway database on one engine, with a login that may only read it. */
export interface TestSourceDatabase {
  database: string;
  host: string;
  port: number;
  /** The server's admin, who owns the database. */
  user: string;
  password: string;
  /** The admin's address, on the database. */
  url: string;
  /**
   * A login that may only read the database (select, and see its tables). MySQL's needs TLS to
   * sign in (`ssl: { rejectUnauthorized: false }`), SQL Server's `trustServerCertificate`: both
   * servers sign their own certificates.
   */
  readUser: string;
  readPassword: string;
  readUrl: string;
  /** Runs SQL on the database as the admin (to make and fill tables); returns its rows. */
  query<Row = Record<string, unknown>>(sql: string): Promise<Row[]>;
  /** Drops the database and the read-only login. */
  drop(): Promise<void>;
}

export interface TestMssqlDatabase extends TestSourceDatabase {
  /** Whether the database allows snapshot isolation (`ALLOW_SNAPSHOT_ISOLATION`). */
  snapshot: boolean;
}

// ---------------------------------------------------------------- MySQL

function mysqlConnect(url: URL, database?: string) {
  return mysql.createConnection({
    host: url.hostname,
    port: Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ...(database ? { database } : {}),
    connectTimeout: 5000,
    multipleStatements: true,
    // MySQL 8.4 signs in with caching_sha2_password, which wants TLS; the dev stack's and CI's
    // server signs its own certificate.
    ssl: { rejectUnauthorized: false },
  });
}

/**
 * Makes an empty MySQL database, and a login that may only read it. Pass the test's context to
 * skip the test when MySQL is missing (see the file's comment); without it, a missing MySQL throws.
 */
export async function createTestMysql(test?: SkipsTests): Promise<TestSourceDatabase> {
  const server = await present("mysql", test);
  const database = throwawayName();
  const readUser = `${database}_r`.slice(0, 32);
  const readPassword = randomBytes(12).toString("hex");
  const admin = await mysqlConnect(server).catch((error: unknown) => {
    throw new Error(refused("mysql", server), { cause: error });
  });
  try {
    await admin.query(`create database \`${database}\``);
    await admin.query(`create user '${readUser}'@'%' identified by '${readPassword}'`);
    await admin.query(`grant select, show view on \`${database}\`.* to '${readUser}'@'%'`);
  } finally {
    await admin.end();
  }
  const host = server.hostname;
  const port = Number(server.port);
  const user = decodeURIComponent(server.username);
  const password = decodeURIComponent(server.password);
  return {
    database,
    host,
    port,
    user,
    password,
    url: withCredentials("mysql", host, port, user, password, database),
    readUser,
    readPassword,
    readUrl: withCredentials("mysql", host, port, readUser, readPassword, database),
    async query<Row>(sql: string) {
      const db = await mysqlConnect(server, database);
      try {
        const [rows] = await db.query(sql);
        return (Array.isArray(rows) ? rows : []) as Row[];
      } finally {
        await db.end();
      }
    },
    async drop() {
      const db = await mysqlConnect(server);
      try {
        await db.query(`drop database if exists \`${database}\``);
        await db.query(`drop user if exists '${readUser}'@'%'`);
      } finally {
        await db.end();
      }
    },
  };
}

// ---------------------------------------------------------------- SQL Server

interface MssqlLogin {
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
}

function mssqlConnect(login: MssqlLogin): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const connection = new Connection({
      server: login.host,
      authentication: {
        type: "default",
        options: { userName: login.user, password: login.password },
      },
      options: {
        port: login.port,
        database: login.database,
        // The dev stack's and CI's server signs its own certificate.
        encrypt: true,
        trustServerCertificate: true,
        connectTimeout: 15_000,
      },
    });
    connection.connect((error) => (error ? reject(error) : resolve(connection)));
  });
}

function mssqlRun<Row>(connection: Connection, sql: string): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    const rows: Row[] = [];
    const request = new Request(sql, (error) => (error ? reject(error) : resolve(rows)));
    request.on("row", (columns) => {
      const row: Record<string, unknown> = {};
      for (const column of columns) row[column.metadata.colName] = column.value;
      rows.push(row as Row);
    });
    connection.execSqlBatch(request);
  });
}

async function mssqlQuery<Row>(login: MssqlLogin, sql: string): Promise<Row[]> {
  const connection = await mssqlConnect(login);
  try {
    return await mssqlRun<Row>(connection, sql);
  } finally {
    connection.close();
  }
}

/**
 * Runs SQL in a database of the test server that the test did not make, as the server's admin: for
 * a spec that adds a table of its own to one a seed made (Fernhill's `lab`), and drops it after.
 */
export async function queryMssqlDatabase<Row = Record<string, unknown>>(
  database: string,
  sql: string,
): Promise<Row[]> {
  const server = await present("mssql");
  return mssqlQuery<Row>(
    {
      host: server.hostname,
      port: Number(server.port),
      user: decodeURIComponent(server.username),
      password: decodeURIComponent(server.password),
      database,
    },
    sql,
  );
}

/**
 * Makes an empty SQL Server database, and a login that may only read it (`db_datareader`). It
 * allows snapshot isolation unless `snapshot: false`, to test a database that does not. Pass the
 * test's context to skip the test when SQL Server is missing (see the file's comment).
 */
export async function createTestMssql(
  test?: SkipsTests,
  options: { snapshot?: boolean } = {},
): Promise<TestMssqlDatabase> {
  const server = await present("mssql", test);
  const snapshot = options.snapshot ?? true;
  const host = server.hostname;
  const port = Number(server.port);
  const user = decodeURIComponent(server.username);
  const password = decodeURIComponent(server.password);
  const admin: MssqlLogin = { host, port, user, password };
  const database = throwawayName();
  const readUser = `${database}_r`;
  // Upper and lower case and digits, should the server check the policy anyway.
  const readPassword = `Rd-${randomBytes(12).toString("hex")}-X9`;
  const master = await mssqlConnect(admin).catch((error: unknown) => {
    throw new Error(refused("mssql", server), { cause: error });
  });
  try {
    await mssqlRun(master, `CREATE DATABASE [${database}]`);
    await mssqlRun(
      master,
      `ALTER DATABASE [${database}] SET ALLOW_SNAPSHOT_ISOLATION ${snapshot ? "ON" : "OFF"}`,
    );
    await mssqlRun(
      master,
      `CREATE LOGIN [${readUser}] WITH PASSWORD = N'${readPassword}', DEFAULT_DATABASE = [${database}], CHECK_POLICY = OFF`,
    );
  } finally {
    master.close();
  }
  await mssqlQuery(
    { ...admin, database },
    `CREATE USER [${readUser}] FOR LOGIN [${readUser}]; ALTER ROLE db_datareader ADD MEMBER [${readUser}];`,
  );
  return {
    database,
    host,
    port,
    user,
    password,
    url: withCredentials("mssql", host, port, user, password, database),
    readUser,
    readPassword,
    readUrl: withCredentials("mssql", host, port, readUser, readPassword, database),
    snapshot,
    query: <Row>(sql: string) => mssqlQuery<Row>({ ...admin, database }, sql),
    async drop() {
      // Ends the database's sessions and the login's, which would hold either open.
      await mssqlQuery(
        admin,
        `IF DB_ID(N'${database}') IS NOT NULL
           ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
         DROP DATABASE IF EXISTS [${database}];
         DECLARE @kill nvarchar(max) = N'';
         SELECT @kill += N'KILL ' + CAST(session_id AS nvarchar(10)) + N';'
           FROM sys.dm_exec_sessions WHERE login_name = N'${readUser}';
         EXEC (@kill);
         IF SUSER_ID(N'${readUser}') IS NOT NULL DROP LOGIN [${readUser}];`,
      );
    },
  };
}

/** A stand-in SQL Server, listening on loopback. */
export interface RedirectingSqlServer {
  port: number;
  close(): Promise<void>;
}

/** A TDS packet: one whole message of `type`. */
function tdsPacket(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt8(type, 0);
  header.writeUInt8(0x01, 1); // the end of the message
  header.writeUInt16BE(payload.length + 8, 2);
  header.writeUInt8(1, 6);
  return Buffer.concat([header, payload]);
}

/** Reads TDS messages from bytes as they come: `take` is given each one whole. */
function tdsMessages(take: (type: number, payload: Buffer) => void): (chunk: Buffer) => void {
  let buffered = Buffer.alloc(0);
  let parts: Buffer[] = [];
  return (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 8) {
      const length = buffered.readUInt16BE(2);
      if (buffered.length < length) return;
      const [type = 0, status = 0] = buffered;
      parts.push(buffered.subarray(8, length));
      buffered = buffered.subarray(length);
      if (status & 0x01) {
        const payload = Buffer.concat(parts);
        parts = [];
        take(type, payload);
      }
    }
  };
}

const u16 = (value: number) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
};

/** A login's answer: accepted, and sent on to `to` with a routing token (ENVCHANGE 20). */
function routedLogin(to: { host: string; port: number }): Buffer {
  const name = Buffer.from("SQL Server", "ucs2");
  const ack = Buffer.concat([
    Buffer.from([1, 0x74, 0x00, 0x00, 0x04, name.length / 2]),
    name,
    Buffer.from([16, 0, 0, 0]),
  ]);
  const route = Buffer.concat([
    Buffer.from([0]),
    u16(to.port),
    u16(to.host.length),
    Buffer.from(to.host, "ucs2"),
  ]);
  const change = Buffer.concat([Buffer.from([20]), u16(route.length), route, u16(0)]);
  return Buffer.concat([
    Buffer.from([0xad]),
    u16(ack.length),
    ack,
    Buffer.from([0xe3]),
    u16(change.length),
    change,
    Buffer.from([0xfd]),
    Buffer.alloc(12),
  ]);
}

/**
 * A stand-in SQL Server on loopback that answers every login by sending the connection on to
 * `to`, as an Availability Group's listener does with a routing token: for tests of where a
 * connection to a source may go. It speaks only as much TDS as `tedious` needs to reach that
 * answer, encrypted with a certificate of its own (connect with `tls: "encrypt"`), and checks no
 * password.
 */
export async function redirectingSqlServer(to: {
  host: string;
  port: number;
}): Promise<RedirectingSqlServer> {
  const { generate } = await import("selfsigned");
  const made = await generate([{ name: "commonName", value: "localhost" }], {
    keySize: 2048,
    algorithm: "sha256",
  });
  const secureContext = createSecureContext({ key: made.private, cert: made.cert });
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.on("error", () => {});
    let outside: ReturnType<typeof duplexPair>[1] | undefined;
    // The TLS handshake goes inside PRELOGIN messages; once it is done, TLS goes bare.
    let bare = false;
    let secure = false;
    const fromClient = tdsMessages((type, payload) => {
      if (type !== 0x12) return;
      if (outside) {
        outside.write(payload);
        return;
      }
      // PRELOGIN's answer: version 16.0.2000, and encryption on.
      socket.write(
        tdsPacket(
          0x04,
          Buffer.from([0x00, 0, 11, 0, 6, 0x01, 0, 17, 0, 1, 0xff, 16, 0, 0x07, 0xd0, 0, 0, 0x01]),
        ),
      );
      const [inside, other] = duplexPair();
      outside = other;
      const tls = new TLSSocket(inside, { isServer: true, secureContext });
      tls.on("error", () => socket.destroy());
      tls.on("secure", () => {
        secure = true;
      });
      tls.on(
        "data",
        tdsMessages((kind) => {
          if (kind === 0x10) tls.write(tdsPacket(0x04, routedLogin(to)));
        }),
      );
      // Each flight of the handshake is answered as one message, once the server has written it.
      let flight: Buffer[] = [];
      let timer: NodeJS.Timeout | undefined;
      other.on("data", (chunk: Buffer) => {
        if (bare) {
          socket.write(chunk);
          return;
        }
        flight.push(chunk);
        clearTimeout(timer);
        timer = setTimeout(() => {
          const message = Buffer.concat(flight);
          flight = [];
          bare = secure;
          socket.write(tdsPacket(0x12, message));
        }, 25);
      });
    });
    socket.on("data", (chunk: Buffer) => (bare ? outside?.write(chunk) : fromClient(chunk)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of open) socket.destroy();
      }),
  };
}
