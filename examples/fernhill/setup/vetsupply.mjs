// VetSupply's catalog database: the MySQL database of Fernhill's supplier, which Fernhill's
// account may read. It is a data source for extracts to read (#602): two tables in VetSupply's own
// naming. Its orders are not here: Fernhill reads those from VetSupply's API (platform/supplies/),
// and this database holds what the API does not give, the catalog and every price it has had.
//
//   product       the catalog: sku, name, category, pack, list_price decimal(9,2) in dollars,
//                 in_stock tinyint(1), updated_at datetime
//   price_change  each price a product has had: change_id, sku, price decimal(9,2),
//                 effective_at datetime, updated_at datetime
//
// Its times are `datetime`, without a zone, in VetSupply's own Central time (its warehouse is in
// Kansas City), and its money is dollars: both are for the type map and `zones:` to decide.
// `in_stock` is MySQL's boolean, a `tinyint(1)`. `updated_at` moves when a row changes.
//
// The rows are the same on every machine on the same day: a seeded generator makes two years of
// prices up to the day the seed runs. The database is made under its own name, with a user that
// may only read it. A database already made at this version on this day is left as it is.
import { createRequire } from "node:module";

const mysql = createRequire(new URL("../../../packages/db/package.json", import.meta.url))(
  "mysql2/promise",
);

export const VETSUPPLY = {
  database: "vetsupply",
  user: "vetsupply_reader",
  password: "vetsupply-read-2026",
  /** Raised when the tables or their rows change, so that a database made before is made again. */
  version: 1,
};
// One seed at a time makes it: copies of Fernhill are seeded side by side.
const LOCK = "fernhill-vetsupply";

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

// What Fernhill stocks (its inventory's SKUs, and what it pays, in cents), then what it does not.
const CATALOG = [
  ["VAC-DHPP", "Canine DHPP vaccine, 25 doses", "Vaccines", "25 x 1 mL", 820],
  ["VAC-LEPTO", "Leptospirosis vaccine, 25 doses", "Vaccines", "25 x 1 mL", 640],
  ["VAC-FEL", "Feline FVRCP vaccine, 25 doses", "Vaccines", "25 x 1 mL", 710],
  ["VAC-RHD2", "Rabbit RHDV2 vaccine, 10 doses", "Vaccines", "10 x 0.5 mL", 1150],
  ["MED-MELOX", "Meloxicam oral suspension 1.5 mg/mL", "Medicines", "32 mL", 960],
  ["MED-AMOX", "Amoxicillin 250 mg", "Medicines", "100 tablets", 1480],
  ["MED-INSUL", "Vetsulin", "Medicines", "10 mL", 4350],
  ["ANA-ISO", "Isoflurane", "Anaesthesia", "250 mL", 6200],
  ["ANA-PROP", "Propofol", "Anaesthesia", "20 mL", 1890],
  ["SUP-GLOVE", "Nitrile gloves", "Consumables", "box of 100", 690],
  ["SUP-SUTURE", "Absorbable sutures 3-0", "Consumables", "box of 12", 5400],
  ["SUP-SYR", "Syringes 3 mL", "Consumables", "box of 100", 850],
  ["FOOD-RENAL", "Renal diet, feline", "Diets", "8.8 lb bag", 3150],
  ["FOOD-GI", "Gastrointestinal diet, canine", "Diets", "27.5 lb bag", 5620],
  ["VAC-RAB", "Rabies vaccine, 10 doses", "Vaccines", "10 x 1 mL", 980],
  ["VAC-BORD", "Bordetella intranasal vaccine", "Vaccines", "25 doses", 1260],
  ["MED-CEPH", "Cephalexin 500 mg", "Medicines", "100 capsules", 2140],
  ["MED-GABA", "Gabapentin 100 mg", "Medicines", "100 capsules", 1720],
  ["MED-MARO", "Maropitant injection 10 mg/mL", "Medicines", "20 mL", 7480],
  ["MED-PRED", "Prednisolone 5 mg", "Medicines", "100 tablets", 640],
  ["ANA-KET", "Ketamine 100 mg/mL", "Anaesthesia", "10 mL", 2260],
  ["ANA-DEX", "Dexmedetomidine 0.5 mg/mL", "Anaesthesia", "10 mL", 8840],
  ["SUP-GAUZE", "Gauze swabs 4 x 4", "Consumables", "pack of 200", 920],
  ["SUP-CATH", "IV catheters 22 G", "Consumables", "box of 50", 3360],
  ["SUP-BAND", "Cohesive bandage 5 cm", "Consumables", "box of 24", 2750],
  ["SUP-COLLAR", "Recovery collars, assorted", "Consumables", "pack of 10", 3890],
  ["FOOD-URI", "Urinary diet, feline", "Diets", "8.8 lb bag", 3320],
  ["FOOD-DERM", "Skin support diet, canine", "Diets", "22 lb bag", 6140],
  ["FOOD-WEIGHT", "Weight control diet, canine", "Diets", "17.6 lb bag", 4980],
  ["FOOD-KIT", "Kitten growth diet", "Diets", "7 lb bag", 2410],
];

