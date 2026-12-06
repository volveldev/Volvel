// The "old records": the database of VetBase, the practice-management system Fernhill ran on
// before the platform, kept read-only since the move. It is a data source for extracts to read
// (#507): four tables in VetBase's own naming, a few thousand rows from March 2019 to June 2023.
//
//   cust     the clients: cust_no, surname, given_name, branch (NTH, RIV, HIL), last_modified
//   animal   their pets: animal_no, cust_no, species (CANINE, FELINE...), weight_kg numeric(5,2)
//   visit    the visits: visit_no, animal_no, seen_at timestamp, fee_amt numeric(9,2), updated_at
//   payment  what was paid: pay_no, visit_no, paid_at timestamp, amount numeric(9,2), updated_at
//
// Its times are `timestamp without time zone`, in the clinics' Pacific time as VetBase kept them,
// and its money is `numeric` dollars, not cents: both are for a type map to decide. `updated_at`
// (and the clients' `last_modified`) move when a row was corrected, some long after the visit.
//
// The rows are the same on every machine: a seeded generator makes them, with fixed dates. The
// database is made once, under its own name, with a role of its own that may only read it. A
// database already at this version is left as it is; delete it to have it made again.
import { createRequire } from "node:module";

const pg = createRequire(new URL("../../../packages/db/package.json", import.meta.url))("pg");

export const OLD_RECORDS = {
  database: "old_records",
  user: "old_records_reader",
  password: "vetbase-read-2019",
  /** Raised when the tables or their rows change, so that a database made before is made again. */
  version: 1,
};
const MARK = `Fernhill's old records (VetBase), version ${OLD_RECORDS.version}`;
// One seed at a time makes it: copies of Fernhill are seeded side by side.
const LOCK = 507_0001;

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

const SURNAMES = [
  "Abernathy",
  "Bello",
  "Castillo",
  "Dalgaard",
  "Eriksen",
  "Fairweather",
  "Gutierrez",
  "Hale",
  "Ishikawa",
  "Jovanovic",
  "Kowalski",
  "Lindgren",
  "MacLeod",
  "Nakamura",
  "Osei",
  "Petrov",
  "Quinlan",
  "Rasmussen",
  "Sandoval",
  "Thibodeaux",
  "Underwood",
  "Varga",
  "Whitfield",
  "Yilmaz",
];
const GIVEN = [
  "Alma",
  "Bruno",
  "Carmen",
  "Desmond",
  "Elif",
  "Felix",
  "Greta",
  "Hugo",
  "Ines",
  "Jonah",
  "Kiri",
  "Lorenzo",
  "Mei",
  "Nils",
  "Oona",
  "Pavel",
  "Rosa",
  "Silas",
  "Tamsin",
  "Viktor",
];
const TOWNS = ["PORTLAND", "BEAVERTON", "GRESHAM", "MILWAUKIE", "TIGARD", "LAKE OSWEGO"];
const BRANCHES = ["NTH", "RIV", "HIL"];
const SPECIES = [
  ["CANINE", 0.5, ["LABRADOR", "BEAGLE", "COLLIE X", "BOXER", "DACHSHUND", "MIXED"], 4, 38],
  ["FELINE", 0.36, ["DSH", "DLH", "SIAMESE", "MAINE COON", "BENGAL"], 2.5, 7.5],
  ["RABBIT", 0.08, ["LOP", "REX", "DUTCH"], 1.2, 3.5],
  ["AVIAN", 0.04, ["BUDGERIGAR", "COCKATIEL"], 0.04, 0.12],
  ["OTHER", 0.02, ["GUINEA PIG", "FERRET"], 0.6, 1.8],
];
const PETS = [
  "Biscuit",
  "Pepper",
  "Juno",
  "Mochi",
  "Rufus",
  "Tilly",
  "Otis",
  "Nala",
  "Ziggy",
  "Hazel",
  "Bramble",
  "Clementine",
  "Pip",
  "Rocket",
  "Willow",
  "Basil",
  "Luna",
  "Moose",
  "Fig",
  "Scout",
];
// Reason code, its fee in dollars, and how often it is the reason.
const REASONS = [
  ["VACC", 68.5, 0.3],
  ["CHECK", 54.0, 0.3],
  ["DERM", 89.0, 0.1],
  ["DENT", 245.0, 0.08],
  ["LAME", 112.0, 0.08],
  ["SURG", 640.0, 0.06],
  ["EMERG", 310.0, 0.08],
];
const VETS = { NTH: ["AKO", "JPR"], RIV: ["MLC", "TDW"], HIL: ["SRB", "KHN"] };
const NOTES = [
  null,
  null,
  null,
  "Owner reports reduced appetite.",
  "Booster due in 12 months.",
  "Recheck in 2 weeks.",
  "Weight up since last visit.",
  "Nervous; muzzle used.",
];

const FROM = Date.UTC(2019, 2, 1);
const TO = Date.UTC(2023, 5, 30);
const DAY = 86_400_000;
/** A time without a zone, as VetBase wrote one: `2021-04-09 14:30:00`. */
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const money = (n) => n.toFixed(2);

