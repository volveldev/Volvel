// The lab: the SQL Server of Riverside's in-house lab analyser, on the clinic's own network. It is
// a data source only a worker inside that network reaches (#602, decision 0024): one table of the
// results the analyser gave, per pet.
//
//   result   result_id, patient (the pet as the clinic's system named it to the analyser: its
//            label, such as "Biscuit (George Lewis)"), test_code, test_name, value decimal(9,2),
//            unit, ref_low, ref_high, abnormal bit, taken_at datetime2, updated_at datetime2
//
// Its times are `datetime2`, without a zone, in the clinic's Pacific time; `abnormal` is a `bit`.
// `updated_at` moves when a result is corrected, a few of them a day or two later.
//
// The table is made before the repository is deployed, so an extract of it has columns to read;
// its rows are made after the workspaces have their pets, for the patients they name. The rows are
// the same on every machine on the same day: a seeded generator makes the last two months of
// results for the patients given, up to the day the seed runs.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const { Connection, Request } = createRequire(
  new URL("../../../packages/db/package.json", import.meta.url),
)("tedious");

export const LAB = {
  database: "lab",
  login: "lab_reader",
  password: "Lab-read-2026",
  /** Raised when the table changes, so that a database made before is made again. */
  version: 1,
};
const MARK = `Fernhill's Riverside lab, version ${LAB.version}`;

/** A generator of numbers in [0, 1) that gives the same ones from the same seed. */
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The analyser's panels: each test's code, name, unit, and reference range.
const PANELS = {
  CBC: [
    ["WBC", "White blood cells", "10^9/L", 5.5, 16.9],
    ["HCT", "Hematocrit", "%", 37, 55],
    ["PLT", "Platelets", "10^9/L", 175, 500],
  ],
  CHEM: [
    ["ALT", "Alanine aminotransferase", "U/L", 10, 125],
    ["CREA", "Creatinine", "umol/L", 44, 159],
    ["BUN", "Urea nitrogen", "mmol/L", 2.5, 9.6],
    ["GLU", "Glucose", "mmol/L", 4.1, 7.9],
  ],
  T4: [["TT4", "Total T4", "nmol/L", 13, 51]],
};

const DAY = 86_400_000;
/** A time without a zone, as the analyser writes one: Pacific wall time, eight hours behind UTC. */
const pacific = (ms) => new Date(ms - 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");

/** The day the rows end on: the seed's day, at midnight UTC, unless one is given. */
export const labDay = (now = Date.now()) => new Date(Math.floor(now / DAY) * DAY);

/**
 * The results for `patients` (pet labels, with each pet's species) up to the day `until`, the
 * same each time for the same patients and day.
 */
export function labRows(patients, until = labDay()) {
  const random = generator(6_0602);
  const end = until.getTime();
  const result = [];
  const sorted = [...patients].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  for (const pet of sorted) {
    // Most pets were tested once or twice in the last two months; some not at all.
    const visits = random() < 0.25 ? 0 : random() < 0.6 ? 1 : 2;
    for (let v = 0; v < visits; v += 1) {
      const day = end - (1 + Math.floor(random() * 60)) * DAY;
      // In clinic hours, 16:00 to 01:00 UTC: 08:00 to 17:00 in Riverside.
      const taken = day + (16 * 60 + Math.floor(random() * 36) * 15) * 60_000;
      const panels = ["CBC", "CHEM", ...(pet.species === "Cat" && random() < 0.5 ? ["T4"] : [])];
      for (const panel of panels) {
        for (const [code, name, unit, low, high] of PANELS[panel]) {
          const span = high - low;
          // Most values are in range; about one in eight is out, high or low.
          const roll = random();
          const value =
            roll < 0.06
              ? low - span * (0.05 + random() * 0.3)
              : roll < 0.13
                ? high + span * (0.05 + random() * 0.6)
                : low + span * (0.1 + random() * 0.8);
          const rounded = Math.max(0, Math.round(value * 100) / 100);
          // A few are corrected after the run, a day or two later.
          const corrected = random() < 0.05;
          result.push({
            patient: pet.label,
            test_code: code,
            test_name: name,
            value: rounded.toFixed(2),
            unit,
            ref_low: low.toFixed(2),
            ref_high: high.toFixed(2),
            abnormal: rounded < low || rounded > high ? 1 : 0,
            taken_at: pacific(taken),
            updated_at: pacific(
              Math.min(
                corrected ? taken + (1 + Math.floor(random() * 2)) * DAY : taken + 20 * 60_000,
                end - 60_000,
              ),
            ),
          });
        }
      }
    }
  }
  result.sort((a, b) =>
    a.taken_at < b.taken_at
      ? -1
      : a.taken_at > b.taken_at
        ? 1
        : a.patient < b.patient
          ? -1
          : a.patient > b.patient
            ? 1
            : 0,
  );
  return result.map((one, i) => ({ result_id: 40_001 + i, ...one }));
}

const TABLE = `
CREATE TABLE dbo.result (
  result_id int NOT NULL PRIMARY KEY,
  patient nvarchar(120) NOT NULL,
  test_code varchar(12) NOT NULL,
  test_name nvarchar(60) NOT NULL,
  value decimal(9,2) NOT NULL,
  unit varchar(12) NOT NULL,
  ref_low decimal(9,2) NULL,
  ref_high decimal(9,2) NULL,
  abnormal bit NOT NULL,
  taken_at datetime2(0) NOT NULL,
  updated_at datetime2(0) NOT NULL
);
CREATE INDEX result_updated_at ON dbo.result (updated_at);
`;

function login(adminUrl, database) {
  const url = new URL(adminUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 1433),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
  };
}