const DAY = 86_400_000;
/**
 * A time without a zone, as VetSupply writes one: its Central clock's wall time. Six hours behind
 * UTC is near enough for made-up rows (it is five in summer), and the same on every machine.
 */
const central = (ms) => new Date(ms - 6 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
const money = (n) => n.toFixed(2);

/** The day the rows end on: the seed's day, at midnight UTC, unless one is given. */
export const vetsupplyDay = (now = Date.now()) => new Date(Math.floor(now / DAY) * DAY);

/**
 * The rows of both tables for the day `until` (a Date at midnight UTC), the same each time for
 * the same day: two years of prices, the newest a few days before it.
 */
export function vetsupplyRows(until = vetsupplyDay()) {
  const random = generator(5_0602);
  const end = until.getTime();
  const start = end - 730 * DAY;
  // A time in VetSupply's working day, 14:00 to 23:00 UTC, on a day between two instants.
  const workday = (from, to) => {
    const day = Math.floor((from + random() * Math.max(DAY, to - from)) / DAY) * DAY;
    return day + (14 * 60 + Math.floor(random() * 36) * 15) * 60_000;
  };
  const product = [];
  const price_change = [];
  for (const [sku, name, category, pack, cents] of CATALOG) {
    // Two years ago it cost about what Fernhill pays now, less a little; then it rose, now and then.
    let price = (cents / 100) * (0.86 + random() * 0.06);
    let at = start + Math.floor(random() * 60) * DAY;
    let last = at;
    while (at < end - 3 * DAY) {
      const effective = workday(at, at + DAY);
      // Most changes are entered the day they take effect; a few are corrected days later.
      const entered =
        random() < 0.12 ? effective + (1 + Math.floor(random() * 9)) * DAY : effective;
      price_change.push({
        sku,
        price: money(price),
        effective_at: central(effective),
        updated_at: central(Math.min(entered, end - DAY)),
      });
      last = Math.max(last, Math.min(entered, end - DAY));
      at = effective + (55 + Math.floor(random() * 120)) * DAY;
      price *= random() < 0.15 ? 0.96 : 1.02 + random() * 0.06;
    }
    const current = price_change.filter((one) => one.sku === sku).at(-1);
    // A few lines are out of stock: their row changed when they ran out.
    const out = random() < 0.12 || sku === "MED-INSUL";
    const ranOut = out ? end - (1 + Math.floor(random() * 20)) * DAY + 15 * 3_600_000 : 0;
    product.push({
      sku,
      name,
      category,
      pack,
      list_price: current.price,
      in_stock: out ? 0 : 1,
      updated_at: central(Math.max(last, ranOut)),
    });
  }
  price_change.sort((a, b) =>
    a.effective_at < b.effective_at ? -1 : a.effective_at > b.effective_at ? 1 : 0,
  );
  return {
    product,
    price_change: price_change.map((one, i) => ({ change_id: 7001 + i, ...one })),
  };
}

const MARK = (until) =>
  `Fernhill's VetSupply catalog, version ${VETSUPPLY.version}, to ${until.toISOString().slice(0, 10)}`;

const TABLES = (until) => `
create table product (
  sku varchar(20) not null primary key,
  name varchar(120) not null,
  category varchar(20) not null,
  pack varchar(40),
  list_price decimal(9,2) not null,
  in_stock tinyint(1) not null default 1,
  updated_at datetime not null,
  key product_updated_at (updated_at)
) comment '${MARK(until).replaceAll("'", "''")}';
create table price_change (
  change_id int not null primary key,
  sku varchar(20) not null,
  price decimal(9,2) not null,
  effective_at datetime not null,
  updated_at datetime not null,
  key price_change_updated_at (updated_at),
  constraint price_change_sku foreign key (sku) references product (sku)
) comment 'Each price a product has had, from effective_at. Times are Central, money dollars.';
`;

function connect(adminUrl, database) {
  const url = new URL(adminUrl);
  return mysql.createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ...(database ? { database } : {}),
    connectTimeout: 5000,
    multipleStatements: true,
    // MySQL 8.4 signs in with caching_sha2_password, which wants TLS; a dev server signs its own
    // certificate.
    ssl: { rejectUnauthorized: false },
  });
}