/** The rows of the four tables, the same each time. */
export function oldRecordRows() {
  const random = generator(2019);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const weighted = (list, weightAt) => {
    let at = random();
    for (const one of list) {
      at -= one[weightAt];
      if (at <= 0) return one;
    }
    return list[list.length - 1];
  };
  // A time in clinic hours, 08:00 to 18:00, on a day between two instants.
  const clinicTime = (from, to) => {
    const day = from + Math.floor(random() * Math.max(1, (to - from) / DAY)) * DAY;
    const start = Math.floor(day / DAY) * DAY;
    return start + (8 * 60 + Math.floor(random() * 40) * 15) * 60_000;
  };
  const cust = [];
  const animal = [];
  const visit = [];
  const payment = [];
  for (let n = 1; n <= 620; n += 1) {
    const opened = clinicTime(FROM - 3 * 365 * DAY, TO - 60 * DAY);
    const surname = pick(SURNAMES);
    const given = pick(GIVEN);
    const town = pick(TOWNS);
    cust.push({
      cust_no: 10_000 + n,
      surname: surname.toUpperCase(),
      given_name: given,
      phone: `503-555-${String(1000 + Math.floor(random() * 8999)).padStart(4, "0")}`,
      email:
        random() < 0.17
          ? null
          : `${given.toLowerCase()}.${surname.toLowerCase()}${n % 7 === 0 ? n : ""}@example.net`,
      town,
      branch: pick(BRANCHES),
      active_yn: random() < 0.86 ? "Y" : "N",
      opened_on: date(opened),
      last_modified: stamp(Math.min(TO, Math.max(opened, FROM) + Math.floor(random() * 900) * DAY)),
    });
  }
  for (const owner of cust) {
    const pets = random() < 0.62 ? 1 : random() < 0.75 ? 2 : 3;
    for (let p = 0; p < pets; p += 1) {
      const [species, , breeds, light, heavy] = weighted(SPECIES, 1);
      const born = random() < 0.12 ? null : FROM - Math.floor(random() * 12 * 365) * DAY;
      animal.push({
        animal_no: 50_000 + animal.length + 1,
        cust_no: owner.cust_no,
        name: pick(PETS),
        species,
        breed: pick(breeds),
        born_on: born === null ? null : date(born),
        weight_kg: money(light + random() * (heavy - light)),
        deceased_yn: random() < 0.07 ? "Y" : "N",
        branch: owner.branch,
      });
    }
  }
  for (const pet of animal) {
    const visits = 1 + Math.floor(random() * 6);
    for (let v = 0; v < visits; v += 1) {
      const seen = clinicTime(FROM, TO);
      const [reason, fee] = weighted(REASONS, 2);
      const roll = random();
      const status = roll < 0.06 ? "X" : roll < 0.1 ? "N" : "C";
      // Most rows are written once, on the day; some are corrected later, some long after.
      const touched =
        random() < 0.08
          ? Math.min(TO, seen + Math.floor(random() * 400) * DAY + 3_600_000)
          : seen + Math.floor(random() * 240) * 60_000;
      visit.push({
        visit_no: 200_000 + visit.length + 1,
        animal_no: pet.animal_no,
        cust_no: pet.cust_no,
        branch: pet.branch,
        seen_at: stamp(seen),
        vet_code: pick(VETS[pet.branch]),
        reason_cd: reason,
        notes: pick(NOTES),
        fee_amt: money(status === "C" ? fee * (0.85 + random() * 0.4) : 0),
        status,
        updated_at: stamp(Math.max(seen, touched)),
      });
    }
  }
  visit.sort((a, b) => (a.seen_at < b.seen_at ? -1 : a.seen_at > b.seen_at ? 1 : 0));
  visit.forEach((one, i) => {
    one.visit_no = 200_001 + i;
  });
  for (const one of visit) {
    if (one.status !== "C" || random() < 0.07) continue; // a few were never paid
    const due = Number(one.fee_amt);
    const parts = due > 300 && random() < 0.4 ? 2 : 1;
    let left = due;
    let at = Date.parse(`${one.seen_at.replace(" ", "T")}Z`);
    for (let k = 0; k < parts; k += 1) {
      const amount = k === parts - 1 ? left : Math.round(due * 0.5 * 100) / 100;
      left = Math.round((left - amount) * 100) / 100;
      at += k === 0 ? Math.floor(random() * 30) * 60_000 : (14 + Math.floor(random() * 20)) * DAY;
      const method = random() < 0.7 ? "CARD" : random() < 0.8 ? "CASH" : "CHQ";
      payment.push({
        pay_no: 900_000 + payment.length + 1,
        visit_no: one.visit_no,
        paid_at: stamp(Math.min(at, TO)),
        amount: money(amount),
        method,
        ref: method === "CHQ" ? `CHQ ${100 + Math.floor(random() * 900)}` : null,
        updated_at: stamp(
          Math.min(TO, at + (random() < 0.03 ? Math.floor(random() * 90) * DAY : 0)),
        ),
      });
    }
  }
  return {
    cust,
    animal: animal.map(({ branch, ...rest }) => rest),
    visit: visit.map(({ cust_no, ...rest }) => rest),
    payment,
  };
}