function connect({ host, port, user, password, database }) {
  return new Promise((resolve, reject) => {
    const connection = new Connection({
      server: host,
      authentication: { type: "default", options: { userName: user, password } },
      options: {
        port,
        database,
        // A dev server signs its own certificate.
        encrypt: true,
        trustServerCertificate: true,
        connectTimeout: 15_000,
        requestTimeout: 60_000,
      },
    });
    connection.connect((error) => (error ? reject(error) : resolve(connection)));
  });
}

function run(connection, sql) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const request = new Request(sql, (error) => (error ? reject(error) : resolve(rows)));
    request.on("row", (columns) => {
      const row = {};
      for (const column of columns) row[column.metadata.colName] = column.value;
      rows.push(row);
    });
    connection.execSqlBatch(request);
  });
}

async function query(target, sql) {
  const connection = await connect(target);
  try {
    return await run(connection, sql);
  } finally {
    connection.close();
  }
}

const text = (value) => (value === null ? "NULL" : `N'${String(value).replaceAll("'", "''")}'`);

/**
 * Makes the lab database on the SQL Server `adminUrl` names (a login that may create databases and
 * logins, such as sa), with its table and a login that may only read it, unless it is already
 * there at this version. Its rows come later, from `fillLab`.
 */
export async function makeLab(adminUrl) {
  const { database, login: reader, password } = LAB;
  const admin = login(adminUrl);
  await query(
    admin,
    `EXEC sp_getapplock @Resource = N'fernhill-lab', @LockMode = N'Exclusive', @LockOwner = N'Session', @LockTimeout = 120000;
     IF DB_ID(N'${database}') IS NULL CREATE DATABASE [${database}];
     IF SUSER_ID(N'${reader}') IS NULL
       CREATE LOGIN [${reader}] WITH PASSWORD = N'${password}', DEFAULT_DATABASE = [${database}], CHECK_POLICY = OFF;
     ELSE ALTER LOGIN [${reader}] WITH PASSWORD = N'${password}';`,
  );
  const there = { ...admin, database };
  const [found] = await query(
    there,
    `SELECT CAST(value AS nvarchar(200)) AS mark FROM sys.extended_properties
       WHERE class = 0 AND name = N'fernhill'`,
  );
  const made = found?.mark !== MARK;
  if (made) {
    await query(
      there,
      `DROP TABLE IF EXISTS dbo.result;
       ${TABLE}
       IF EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 0 AND name = N'fernhill')
         EXEC sys.sp_dropextendedproperty @name = N'fernhill';
       EXEC sys.sp_addextendedproperty @name = N'fernhill', @value = N'${MARK.replaceAll("'", "''")}';`,
    );
  }
  // It may read the table, and nothing else.
  await query(
    there,
    `IF USER_ID(N'${reader}') IS NULL CREATE USER [${reader}] FOR LOGIN [${reader}];
     ALTER ROLE db_datareader ADD MEMBER [${reader}];`,
  );
  return { made };
}