async function insert(db, table, rows) {
  const columns = Object.keys(rows[0]);
  for (let from = 0; from < rows.length; from += 500) {
    const batch = rows.slice(from, from + 500);
    await db.query(
      `insert into \`${table}\` (${columns.map((c) => `\`${c}\``).join(", ")}) values ?`,
      [batch.map((row) => columns.map((column) => row[column]))],
    );
  }
}

/**
 * Makes the VetSupply database on the MySQL `adminUrl` names (a user that may create databases
 * and users, such as root), unless it is already there at this version for this day. Says what
 * it did, and how many rows each table holds.
 */
export async function makeVetsupply(adminUrl, until = vetsupplyDay()) {
  const admin = await connect(adminUrl);
  try {
    const [[locked]] = await admin.query("select get_lock(?, 120) as ok", [LOCK]);
    if (locked.ok !== 1) throw new Error("another seed held the VetSupply database for 2 minutes");
    const { database, user, password } = VETSUPPLY;
    const [marks] = await admin.query(
      "select table_comment as mark from information_schema.tables where table_schema = ? and table_name = 'product'",
      [database],
    );
    const made = marks[0]?.mark !== MARK(until);
    await admin.query(`create user if not exists '${user}'@'%' identified by '${password}'`);
    await admin.query(`alter user '${user}'@'%' identified by '${password}'`);
    if (made) {
      const rows = vetsupplyRows(until);
      await admin.query(`drop database if exists \`${database}\``);
      await admin.query(`create database \`${database}\``);
      await admin.query(`use \`${database}\``);
      await admin.query(TABLES(until));
      await insert(admin, "product", rows.product);
      await insert(admin, "price_change", rows.price_change);
    }
    // It may read the tables and see them, and nothing else.
    await admin.query(`grant select, show view on \`${database}\`.* to '${user}'@'%'`);
    const counts = {};
    for (const table of ["product", "price_change"]) {
      const [[found]] = await admin.query(`select count(*) as n from \`${database}\`.\`${table}\``);
      counts[table] = Number(found.n);
    }
    await admin.query("select release_lock(?)", [LOCK]);
    return { made, counts };
  } finally {
    await admin.end();
  }
}

/** Drops the database and its user: `node setup/vetsupply.mjs --drop <admin url>`. */
export async function dropVetsupply(adminUrl) {
  const admin = await connect(adminUrl);
  try {
    await admin.query(`drop database if exists \`${VETSUPPLY.database}\``);
    await admin.query(`drop user if exists '${VETSUPPLY.user}'@'%'`);
  } finally {
    await admin.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === "--drop") {
  await dropVetsupply(process.argv[3] ?? process.env.VETSUPPLY_ADMIN_URL);
  console.log(`Dropped ${VETSUPPLY.database} and ${VETSUPPLY.user}.`);
}