const TABLES = `
create table cust (
  cust_no integer primary key,
  surname varchar(40) not null,
  given_name varchar(40),
  phone varchar(20),
  email varchar(80),
  town varchar(40),
  branch char(3) not null,
  active_yn char(1) not null default 'Y',
  opened_on date not null,
  last_modified timestamp not null
);
comment on table cust is 'VetBase clients. branch: NTH Northside, RIV Riverside, HIL Hilltop.';
create table animal (
  animal_no integer primary key,
  cust_no integer not null references cust,
  name varchar(40) not null,
  species varchar(12) not null,
  breed varchar(40),
  born_on date,
  weight_kg numeric(5,2),
  deceased_yn char(1) not null default 'N'
);
comment on table animal is 'VetBase patients: each client''s pets.';
create table visit (
  visit_no integer primary key,
  animal_no integer not null references animal,
  branch char(3) not null,
  seen_at timestamp not null,
  vet_code varchar(4) not null,
  reason_cd varchar(8) not null,
  notes text,
  fee_amt numeric(9,2) not null,
  status char(1) not null,
  updated_at timestamp not null
);
comment on table visit is 'VetBase visits. seen_at is Pacific time. status: C complete, X canceled, N no-show. fee_amt in dollars.';
create index visit_updated_at on visit (updated_at);
create table payment (
  pay_no bigint primary key,
  visit_no integer not null references visit,
  paid_at timestamp not null,
  amount numeric(9,2) not null,
  method varchar(6) not null,
  ref varchar(20),
  updated_at timestamp not null
);
comment on table payment is 'VetBase payments against visits, in dollars. method: CARD, CASH, CHQ.';
create index payment_updated_at on payment (updated_at);
`;

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

/** Inserts rows in batches, as one statement each. */
async function insert(client, table, rows) {
  const columns = Object.keys(rows[0]);
  for (let from = 0; from < rows.length; from += 500) {
    const batch = rows.slice(from, from + 500);
    const values = [];
    const tuples = batch.map((row, r) => {
      for (const column of columns) values.push(row[column]);
      return `(${columns.map((_, c) => `$${r * columns.length + c + 1}`).join(", ")})`;
    });
    await client.query(
      `insert into ${table} (${columns.join(", ")}) values ${tuples.join(", ")}`,
      values,
    );
  }
}

/**
 * Makes the old records database on the Postgres `adminUrl` names (a role that may create
 * databases and roles), unless it is already there at this version. Says what it did, and how
 * many rows each table holds.
 */
export async function makeOldRecords(adminUrl) {
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  await admin.connect();
  try {
    await admin.query("select pg_advisory_lock($1)", [LOCK]);
    const { database, user, password } = OLD_RECORDS;
    const have = await admin.query(
      "select shobj_description(oid, 'pg_database') as mark from pg_database where datname = $1",
      [database],
    );
    const role = await admin.query("select 1 from pg_roles where rolname = $1", [user]);
    const sql = (text) => admin.query(text);
    if (role.rowCount === 0) {
      await sql(`create role ${user} login password '${password}'`);
    } else {
      await sql(`alter role ${user} login password '${password}'`);
    }
    // Whatever a client asks, its sessions only read.
    await sql(`alter role ${user} set default_transaction_read_only = on`);
    if (have.rowCount === 0) await sql(`create database ${database}`);
    const made = have.rows[0]?.mark !== MARK;
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    const records = new pg.Client({ connectionString: url.toString() });
    await records.connect();
    try {
      if (made) {
        const rows = oldRecordRows();
        await records.query("begin");
        await records.query("drop table if exists payment, visit, animal, cust cascade");
        await records.query(TABLES);
        for (const table of ["cust", "animal", "visit", "payment"]) {
          await insert(records, table, rows[table]);
        }
        await records.query("revoke create on schema public from public");
        await records.query(`grant usage on schema public to ${user}`);
        await records.query(`grant select on all tables in schema public to ${user}`);
        await records.query("commit");
        await records.query("analyze");
      }
      const counts = {};
      for (const table of ["cust", "animal", "visit", "payment"]) {
        counts[table] = Number(
          (await records.query(`select count(*)::int as n from ${quote(table)}`)).rows[0].n,
        );
      }
      // Only its own role, and whoever made it, may connect.
      await sql(`revoke connect on database ${database} from public`);
      await sql(`grant connect on database ${database} to ${user}`);
      if (made)
        await admin.query(`comment on database ${database} is '${MARK.replaceAll("'", "''")}'`);
      return { made, counts };
    } finally {
      await records.end();
    }
  } finally {
    await admin.end();
  }
}