/**
 * Writes the results for `patients` up to the day `until`, unless the table already holds those:
 * the same patients and day give the same rows, and a table holding them is left as it is.
 * Answers how many results it holds, and whether it wrote them.
 */
export async function fillLab(adminUrl, patients, until = labDay()) {
  const rows = labRows(patients, until);
  const there = { ...login(adminUrl), database: LAB.database };
  // The rows' mark: a digest of them, kept on the table.
  const mark = `${until.toISOString().slice(0, 10)} ${createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16)}`;
  const connection = await connect(there);
  try {
    await run(connection, "BEGIN TRANSACTION");
    await run(
      connection,
      "EXEC sp_getapplock @Resource = N'fernhill-lab-rows', @LockMode = N'Exclusive', @LockTimeout = 120000",
    );
    const [found] = await run(
      connection,
      `SELECT CAST(value AS nvarchar(400)) AS mark FROM sys.extended_properties
         WHERE class = 1 AND major_id = OBJECT_ID(N'dbo.result') AND minor_id = 0 AND name = N'rows'`,
    );
    const wrote = found?.mark !== mark;
    if (wrote) {
      await run(connection, "DELETE FROM dbo.result");
      const columns = Object.keys(rows[0] ?? {});
      for (let from = 0; from < rows.length; from += 200) {
        const values = rows
          .slice(from, from + 200)
          .map(
            (row) =>
              `(${columns.map((column) => (typeof row[column] === "number" ? row[column] : text(row[column]))).join(", ")})`,
          );
        await run(
          connection,
          `INSERT INTO dbo.result (${columns.join(", ")}) VALUES ${values.join(",\n")}`,
        );
      }
      await run(
        connection,
        `IF EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 1 AND major_id = OBJECT_ID(N'dbo.result') AND minor_id = 0 AND name = N'rows')
           EXEC sys.sp_dropextendedproperty @name = N'rows', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'result';
         EXEC sys.sp_addextendedproperty @name = N'rows', @value = ${text(mark)}, @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'result';`,
      );
    }
    await run(connection, "COMMIT");
    const [count] = await run(connection, "SELECT COUNT(*) AS n FROM dbo.result");
    return { wrote, count: Number(count.n) };
  } finally {
    connection.close();
  }
}

/** Drops the database and its login: `node setup/lab.mjs --drop <admin url>`. */
export async function dropLab(adminUrl) {
  const { database, login: reader } = LAB;
  await query(
    login(adminUrl),
    `IF DB_ID(N'${database}') IS NOT NULL
       ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
     DROP DATABASE IF EXISTS [${database}];
     DECLARE @kill nvarchar(max) = N'';
     SELECT @kill += N'KILL ' + CAST(session_id AS nvarchar(10)) + N';'
       FROM sys.dm_exec_sessions WHERE login_name = N'${reader}';
     EXEC (@kill);
     IF SUSER_ID(N'${reader}') IS NOT NULL DROP LOGIN [${reader}];`,
  );
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === "--drop") {
  await dropLab(process.argv[3] ?? process.env.LAB_ADMIN_URL);
  console.log(`Dropped ${LAB.database} and ${LAB.login}.`);
}
