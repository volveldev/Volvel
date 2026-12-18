// Builds Fernhill Veterinary Group on a running instance, as its people would:
// the tenant and its members, two workspaces, the outside systems, the code
// deployed and promoted, a few weeks of data, and a morning's activity.
//
//   node setup/setup.mjs [--reset]
//
// VOLVEL_URL (default http://localhost:8080), and the instance's first
// operator in VOLVEL_ADMIN_EMAIL and VOLVEL_ADMIN_PASSWORD. The stand-ins
// must be running: node stand-ins/server.mjs. --reset deletes an existing
// fernhill tenant first. What to sign in with is written to .platform/demo.json.
// It also makes the old records database for the data source old-records (old-records.mjs):
// OLD_RECORDS_ADMIN_URL and OLD_RECORDS_FOR_INSTANCE, below, say where. And VetSupply's catalog
// database on MySQL for the data source vetsupply (vetsupply.mjs), and Riverside's lab database on
// SQL Server for the data source lab (lab.mjs), which only a worker of the clinic's pool reaches,
// run from the image volvel/worker in Docker: VETSUPPLY_ADMIN_URL, LAB_ADMIN_URL and
// FERNHILL_WORKER_IMAGE, below, say where and which.
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fillLab, LAB, labDay, makeLab } from "./lab.mjs";
import { makeOldRecords, OLD_RECORDS } from "./old-records.mjs";
import { makeVetsupply, VETSUPPLY } from "./vetsupply.mjs";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(HERE, "../../packages/cli/dist/bin.js");
const URL_ = (process.env.VOLVEL_URL ?? "http://localhost:8080").replace(/\/$/, "");
const ADMIN = {
  email: process.env.VOLVEL_ADMIN_EMAIL ?? "admin@example.com",
  password: process.env.VOLVEL_ADMIN_PASSWORD ?? "change-me-please",
};
const STAND_INS = process.env.STAND_INS ?? "http://127.0.0.1:4020";
// The address the instance and its workers call the stand-ins at, which is stored in the tenant's
// connections. It is STAND_INS unless they reach the machine by another name: on a Compose install
// they run in containers, where 127.0.0.1 is the container itself.
const STAND_INS_FOR_INSTANCE = (process.env.STAND_INS_FOR_INSTANCE ?? STAND_INS).replace(
  /\/+$/,
  "",
);
// The old records database (old-records.mjs) is made on a Postgres the instance reaches. On this
// machine's instance that is the dev stack's own server, made through its superuser, as a person
// would with psql. An instance elsewhere (Fly) cannot reach a Postgres here, so the database is
// made only where OLD_RECORDS_ADMIN_URL says; without it the binding is skipped, and said so.
// OLD_RECORDS_FOR_INSTANCE is that server's `host:port` as the instance reaches it, when not the
// same (a Compose install, where 127.0.0.1 is the container itself).
const LOCAL_INSTANCE = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(URL_).hostname);
const OLD_RECORDS_ADMIN_URL =
  process.env.OLD_RECORDS_ADMIN_URL ??
  (LOCAL_INSTANCE ? "postgres://platform:platform@localhost:54329/postgres" : undefined);
// VetSupply's catalog (vetsupply.mjs) is made on a MySQL the instance reaches, and Riverside's lab
// (lab.mjs) on a SQL Server only the clinic's worker reaches: on this machine, the dev stack's
// (`docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d`), as their admins.
// An instance elsewhere reaches neither, so each is made only where its variable says.
// VETSUPPLY_FOR_INSTANCE is the MySQL's `host:port` as the instance reaches it, when not the same.
const VETSUPPLY_ADMIN_URL =
  process.env.VETSUPPLY_ADMIN_URL ??
  (LOCAL_INSTANCE ? "mysql://root:volvel-dev@127.0.0.1:33069" : undefined);
const LAB_ADMIN_URL =
  process.env.LAB_ADMIN_URL ??
  (LOCAL_INSTANCE ? "mssql://sa:Volvel-dev-1@127.0.0.1:14339" : undefined);
// The clinic's network: its worker runs in Docker on this machine's network, and knows the lab's
// SQL Server by a name only it has, so nothing else on the machine, the instance included, reaches
// the lab by the address its binding holds.
const LAB_HOST = "lab.riverside-clinic.internal";
const CLINIC_POOL = "riverside-clinic";
const PASSWORD = "fernhill-demo-2026";
// FERNHILL_SLUG makes a copy of Fernhill beside the first (the browser suite runs on several, one
// per worker). People are instance-wide accounts: a copy adds the existing Maya, Rowan... to
// itself, with their one password. A copy's hostname is `<slug>.localhost`, and it writes no
// demo.json (the first copy's file is the one that says what to sign in with).
const SLUG = process.env.FERNHILL_SLUG ?? "fernhill";
const IS_COPY = SLUG !== "fernhill";
const PAYFERN_SECRET = "whsec_fernhill_demo";
// The version of the repository's widget the dashboard places: read from its definition, so that
// raising the version there does not leave the setup placing one that is not deployed.
const CLINIC_LOAD_VERSION = /version:\s*"([^"]+)"/.exec(
  readFileSync(join(HERE, "src/widgets/clinic-load/widget.ts"), "utf8"),
)?.[1];
const LOCUMS = 60;
const SUPPLIERS = 220;

const step = (text) => console.log(`\n▸ ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A signed-in client: a browser's session, as the console has. */
async function session(email, password, path = "/auth/sign-in/email") {
  const response = await fetch(`${URL_}/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: URL_ },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok)
    throw new Error(`Signing in as ${email}: ${response.status} ${await response.text()}`);
  return client(
    response.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  );
}
function client(cookie) {
  const call = async (method, path, body, { allow = [] } = {}) => {
    const response = await fetch(`${URL_}/api/v1${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        origin: URL_,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    const parsed = text
      ? (() => {
          try {
            return JSON.parse(text);
          } catch {
            return text;
          }
        })()
      : null;
    if (!response.ok && !allow.includes(response.status)) {
      throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 800)}`);
    }
    return parsed;
  };
  /** Sends a file as the request body, as an upload does. */
  const upload = async (path, content, type) => {
    const response = await fetch(`${URL_}/api/v1${path}`, {
      method: "PUT",
      headers: { ...(cookie ? { cookie } : {}), origin: URL_, "content-type": type },
      body: content,
    });
    if (!response.ok) throw new Error(`PUT ${path}: ${response.status} ${await response.text()}`);
  };
  return {
    upload,
    get: (path, options) => call("GET", path, undefined, options),
    post: (path, body = {}, options) => call("POST", path, body, options),
    put: (path, body = {}, options) => call("PUT", path, body, options),
    patch: (path, body = {}, options) => call("PATCH", path, body, options),
    delete: (path, options) => call("DELETE", path, undefined, options),
  };
}

const ready = await fetch(`${STAND_INS}/`).catch(() => null);
if (!ready?.ok) {
  console.error(
    `The stand-ins are not running at ${STAND_INS}. Start them: node stand-ins/server.mjs`,
  );
  process.exit(1);
}

step(`Signing in to ${URL_} as the operator`);
const admin = await session(ADMIN.email, ADMIN.password);

const existing = (await admin.get(`/tenants?search=${SLUG}&limit=200`)).items.find(
  (one) => one.slug === SLUG,
);
if (existing) {
  if (!process.argv.includes("--reset")) {
    console.error(`A tenant "${SLUG}" exists. Run again with --reset to delete it and start over.`);
    process.exit(1);
  }
  step("Deleting the existing fernhill tenant");
  const old = `/tenants/${existing.id}`;
  // A tenant with runs still going is not deleted: cancel them first, under an access grant.
  const opened = await admin.post(`${old}/access-grants`, {
    reason: "Resetting the Fernhill demo",
    roleId: "00000000-0000-7000-8000-000000000002",
    durationMinutes: 15,
  });
  for (const ws of (await admin.get(`${old}/workspaces`)).items) {
    const W = `${old}/workspaces/${ws.id}`;
    for (const status of ["queued", "running", "waiting"]) {
      for (const one of (
        await admin.get(`${W}/flow-runs?status=${status}&limit=200`, { allow: [400] })
      )?.items ?? []) {
        await admin.post(`${W}/flow-runs/${one.id}/cancel`, {}, { allow: [404, 409] });
      }
      for (const one of (await admin.get(`${W}/runs?status=${status}&limit=200`, { allow: [400] }))
        ?.items ?? []) {
        await admin.post(`${W}/runs/${one.id}/cancel`, {}, { allow: [404, 409] });
      }
    }
    // A model's run that a schedule started is work in progress too.
    for (const one of (
      await admin.get(`${W}/pipeline-runs?status=running&limit=200`, { allow: [400, 404] })
    )?.items ?? []) {
      await admin.post(`${W}/pipeline-runs/${one.id}/cancel`, {}, { allow: [404, 409] });
    }
  }
  await admin.delete(`${old}/access-grants/${opened.id}`);
  for (let tries = 0; ; tries += 1) {
    const done = await admin.post(`${old}/deletion`, { confirm: SLUG }, { allow: [409] });
    if (!done?.status || done.status !== 409) break;
    if (tries > 20) throw new Error(`The old tenant could not be deleted: ${done.detail}`);
    await sleep(500);
  }
}

// ----- The tenant and its people -----

step("Creating the tenant, and opening operator access to set it up");
const tenant = await admin.post("/tenants", {
  slug: SLUG,
  name: IS_COPY ? `Fernhill Veterinary Group (${SLUG})` : "Fernhill Veterinary Group",
});
const T = `/tenants/${tenant.id}`;
// Before a grant the operator sees nothing inside the tenant. The built-in admin role has a fixed ID.
let builtin = { tenant_admin: "00000000-0000-7000-8000-000000000002" };
const grant = await admin.post(`${T}/access-grants`, {
  reason: "Setting up the Fernhill demo tenant",
  roleId: builtin.tenant_admin,
  durationMinutes: 240,
});
builtin = Object.fromEntries((await admin.get(`${T}/roles`)).items.map((r) => [r.name, r.id]));

const PEOPLE = [
  {
    email: "maya.brooks@fernhill.example",
    name: "Maya Brooks",
    role: "tenant_admin",
    about: "Practice owner",
  },
  {
    email: "rowan.ellis@fernhill.example",
    name: "Rowan Ellis",
    role: "workspace_admin",
    about: "Group practice manager",
  },
  {
    email: "devi.shah@fernhill.example",
    name: "Devi Shah",
    role: "developer",
    about: "Contract developer",
  },
  {
    email: "amara.okafor@fernhill.example",
    name: "Dr. Amara Okafor",
    role: "viewer",
    about: "Clinical director",
  },
];
/**
 * Adds a member: the account is made if the email has none, else the existing person is added
 * (the password is then ignored). Copies seeded at once may both try to make the same new
 * account, so the one that loses asks again and finds it.
 */
async function addMember(body) {
  for (let tries = 0; ; tries += 1) {
    try {
      return await admin.post(`${T}/members`, body);
    } catch (error) {
      if (tries >= 5) throw error;
      await sleep(300 + Math.random() * 700);
    }
  }
}
/**
 * An account left with no tenant loses its password, as the old tenant's people were when --reset
 * deleted it, and adding it again keeps the account as it is. So after a reset each person who
 * signs in gets the demo password back through a one-time link, as an operator would give one.
 * The locums never sign in, and are left without one.
 */
async function givePasswordBack(id) {
  const link = await admin.post(`/members/${id}/password-link`);
  if (!link.url) {
    console.error(
      "This instance emails password links, so --reset cannot give the people back their passwords. Seed a fresh instance.",
    );
    process.exit(1);
  }
  const token = new URL(link.url).pathname.split("/").pop();
  await client("").post(`/member-password-links/${token}`, { password: PASSWORD });
}
const members = {};
for (const person of PEOPLE) {
  const created = await addMember({
    email: person.email,
    name: person.name,
    password: PASSWORD,
  });
  members[person.email] = created.id;
  await admin.post(`${T}/bindings`, {
    principalType: "member",
    principalId: created.id,
    roleId: builtin[person.role],
  });
}
// Locums: sixty more members with no role, so that the member list has a second page
// (it loads fifty at a time). Named Locum 01 to Locum 60, at locum.NN@fernhill.example.
step(`Adding ${LOCUMS} locum members, so the members list pages`);
for (let from = 1; from <= LOCUMS; from += 10) {
  await Promise.all(
    Array.from({ length: Math.min(10, LOCUMS - from + 1) }, (_, i) => {
      const number = String(from + i).padStart(2, "0");
      return addMember({
        email: `locum.${number}@fernhill.example`,
        name: `Locum ${number}`,
        password: PASSWORD,
      });
    }),
  );
}
if (existing) for (const id of Object.values(members)) await givePasswordBack(id);
const managers = await admin.post(`${T}/groups`, {
  name: "Practice managers",
  description: "Decide stock orders over the threshold.",
});
for (const email of ["maya.brooks@fernhill.example", "rowan.ellis@fernhill.example"]) {
  await admin.put(`${T}/groups/${managers.id}/members/${members[email]}`);
}
// Billing: who may mark an invoice paid besides the practice managers (the Invoice detail's
// "Mark paid" is limited to both groups, phase 28). Rowan is in both; Devi is only here.
const billing = await admin.post(`${T}/groups`, {
  name: "Billing",
  description: "Mark invoices paid, with the practice managers.",
});
const BILLING_MEMBERS = ["rowan.ellis@fernhill.example", "devi.shah@fernhill.example"];
for (const email of BILLING_MEMBERS) {
  await admin.put(`${T}/groups/${billing.id}/members/${members[email]}`);
}
// Devi deploys to the sandbox and promotes: the developer role writes deployments but not promotions.
await admin.post(`${T}/bindings`, {
  principalType: "member",
  principalId: members["devi.shah@fernhill.example"],
  roleId: builtin.deployer,
});

step("Creating the workspaces: clinics (production) and sandbox (dev)");
const prod = await admin.post(`${T}/workspaces`, {
  slug: "clinics",
  name: "Clinics",
  type: "production",
});
const dev = await admin.post(`${T}/workspaces`, {
  slug: "sandbox",
  name: "Sandbox",
  type: "dev",
  linkedWorkspaceId: prod.id,
});

step("Creating the phone assistant's service account and its key");
const assistant = await admin.post(`${T}/service-accounts`, {
  name: "phone-assistant",
  description: "The AI agent that answers the clinics' phones. Connects over MCP to Clinics.",
});
const assistantKey = await admin.post(`${T}/service-accounts/${assistant.id}/api-keys`, {
  name: "Phone line agent",
});

step("Creating end-user groups and front-desk accounts");
const euGroups = {};
for (const [name, description] of [
  ["Front desk", "Everyone on a front desk. Opens the Front desk app."],
  ["northside", "Northside clinic staff. Sees Northside's rows."],
  ["riverside", "Riverside clinic staff. Sees Riverside's rows."],
  ["hilltop", "Hilltop clinic staff. Sees Hilltop's rows."],
]) {
  euGroups[name] = (await admin.post(`${T}/end-user-groups`, { name, description })).id;
}
const anonymous = client("");
/**
 * Where the instance keeps its mail, as this machine sees it: its MAIL_CAPTURE_DIR, a folder of one
 * file a message (each starts `To: <address>`). Or a mail log of JSON lines (`mail.jsonl`, one
 * message a line with `to` and `text` or `body`), named itself or found in that folder. Where the
 * instance sends mail, an invitation is not handed back, and is read from there.
 */
const MAIL_DIR = process.env.MAIL_CAPTURE_DIR ?? process.env.E2E_MAIL_DIR;
const SET_PASSWORD = /https?:\/\/\S+\/set-password\?token=[^\s"\\]+/;

/** The bodies of the messages to `email`, newest first. */
function mailTo(email) {
  if (!existsSync(MAIL_DIR)) {
    throw new Error(
      `MAIL_CAPTURE_DIR is ${MAIL_DIR}, and there is no such folder or file here. Give the folder where the instance keeps its mail, as this machine sees it.`,
    );
  }
  const fromLog = (file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .flatMap((line) => {
        try {
          const message = JSON.parse(line);
          return message.to === email ? [String(message.text ?? message.body ?? "")] : [];
        } catch {
          return [];
        }
      })
      .reverse();
  if (statSync(MAIL_DIR).isFile()) return fromLog(MAIL_DIR);
  const log = join(MAIL_DIR, "mail.jsonl");
  const files = readdirSync(MAIL_DIR)
    .filter((file) => file !== "mail.jsonl")
    .sort()
    .reverse()
    .map((file) => readFileSync(join(MAIL_DIR, file), "utf8"))
    .filter((text) => text.startsWith(`To: ${email}\n`));
  return [...files, ...(existsSync(log) ? fromLog(log) : [])];
}

async function invitationLink(made, email) {
  if (made.invitation.url) return made.invitation.url;
  if (!MAIL_DIR) {
    throw new Error(
      `The instance emailed the invitation to ${email}. Set MAIL_CAPTURE_DIR to the folder where it keeps its mail, so that the setup can read the link.`,
    );
  }
  for (let i = 0; i < 50; i++) {
    for (const text of mailTo(email)) {
      const link = SET_PASSWORD.exec(text);
      if (link) return link[0];
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`No mail to ${email} in ${MAIL_DIR} holds the invitation.`);
}

/** An end user with a password, through the invitation link as the person would. */
async function endUser(email, name, groups, attributes) {
  const made = await admin.post(`${T}/end-users`, { email, name });
  const token = new URL(await invitationLink(made, email)).searchParams.get("token");
  await anonymous.post(`${T}/end-user-auth/passwords`, { token, password: PASSWORD });
  for (const group of groups)
    await admin.put(`${T}/end-user-groups/${euGroups[group]}/members/${made.endUser.id}`);
  if (attributes) await admin.patch(`${T}/end-users/${made.endUser.id}`, { attributes });
  return made.endUser.id;
}
const desk = [
  ["jess.morgan@fernhill.example", "Jess Morgan", "northside"],
  ["omar.haddad@fernhill.example", "Omar Haddad", "riverside"],
  ["lena.fischer@fernhill.example", "Lena Fischer", "hilltop"],
];
for (const [email, name, clinic] of desk) await endUser(email, name, ["Front desk", clinic]);

// ----- The outside systems, per workspace -----

step("Connecting TextLine and VetSupply, and storing PayFern's signing secret");
for (const ws of [prod, dev]) {
  const W = `${T}/workspaces/${ws.id}`;
  await admin.put(`${W}/connection-bindings/sms`, {
    config: {
      baseUrl: `${STAND_INS_FOR_INSTANCE}/textline`,
      testPath: "/ping",
      auth: { type: "bearer" },
    },
    credential: "tl_demo_7f3a9c",
  });
  await admin.put(`${W}/connection-bindings/supplier`, {
    config: {
      baseUrl: `${STAND_INS_FOR_INSTANCE}/vetsupply`,
      testPath: "/ping",
      auth: { type: "bearer" },
    },
    credential: "vs_demo_51be22",
  });
  await admin.put(`${W}/secrets/PAYFERN_SIGNING_SECRET`, { value: PAYFERN_SECRET });
}

// VetBase's records, for extracts to read: the repository declares `old-records`
// (platform/old-records.data_source.yaml), and each workspace binds it here with the database's own
// read-only role, not the platform's.
step("Making the old records database, and binding it as the data source old-records");
let oldRecords = null;
if (!OLD_RECORDS_ADMIN_URL) {
  console.log(
    `   Skipped: ${URL_} is not on this machine, so it may not reach a Postgres here. Set OLD_RECORDS_ADMIN_URL to a Postgres the instance reaches (and OLD_RECORDS_FOR_INSTANCE to its host:port as the instance sees it) to make and bind it. old-records stays "Not set up here".`,
  );
} else {
  try {
    const { made, counts } = await makeOldRecords(OLD_RECORDS_ADMIN_URL);
    const server = new URL(OLD_RECORDS_ADMIN_URL);
    const [host, port] = (
      process.env.OLD_RECORDS_FOR_INSTANCE ?? `${server.hostname}:${server.port || 5432}`
    ).split(":");
    oldRecords = {
      host,
      port: Number(port || 5432),
      database: OLD_RECORDS.database,
      user: OLD_RECORDS.user,
      rows: counts,
    };
    console.log(
      `   ${made ? "Made" : "Already there, left as it was:"} ${OLD_RECORDS.database} (${Object.entries(
        counts,
      )
        .map(([table, n]) => `${table} ${n}`)
        .join(", ")})`,
    );
  } catch (error) {
    console.log(
      `   Skipped: the old records database could not be made at ${new URL(OLD_RECORDS_ADMIN_URL).host} (${error.message}). old-records stays "Not set up here".`,
    );
  }
  if (oldRecords) {
    const { rows: _rows, ...config } = oldRecords;
    for (const ws of [prod, dev]) {
      await admin.put(`${T}/workspaces/${ws.id}/data-source-bindings/old-records`, {
        config,
        password: OLD_RECORDS.password,
      });
    }
  }
}

// VetSupply's catalog, on its MySQL: the repository declares `vetsupply`
// (platform/vetsupply.data_source.yaml), and each workspace binds it here with the database's own
// read-only user. Volvel reaches it directly, as it reaches old-records.
step("Making VetSupply's catalog database on MySQL, and binding it as the data source vetsupply");
let vetsupply = null;
if (!VETSUPPLY_ADMIN_URL) {
  console.log(
    `   Skipped: ${URL_} is not on this machine, so it may not reach a MySQL here. Set VETSUPPLY_ADMIN_URL to a MySQL the instance reaches (and VETSUPPLY_FOR_INSTANCE to its host:port as the instance sees it) to make and bind it. vetsupply stays "Not set up here".`,
  );
} else {
  try {
    const { made, counts } = await makeVetsupply(VETSUPPLY_ADMIN_URL);
    const server = new URL(VETSUPPLY_ADMIN_URL);
    const [host, port] = (
      process.env.VETSUPPLY_FOR_INSTANCE ?? `${server.hostname}:${server.port || 3306}`
    ).split(":");
    vetsupply = {
      host,
      port: Number(port || 3306),
      database: VETSUPPLY.database,
      user: VETSUPPLY.user,
      rows: counts,
    };
    console.log(
      `   ${made ? "Made" : "Already there, left as it was:"} ${VETSUPPLY.database} (${Object.entries(
        counts,
      )
        .map(([table, n]) => `${table} ${n}`)
        .join(", ")})`,
    );
  } catch (error) {
    console.log(
      `   Skipped: VetSupply's database could not be made at ${new URL(VETSUPPLY_ADMIN_URL).host} (${error.message}). Start MySQL with "docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d mysql", or set VETSUPPLY_ADMIN_URL. vetsupply stays "Not set up here".`,
    );
  }
  if (vetsupply) {
    const { rows: _rows, ...config } = vetsupply;
    for (const ws of [prod, dev]) {
      // MySQL 8.4 signs in over TLS; a dev server's certificate is its own, so it is not checked.
      await admin.put(`${T}/workspaces/${ws.id}/data-source-bindings/vetsupply`, {
        connector: "mysql",
        config: { ...config, tls: "encrypt" },
        password: VETSUPPLY.password,
      });
    }
  }
}

// Riverside's lab analyser keeps its results in a SQL Server in the clinic, which only a worker on
// the clinic's network reaches. The repository declares `lab` (platform/lab.data_source.yaml), and
// each workspace binds it as reached by workers only, of the pool riverside-clinic. The seed runs
// that worker from the image volvel/worker, in Docker. Its table is made now, so that the deploy
// below has its columns; its rows are made once the workspaces have their pets.
step("Making Riverside's lab database on SQL Server, and starting the clinic's worker in Docker");
let lab = null;
/** Why the lab is not set up here, said once, or null when it is. */
const labSkipped = (why) =>
  console.log(
    `   Skipped: ${why} lab stays "Not set up here", and its extract has nothing to read.`,
  );
/** Runs docker, and answers what it printed, or throws what it said. */
const docker = (args, options = {}) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
/** Whether an image starts as root, as the worker's own image does now: it gives up root itself. */
function startsAsRoot(image) {
  try {
    const user = docker(["image", "inspect", "--format", "{{.Config.User}}", image])
      .toString()
      .trim();
    return user === "" || user === "root" || user === "0";
  } catch {
    return false;
  }
}

/**
 * The image of the clinic's worker: FERNHILL_WORKER_IMAGE, else one built here (volvel/worker:local),
 * else this release's from Docker Hub, else one built here now from this repository. Null, with
 * the reason, when none can be had.
 */
function workerImage() {
  const has = (image) => {
    try {
      docker(["image", "inspect", "--format", "{{.Id}}", image]);
      return true;
    } catch {
      return false;
    }
  };
  if (process.env.FERNHILL_WORKER_IMAGE) {
    const named = process.env.FERNHILL_WORKER_IMAGE;
    if (has(named)) return { image: named };
    try {
      docker(["pull", "--quiet", named]);
      return { image: named };
    } catch (error) {
      return {
        why: `FERNHILL_WORKER_IMAGE names ${named}, which Docker has not and could not pull (${
          String(error.stderr || error.message)
            .trim()
            .split("\n")[0]
        }).`,
      };
    }
  }
  if (has("volvel/worker:local"))
    return { image: "volvel/worker:local", said: "built here before" };
  const version = JSON.parse(
    readFileSync(join(HERE, "../../packages/worker/package.json"), "utf8"),
  ).version;
  try {
    docker(["pull", "--quiet", `volvel/worker:${version}`]);
    return { image: `volvel/worker:${version}`, said: "from Docker Hub" };
  } catch {
    // Not published, or no way out to Docker Hub: built from this repository, as the release does.
  }
  console.log(
    `   volvel/worker:${version} is not on Docker Hub here: building volvel/worker:local from this repository (docker build --target worker), once. It takes a few minutes.`,
  );
  try {
    docker(
      ["build", "--quiet", "--target", "worker", "-t", "volvel/worker:local", join(HERE, "../..")],
      {
        timeout: 20 * 60_000,
      },
    );
    return { image: "volvel/worker:local", said: "built here now" };
  } catch (error) {
    return {
      why: `the image volvel/worker could not be built here (${String(error.stderr || error.message)
        .trim()
        .split("\n")
        .at(-1)}).`,
    };
  }
}
if (!LAB_ADMIN_URL) {
  labSkipped(
    `${URL_} is not on this machine, so a worker here would not be one of its own. Set LAB_ADMIN_URL to a SQL Server a worker on this machine reaches to make and bind it.`,
  );
} else {
  let dockerOk = false;
  try {
    docker(["version", "--format", "{{.Server.Version}}"]);
    dockerOk = true;
  } catch {
    labSkipped("Docker is not running here, so the clinic's worker cannot be started.");
  }
  let found = null;
  if (dockerOk) {
    found = workerImage();
    if (found.why) labSkipped(found.why);
  }
  if (found?.image) {
    try {
      const { made } = await makeLab(LAB_ADMIN_URL);
      const server = new URL(LAB_ADMIN_URL);
      // The name only the worker has points to the server's address, as this machine reaches it.
      const address = (await lookup(server.hostname)).address;
      lab = {
        host: LAB_HOST,
        port: Number(server.port || 1433),
        database: LAB.database,
        login: LAB.login,
        pool: CLINIC_POOL,
        worker: { image: found.image, container: `${SLUG}-${CLINIC_POOL}-worker` },
        rows: null,
      };
      console.log(
        `   ${made ? "Made" : "Already there, left as it was:"} ${LAB.database}, its table result (its rows come once the pets are there)`,
      );
      // The clinic's worker: a credential for its pool, in a file only it reads, and the image run
      // on this machine's network with the lab's name added. A worker of an earlier seed is replaced.
      const credential = await admin.post(`${T}/worker-credentials`, {
        name: "Riverside clinic's lab worker",
        pool: CLINIC_POOL,
      });
      const tokenFile = join(HERE, `.platform/${lab.worker.container}.token`);
      mkdirSync(join(HERE, ".platform"), { recursive: true });
      writeFileSync(tokenFile, `${credential.token}\n`, { mode: 0o600 });
      chmodSync(tokenFile, 0o600);
      try {
        docker(["rm", "--force", lab.worker.container]);
      } catch {
        // None was running.
      }
      docker([
        "run",
        "--detach",
        "--name",
        lab.worker.container,
        "--label",
        `fernhill.tenant=${SLUG}`,
        "--restart",
        "unless-stopped",
        "--init",
        "--read-only",
        "--tmpfs",
        "/tmp",
        // The file is the person's who ran the seed, readable only by them. An image that starts as
        // root reads it, then runs its scripts as a user that cannot. An older image runs as its
        // own user from the start, and is given the person's, to read the file at all.
        ...(startsAsRoot(found.image) ? [] : ["--user", `${process.getuid()}:${process.getgid()}`]),
        "--network",
        "host",
        "--add-host",
        `${LAB_HOST}:${address}`,
        "--volume",
        `${tokenFile}:/run/secrets/worker_token:ro`,
        "--env",
        `VOLVEL_URL=${URL_}`,
        found.image,
        "--token-file",
        "/run/secrets/worker_token",
      ]);
      console.log(
        `   The clinic's worker runs in Docker as ${lab.worker.container}, from ${found.image}${found.said ? ` (${found.said})` : ""}, for the pool ${CLINIC_POOL}. It reaches the lab as ${LAB_HOST}:${lab.port}.`,
      );
    } catch (error) {
      lab = null;
      labSkipped(
        `the lab database or the clinic's worker could not be made (${
          String(error.stderr || error.message)
            .trim()
            .split("\n")[0]
        }). Start SQL Server with "docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d mssql", or set LAB_ADMIN_URL.`,
      );
    }
  }
  if (lab) {
    for (const ws of [prod, dev]) {
      await admin.put(`${T}/workspaces/${ws.id}/data-source-bindings/lab`, {
        connector: "sqlserver",
        config: {
          host: lab.host,
          port: lab.port,
          database: lab.database,
          signIn: { kind: "sql-login", user: lab.login },
          // A dev server's certificate is its own, so it is not checked.
          tls: "encrypt",
        },
        password: LAB.password,
        // Only a worker of the clinic's pool reaches it. The pool is named here as well as in the
        // definition, which arrives with the deploy below: the deploy reads the table's columns
        // as this worker reads them now.
        reach: "workers",
        pool: CLINIC_POOL,
      });
    }
    // The worker reads the source's tables once it is bound; the deploy needs them read.
    const readIn = async (ws) => {
      const L = `${T}/workspaces/${ws.id}/data-source-reads/lab`;
      for (let i = 0; i < 120; i += 1) {
        const tables = await admin.get(L, { allow: [404] });
        if (tables?.items?.some?.((one) => one.name === "result")) return true;
        if (i % 30 === 10) await admin.post(L, {}, { allow: [409, 503] });
        await sleep(500);
      }
      return false;
    };
    const read = await Promise.all([prod, dev].map(readIn));
    if (read.every(Boolean)) {
      console.log(`   The clinic's worker read lab's table in both workspaces.`);
    } else {
      console.log(
        `   The clinic's worker has not read lab's table in a minute: see docker logs ${lab.worker.container}.`,
      );
    }
  }
}

// ----- The code, as the practice ships it -----

// The repository carries roles and bindings, and a deploy that changes who holds what needs the
// permission to say so: Maya, the practice owner, makes the first one. Devi, who may only
// deploy, ships code after it, as long as it leaves access as it is (the README's step 9).
step("Maya deploys the repository to the sandbox and promotes it to Clinics");
const devi = await session("devi.shah@fernhill.example", PASSWORD);
await devi.post("/api-keys", { name: "Devi's laptop" });
const maya = await session("maya.brooks@fernhill.example", PASSWORD);
const mayaKey = await maya.post("/api-keys", { name: "Maya's CLI" });
const cli = (args, token) =>
  execFileSync("node", [CLI, ...args], {
    cwd: HERE,
    env: { ...process.env, VOLVEL_URL: URL_, VOLVEL_TOKEN: token },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const last = (text) => text.trim().split("\n").slice(-3).join("\n");
// The VetBase pipeline (platform/vetbase/) extracts the old records. The sandbox, a dev workspace,
// takes it whether old-records is set up there or not, and the deploy says so when it is not.
// VetSupply's and the lab's pipelines (platform/vetsupply/, platform/lab/) are left out where
// their source could not be set up: Clinics, a production workspace, refuses an extract of a
// source not set up there, and a machine without MySQL, SQL Server or Docker still gets the rest
// of Fernhill. Their sources are declared all the same, and stay "Not set up here".
const leftOut = [!vetsupply && "vetsupply", !lab && "lab"].filter(Boolean);
// The deploy reads every resource file of the repository, but for the folders `volvel.yaml` says
// to ignore: Fernhill has no `volvel.yaml` of its own, so one is written for this deploy alone,
// ignoring those folders, and removed after it.
const config = join(HERE, "volvel.yaml");
const ignoring = leftOut.length > 0 && !existsSync(config);
if (ignoring) {
  writeFileSync(
    config,
    `# Written by setup/setup.mjs for one deploy, and removed after it.\nignore:\n${leftOut
      .map((folder) => `  - platform/${folder}\n`)
      .join("")}`,
  );
  console.log(
    `   Left out of the deploy, since their source is not set up: ${leftOut.map((folder) => `${folder}/`).join(" and ")}.`,
  );
}
let deployed;
try {
  deployed = cli(["deploy", "--tenant", SLUG, "--workspace", "sandbox"], mayaKey.token);
} finally {
  if (ignoring) rmSync(config, { force: true });
}
// The deploy's counts, and what it says is not set up here (its notes, not its models' own).
for (const line of deployed
  .split("\n")
  .filter((one) => one.startsWith("Deployed ") || one.startsWith("  Note:"))) {
  console.log(`   ${line.trim()}`);
}
// Clinics, the production workspace, refuses an extract whose data source is not set up there.
try {
  console.log(last(cli(["promote", "--tenant", SLUG, "--workspace", "sandbox"], mayaKey.token)));
} catch (error) {
  const said = String(error.stderr || error.stdout || error.message);
  if (oldRecords || !said.includes('"old-records"')) throw error;
  console.error(
    `   Clinics refused the promotion: its extract vetbase/visits copies old-records, which is not set up there.\n${said.trim()}\n   Set OLD_RECORDS_ADMIN_URL to a Postgres ${URL_} reaches (and OLD_RECORDS_FOR_INSTANCE to its host:port as the instance sees it), then run the setup again with --reset.`,
  );
  process.exit(1);
}
// Declared now in both, so each is checked as the Data sources screen's Check does. The lab's
// check is asked of the clinic's worker.
for (const [source, set] of [
  ["old-records", oldRecords],
  ["vetsupply", vetsupply],
  ["lab", lab],
]) {
  if (!set) continue;
  for (const [where, ws] of [
    ["Clinics", prod],
    ["sandbox", dev],
  ]) {
    const check = await admin.post(`${T}/workspaces/${ws.id}/data-source-checks/${source}`);
    console.log(
      `   ${source} in ${where}: ${check.ok ? "the check passed" : `the check failed: ${check.problem}`}`,
    );
  }
}

// ----- Data -----

const P = `${T}/workspaces/${prod.id}`;
const D = `${T}/workspaces/${dev.id}`;
async function run(base, script, input = {}, who = admin) {
  const started = await who.post(`${base}/runs`, { script, input });
  for (;;) {
    const found = await who.get(`${base}/runs/${started.id}`);
    if (!["queued", "running"].includes(found.status)) return found;
    await sleep(400);
  }
}
async function flowRun(base, flow, input = {}, who = admin) {
  const started = await who.post(`${base}/flow-runs`, { flow, input });
  const id = started.id ?? started.flowRun?.id;
  for (let i = 0; i < 60; i += 1) {
    const found = await who.get(`${base}/flow-runs/${id}`);
    if (!["queued", "running", "pending"].includes(found.status)) return found;
    await sleep(500);
  }
  return who.get(`${base}/flow-runs/${id}`);
}

step("Seeding six weeks of history in Clinics, and eight weeks of a small group in the sandbox");
const seeded = await run(P, "setup/seed-demo", { clientsPerClinic: 24, pastDays: 42 });
if (seeded.status !== "succeeded")
  throw new Error(`Seeding failed: ${JSON.stringify(seeded.error)}`);
console.log("  ", JSON.stringify(seeded.output.counts));
await run(D, "setup/seed-demo", { clientsPerClinic: 6, pastDays: 56 });

// The lab's results are for Riverside's pets, in both workspaces: the analyser knows a pet by its
// label, as the clinic's system sent it. Made now that the pets are there.
if (lab) {
  step("The lab's results for Riverside's pets, the last two months of them");
  const patients = [];
  for (const base of [P, D]) {
    const riverside = (await admin.get(`${base}/rows/clinics?limit=10`)).items.find(
      (one) => one.code === "riverside",
    );
    let cursor;
    do {
      const found = await admin.get(
        `${base}/rows/pets?filter=${encodeURIComponent(
          JSON.stringify({ column: "clinic", value: riverside.id }),
        )}&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      for (const pet of found.items) patients.push({ label: pet.label, species: pet.species });
      cursor = found.nextCursor ?? undefined;
    } while (cursor);
  }
  const unique = [...new Map(patients.map((one) => [one.label, one])).values()];
  const { wrote, count } = await fillLab(LAB_ADMIN_URL, unique, labDay());
  lab.rows = { result: count };
  console.log(
    `   ${wrote ? "Wrote" : "Already there, left as they were:"} ${count} results for ${unique.length} pets`,
  );
}

// The flow builder's walk subject is the sandbox's inventory/reorder. A sample for its event start
// gives completion values and a test run something to start from on the first look.
step("A sample for the sandbox's reorder flow: Amoxicillin low");
{
  const lines = await admin.get(
    `${D}/rows/inventory?filter=${encodeURIComponent(JSON.stringify({ column: "sku", value: "MED-AMOX" }))}&limit=10`,
  );
  // A stock line points to its clinic's row; the flow's event names the clinic by its code.
  const clinics = (await admin.get(`${D}/rows/clinics?limit=10`)).items;
  const codeOf = (id) => clinics.find((clinic) => clinic.id === id)?.code;
  const line = lines.items.find((row) => codeOf(row.clinic) === "northside") ?? lines.items[0];
  if (line) {
    await admin.post(`${D}/flow-samples`, {
      flow: "inventory/reorder",
      start: "low",
      name: "Amoxicillin low",
      input: {
        line: line.id,
        clinic: codeOf(line.clinic),
        sku: line.sku,
        item: line.item,
        on_hand: 3,
        quantity: line.reorder_qty,
      },
    });
  }
}

step("Giving three clients a portal account");
const rows = async (base, table, filter) =>
  (
    await admin.get(
      `${base}/rows/${table}?filter=${encodeURIComponent(JSON.stringify(filter))}&limit=5`,
    )
  ).items;
const owners = [];
const homeClinics = (await admin.get(`${P}/rows/clinics?limit=10`)).items;
for (const code of ["C-1001", "C-1030", "C-1055"]) {
  const [owner] = await rows(P, "clients", { column: "code", value: code });
  const email = owner.email;
  await endUser(email, owner.name, [], { client_id: code });
  // A client points to their home clinic's row: demo.json names it by its code.
  const clinic = homeClinics.find((one) => one.id === owner.home_clinic)?.code;
  owners.push({ code, name: owner.name, email, clinic });
}

// ----- A morning's activity -----

step("The morning: stock check, reminders, finished visits, payments");
const stock = await run(P, "inventory/check");
console.log(`   stock check: ${stock.output?.low} low lines, each starts a reorder flow`);
// Reminders go out three days ahead here, so even on a Saturday Monday's visits are due now.
await admin.put(`${P}/variable-values/reminders/lead-hours`, { value: "72" });
// TextLine is down when the first hourly run starts: it fails, and the failure is recorded.
await fetch(`${STAND_INS}/control/outage`, { method: "POST", body: JSON.stringify({ on: true }) });
const failedReminders = await run(P, "reminders/send");
console.log(`   reminders during TextLine's outage: ${failedReminders.status}`);
await fetch(`${STAND_INS}/control/outage`, { method: "POST", body: JSON.stringify({ on: false }) });
const reminders = await run(P, "reminders/send");
console.log(`   reminders: ${JSON.stringify(reminders.output ?? reminders.error)}`);

// Today's first visits move through the front desk, whatever the time of day.
const today = new Date().toISOString().slice(0, 10);
const todays = (
  await admin.get(
    `${P}/rows/appointments?filter=${encodeURIComponent(
      JSON.stringify({
        and: [
          { column: "starts_at", op: "gte", value: `${today}T00:00:00Z` },
          { column: "starts_at", op: "lte", value: `${today}T23:59:59Z` },
          { column: "status", value: "booked" },
        ],
      }),
    )}&sort=starts_at&limit=12`,
  )
).items;
const move = (visit, status) =>
  run(P, "appointments/set-status", { appointment: visit.id, status });
for (const visit of todays.slice(0, 9)) await move(visit, "checked_in");
for (const visit of todays.slice(0, 6)) await move(visit, "in_exam");
for (const visit of todays.slice(0, 4)) await move(visit, "done");
if (todays[9]) await move(todays[9], "no_show");
console.log("   today: 9 checked in, 6 seen by a vet, 4 finished and invoiced, 1 no-show");

// PayFern: two good payments, one for the wrong amount, one with a bad signature.
const triggers = await admin.get(`${P}/triggers`);
const payfern = (triggers.items ?? triggers).find?.((one) =>
  (one.path ?? one.label ?? "").includes("payments/payfern"),
);
const hook = payfern?.url ?? payfern?.address;
const unpaid = await rows(P, "invoices", { column: "status", value: "unpaid" });
if (hook && unpaid.length >= 3) {
  const pay = (invoice, amount, bad) =>
    execFileSync(
      "node",
      [
        join(HERE, "stand-ins/payfern.mjs"),
        hook,
        invoice,
        String(amount),
        ...(bad ? ["--bad-signature"] : []),
      ],
      {
        env: { ...process.env, PAYFERN_SIGNING_SECRET: PAYFERN_SECRET },
        encoding: "utf8",
      },
    ).trim();
  console.log(`   PayFern ${unpaid[0].number}: ${pay(unpaid[0].number, unpaid[0].total)}`);
  console.log(`   PayFern ${unpaid[1].number}: ${pay(unpaid[1].number, unpaid[1].total)}`);
  console.log(
    `   PayFern ${unpaid[2].number}, wrong amount: ${pay(unpaid[2].number, unpaid[2].total - 500)}`,
  );
  console.log(`   PayFern, bad signature: ${pay(unpaid[0].number, unpaid[0].total, true)}`);
} else {
  console.log(`   (no PayFern webhook address found in the triggers list; payments skipped)`);
}

const chased = await flowRun(P, "billing/chase-unpaid");
console.log(`   chasing unpaid invoices: ${chased.status}`);

// ----- The revenue pipeline -----

// The repository's models (platform/revenue/) were deployed and promoted with the rest. Their
// schedule runs them on the hour; Maya runs the whole pipeline once now, so the derived tables hold
// the morning's invoices from the start. Both workspaces' runs go side by side.
//
// revenue has a sub-pipeline, revenue/forecast: a folder of models inside the pipeline's folder,
// with its own folder file (folder.yaml). A run of revenue runs it too, and the order comes from
// what each model reads, across parent and child both ways: the parent's daily figures first, then
// the forecast that reads them and the summary beside it, then the parent's outlook, which reads
// the forecast. The run is checked for that order.
step("Maya runs the revenue pipeline, with its forecast sub-pipeline, in Clinics and the sandbox");
async function modelRun(base, model, seconds = 30, ask = { downstream: true }) {
  return (await runToEnd(base, model, seconds, ask)).status;
}
async function runToEnd(base, model, seconds = 30, ask = { downstream: true }) {
  const { pipelineRun } = await maya.post(`${base}/models/run`, {
    ...(model ? { model } : {}),
    ...ask,
  });
  for (let i = 0; i < seconds * 4; i += 1) {
    const found = await maya.get(`${base}/pipeline-runs/${pipelineRun.id}`);
    const status = found.pipelineRun?.status ?? found.status;
    if (!["queued", "running", "waiting"].includes(status)) {
      return { status, modelRuns: found.modelRuns ?? [] };
    }
    await sleep(250);
  }
  return { status: "still running", modelRuns: [] };
}
/** What a run of revenue says of its order: each model after the ones it reads, or what is wrong. */
function revenueOrder(modelRuns) {
  const at = Object.fromEntries(modelRuns.map((one) => [one.path, one]));
  const reads = [
    ["revenue/clinic_summary", "revenue/daily_by_clinic"],
    ["revenue/forecast/next_month", "revenue/daily_by_clinic"],
    ["revenue/outlook", "revenue/forecast/next_month"],
    ["revenue/outlook", "revenue/clinic_summary"],
  ];
  const wrong = [];
  for (const [model, read] of reads) {
    const after = at[model];
    const before = at[read];
    if (after?.status !== "succeeded" || before?.status !== "succeeded") {
      wrong.push(
        `${model} ${after?.status ?? "did not run"}, ${read} ${before?.status ?? "did not run"}`,
      );
    } else if (Date.parse(after.startedAt) < Date.parse(before.finishedAt)) {
      wrong.push(`${model} started before ${read} ended`);
    }
  }
  return wrong.length === 0
    ? `${modelRuns.length} models, each after what it reads, the forecast sub-pipeline's included`
    : `not in order: ${wrong.join("; ")}`;
}
for (const [where, result] of await Promise.all(
  [
    ["Clinics", P],
    ["sandbox", D],
  ].map(async ([where, base]) => {
    const run = await runToEnd(base, undefined, 60, { pipeline: "revenue" });
    return [where, `${run.status}: ${revenueOrder(run.modelRuns)}`];
  }),
)) {
  console.log(`   ${where}: ${result}`);
}

// The supplies pipeline (platform/supplies/): a code model, run on a worker, lands VetSupply's
// orders as its API gives them, one document a row, and a SQL model flattens their lines. It has
// no schedule: Maya runs it now, in both workspaces, so the tables hold the orders from the start.
// With no worker running, the run waits for one and the setup goes on without it.
step("Maya lands VetSupply's orders and flattens them, in Clinics and the sandbox");
for (const [where, status] of await Promise.all(
  [
    ["Clinics", P],
    ["sandbox", D],
  ].map(async ([where, base]) => [where, await modelRun(base, "supplies/vetsupply_orders", 90)]),
)) {
  console.log(`   ${where}: ${status}`);
}

// The sandbox's supplies pipeline is then taken over in the console, as Maya would with Take
// over…: each of its models and its folder file (folder.yaml) is drafted as it was deployed, and the
// drafts are deployed. It is kept in the console from then on, so the Pipelines list says "Console" for
// it and "Repository" for the others. Nothing in it changes, so a later deploy of the repository
// to the sandbox is not refused: it takes the pipeline back.
step("Maya takes the supplies pipeline over in the sandbox");
const takenOver = ["supplies/vetsupply_orders", "supplies/order_lines", "supplies/folder"];
for (const path of takenOver) {
  const { kind, schemaVersion, body } = await maya.get(`${D}/resources/${path}`);
  await maya.put(`${D}/drafts/${path}`, { kind, schemaVersion, body });
}
await maya.post(`${D}/changes/deploy`, {
  paths: takenOver,
  message: "Take the supplies pipeline over in the console",
});
console.log(`   ${takenOver.join(", ")}: kept in the console`);

// The VetBase pipeline (platform/vetbase/): an extract, read on a worker, copies the old records'
// visits, merging on the visit's number and reading only those changed since the last copy; a SQL
// model counts each clinic's visits a day, partitioned by month. Maya runs it once in each
// workspace (the first run of each reads every row), then backfills May 2023: a month of the daily
// counts rebuilt, as one partition. With no worker running, the extract's run waits for one and
// the setup goes on without it. Where old-records is not set up, there is nothing to copy.
step("Maya copies VetBase's visits, counts them by day, and backfills May 2023");
if (!oldRecords) {
  console.log(
    "   Skipped: old-records is not set up, so its extract has nothing to read and the daily counts nothing to count.",
  );
} else {
  for (const [where, result] of await Promise.all(
    [
      ["Clinics", P],
      ["sandbox", D],
    ].map(async ([where, base]) => {
      const copied = await modelRun(base, "vetbase/visits", 120);
      const backfilled =
        copied === "succeeded"
          ? await modelRun(base, "vetbase/daily_visits", 60, {
              range: { from: "2023-05-01", to: "2023-05-31" },
            })
          : "not run";
      return [where, `${copied}; May 2023 backfilled: ${backfilled}`];
    }),
  )) {
    console.log(`   ${where}: ${result}`);
  }
}

// VetSupply's pipeline (platform/vetsupply/): two extracts read VetSupply's MySQL, each only the
// rows changed since the last copy, and a SQL model sets each clinic's stock beside the catalog's
// prices. Maya runs the extracts in each workspace (the first run of each reads every row), the
// prices first, and the catalog with what reads it.
step("Maya copies VetSupply's catalog and prices, and prices each clinic's stock");
if (!vetsupply) {
  console.log("   Skipped: vetsupply is not set up, so its pipeline was left out of the deploy.");
} else {
  for (const [where, result] of await Promise.all(
    [
      ["Clinics", P],
      ["sandbox", D],
    ].map(async ([where, base]) => {
      const prices = await modelRun(base, "vetsupply/prices", 120, {});
      const products = await modelRun(base, "vetsupply/products", 120);
      return [where, `prices ${prices}; catalog and stock prices ${products}`];
    }),
  )) {
    console.log(`   ${where}: ${result}`);
  }
}

// The lab's pipeline (platform/lab/): an extract, read by the clinic's worker, copies the
// analyser's results changed since the last copy; a SQL model sets each beside its pet. Maya runs
// it in each workspace, then backfills last month: the month's results read again, a month at a
// time, and the model that reads them run after.
const DAY_MS = 86_400_000;
const seedDay = labDay();
const lastMonth = {
  from: new Date(Date.UTC(seedDay.getUTCFullYear(), seedDay.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 10),
  to: new Date(Date.UTC(seedDay.getUTCFullYear(), seedDay.getUTCMonth(), 1) - DAY_MS)
    .toISOString()
    .slice(0, 10),
};
step(
  `Maya copies the lab's results through the clinic's worker, sets them beside the pets, and backfills ${lastMonth.from} to ${lastMonth.to}`,
);
if (!lab) {
  console.log("   Skipped: lab is not set up, so its pipeline was left out of the deploy.");
} else {
  for (const [where, result] of await Promise.all(
    [
      ["Clinics", P],
      ["sandbox", D],
    ].map(async ([where, base]) => {
      const copied = await modelRun(base, "lab/results", 120);
      const backfilled =
        copied === "succeeded"
          ? await modelRun(base, "lab/results", 120, {
              downstream: true,
              range: lastMonth,
              slice: "month",
            })
          : "not run";
      return [where, `${copied}; last month backfilled: ${backfilled}`];
    }),
  )) {
    console.log(`   ${where}: ${result}`);
  }
}

// A history model keeps each version of the clinics' hours: its first run opens one for each.
step("Maya keeps the history of the clinics' hours, in Clinics and the sandbox");
for (const [where, status] of await Promise.all(
  [
    ["Clinics", P],
    ["sandbox", D],
  ].map(async ([where, base]) => [where, await modelRun(base, "practice/clinic_hours")]),
)) {
  console.log(`   ${where}: ${status}`);
}

// ----- A long list to choose from, and someone who only writes documentation -----

step(`The sandbox's ${SUPPLIERS} suppliers, and a table that refers to them`);
// More than the picker's first 50 and the grid's first 200, so a reference is found by typing.
// The tables are the console's own (`ui`): a CLI deploy of this repository to the sandbox
// removes them, as it removes anything the repository does not name.
await admin.put(`${D}/resources/suppliers`, {
  kind: "table",
  schemaVersion: 1,
  ownership: "ui",
  body: {
    description: "Who Fernhill buys from.",
    columns: { name: { type: "text", required: true }, city: { type: "text" } },
    display: "name",
  },
});
await admin.put(`${D}/resources/supplier_contacts`, {
  kind: "table",
  schemaVersion: 1,
  ownership: "ui",
  body: {
    description: "A person to call at a supplier.",
    columns: {
      contact: { type: "text", required: true },
      supplier: { type: "reference", references: "suppliers" },
    },
  },
});
const CITIES = ["Portland", "Beaverton", "Salem", "Eugene", "Vancouver", "Bend"];
const SUPPLIER_WORDS = ["Alder", "Birch", "Cedar", "Dunmore", "Elm", "Fir", "Gresham", "Hollis"];
const supplierNames = Array.from(
  { length: SUPPLIERS },
  (_, n) =>
    `${SUPPLIER_WORDS[n % SUPPLIER_WORDS.length]} ${String(n + 1).padStart(3, "0")} Veterinary Supply`,
);
for (let from = 0; from < SUPPLIERS; from += 100) {
  await admin.post(`${D}/rows/suppliers`, {
    rows: supplierNames
      .slice(from, from + 100)
      .map((name, i) => ({ name, city: CITIES[(from + i) % CITIES.length] })),
  });
}
const lastSupplier = (
  await admin.get(
    `${D}/rows/suppliers?filter=${encodeURIComponent(
      JSON.stringify({ column: "name", value: supplierNames[SUPPLIERS - 1] }),
    )}&limit=1`,
  )
).items[0];
await admin.post(`${D}/rows/supplier_contacts`, {
  contact: "Pat Lindqvist",
  supplier: lastSupplier.id,
});

// A doc writer: writes and deploys documentation in the sandbox, and nothing else there.
step("Adding Sam Reyes, who writes documentation in the sandbox");
const sam = await addMember({
  email: "sam.reyes@fernhill.example",
  name: "Sam Reyes",
  password: PASSWORD,
});
if (existing) await givePasswordBack(sam.id);
await admin.post(`${T}/bindings`, {
  principalType: "member",
  principalId: sam.id,
  roleId: builtin.doc_writer,
  workspaceId: dev.id,
});
PEOPLE.push({
  email: "sam.reyes@fernhill.example",
  name: "Sam Reyes",
  role: "doc_writer",
  about: "Writes the clinics' handbook",
});

// A query and a dashboard over it, made in the console as Maya would, and two docs sites, for the
// walk of phase 24: rename the query and see the dashboard drafted; turn feedback on for both
// sites and see them share one table. Nothing here asks for feedback: Sam turns it on in the walk.
// Like the suppliers, they are the console's own, and a CLI deploy of this repository to the
// sandbox removes them.
step("The sandbox's visits query, a dashboard over it, and two docs sites");
const shipSandbox = (paths, message) => maya.post(`${D}/changes/deploy`, { paths, message });
// An interface is at schema version 2 and a dashboard at 3, since pages are made of widgets.
const SCHEMA_VERSION = { interface: 2, dashboard: 3 };
const draftInSandbox = (path, kind, body) =>
  maya.put(`${D}/drafts/${path}`, {
    kind,
    schemaVersion: SCHEMA_VERSION[kind] ?? 1,
    body,
    create: true,
  });
await draftInSandbox("reports/visits-by-clinic", "query", {
  // A visit points to its clinic's row: the query joins clinics to name it.
  sql: "select c.name as clinic, count(*) as visits from appointments a join clinics c on c.id = a.clinic group by c.name order by visits desc",
});
await draftInSandbox("boards/clinic-visits", "dashboard", {
  title: "Visits by clinic",
  widgets: [
    // The bar whoever reads it sets. The saved query below has no parameters, so it is all time;
    // the visits and the chart follow the bar.
    {
      id: "filters",
      type: "core/filter",
      at: { x: 0, y: 0, w: 12, h: 2 },
      config: {
        filters: [
          { name: "q", label: "Search visits", type: "search" },
          {
            name: "clinic",
            label: "Clinic",
            type: "choice",
            from: { table: "appointments", column: "clinic" },
          },
          { name: "when", label: "When", type: "date_range", default: "last_30_days" },
        ],
        reset: true,
      },
    },
    // The repository's own widget (src/widgets/clinic-load), deployed to the sandbox above: one
    // clinic's visits today against what it can take. Pressing it narrows the bar to the clinic.
    {
      id: "load",
      type: "x/clinic-load",
      version: CLINIC_LOAD_VERSION,
      title: "Northside today",
      at: { x: 0, y: 2, w: 4, h: 4 },
      data: {
        visits: {
          source: {
            visual: {
              table: "appointments",
              filters: [
                { column: "starts_at", op: "last", value: { count: 1, unit: "day" } },
                { column: "status", op: "in", value: ["booked", "checked_in", "in_exam", "done"] },
              ],
              groupBy: [{ column: "clinic" }],
              measures: [{ fn: "count", as: "visits" }],
            },
          },
        },
        clinics: { source: { visual: { table: "clinics" } } },
      },
      config: { clinic: "northside" },
      on: { clinicChosen: { steps: [{ do: "narrow", filter: "clinic", from: "clinic" }] } },
    },
    {
      id: "views",
      type: "core/tabs",
      title: "Visits",
      at: { x: 0, y: 6, w: 12, h: 13 },
      config: {
        tabs: [
          { id: "visits", title: "Visits" },
          { id: "clinics", title: "By clinic" },
        ],
        look: "pills",
      },
    },
    {
      id: "count",
      type: "core/stat",
      title: "Visits",
      in: { widget: "views", tab: "visits" },
      at: { x: 0, y: 0, w: 4, h: 3 },
      data: {
        value: {
          source: {
            visual: { table: "appointments", measures: [{ fn: "count", as: "visits" }] },
          },
          filters: [
            { filter: "q", columns: ["number", "pet", "client", "reason"] },
            { filter: "clinic", column: "clinic" },
            { filter: "when", column: "starts_at" },
          ],
        },
      },
      config: { caption: "In the range chosen", compare: true, compareTo: "when", goodWhen: "up" },
    },
    {
      id: "recent",
      type: "core/table",
      title: "Latest visits",
      in: { widget: "views", tab: "visits" },
      at: { x: 0, y: 3, w: 12, h: 8 },
      data: {
        rows: {
          source: {
            visual: {
              table: "appointments",
              sort: [{ by: "starts_at", descending: true }],
              limit: 50,
            },
          },
          filters: [
            { filter: "q", columns: ["number", "pet", "client", "reason"] },
            { filter: "clinic", column: "clinic" },
            { filter: "when", column: "starts_at" },
          ],
        },
      },
      config: {
        columns: [
          { column: "starts_at", label: "When" },
          { column: "pet", label: "Pet" },
          { column: "clinic" },
          { column: "reason" },
          {
            column: "status",
            as: "badge",
            badges: {
              done: "success",
              booked: "neutral",
              checked_in: "attention",
              cancelled: "neutral",
            },
          },
        ],
      },
    },
    {
      id: "by-clinic",
      type: "core/table",
      title: "Visits by clinic",
      in: { widget: "views", tab: "clinics" },
      at: { x: 0, y: 0, w: 6, h: 8 },
      data: { rows: { source: { query: "reports/visits-by-clinic" } } },
    },
    {
      id: "clinic-chart",
      type: "core/chart",
      title: "In the range chosen",
      in: { widget: "views", tab: "clinics" },
      at: { x: 6, y: 0, w: 6, h: 8 },
      data: {
        rows: {
          source: {
            visual: {
              table: "appointments",
              groupBy: [{ column: "clinic" }],
              measures: [{ fn: "count", as: "visits" }],
            },
          },
          filters: [
            { filter: "q", columns: ["number", "pet", "client", "reason"] },
            { filter: "when", column: "starts_at" },
          ],
        },
      },
      config: { mark: "bar", values: true, order: "biggest" },
    },
  ],
});
await shipSandbox(
  ["reports/visits-by-clinic", "boards/clinic-visits"],
  "A visits query and the dashboard over it",
);
// An app made in the console as Maya would, left as a draft so the builder has something to open
// (phase 25): a page with a stat and a table over the sandbox's visits. It is not deployed.
await draftInSandbox("screens/front-desk-board", "interface", {
  title: "Front desk board",
  description: "Today's visits at a glance, made in the console.",
  pages: [
    {
      id: "today",
      title: "Today",
      icon: "calendar-check",
      widgets: [
        {
          id: "filters",
          type: "core/filter",
          at: { x: 0, y: 0, w: 12, h: 2 },
          config: {
            filters: [
              { name: "q", label: "Search visits", type: "search" },
              {
                name: "clinic",
                label: "Clinic",
                type: "choice",
                from: { table: "appointments", column: "clinic" },
              },
              { name: "when", label: "When", type: "date_range", default: "today" },
            ],
            reset: true,
          },
        },
        {
          id: "visits",
          type: "core/stat",
          title: "Visits",
          at: { x: 0, y: 2, w: 3, h: 3 },
          data: {
            value: {
              source: {
                visual: { table: "appointments", measures: [{ fn: "count", as: "visits" }] },
              },
              filters: [
                { filter: "q", columns: ["number", "pet", "client", "reason"] },
                { filter: "clinic", column: "clinic" },
                { filter: "when", column: "starts_at" },
              ],
            },
          },
          config: { caption: "Today, at the clinic chosen" },
        },
        {
          id: "list",
          type: "core/table",
          title: "Visits",
          at: { x: 0, y: 5, w: 8, h: 9 },
          data: {
            rows: {
              source: { visual: { table: "appointments", sort: [{ by: "starts_at" }] } },
              filters: [
                { filter: "q", columns: ["number", "pet", "client", "reason"] },
                { filter: "clinic", column: "clinic" },
                { filter: "when", column: "starts_at" },
              ],
            },
          },
          config: {
            columns: [
              { column: "starts_at", label: "When" },
              { column: "pet", label: "Pet" },
              { column: "clinic" },
              { column: "reason" },
              {
                column: "status",
                as: "badge",
                badges: {
                  booked: "neutral",
                  checked_in: "attention",
                  in_exam: "action",
                  done: "success",
                  no_show: "danger",
                  cancelled: "neutral",
                },
              },
            ],
          },
        },
        {
          // Follows the row selected in the table beside it ({ selected }): a row click picks it.
          id: "visit",
          type: "core/detail",
          title: "The visit chosen",
          at: { x: 8, y: 5, w: 4, h: 9 },
          data: { record: { source: { selected: "list" } } },
          config: {
            heading: "pet",
            status: "status",
            across: 1,
            fields: [
              { column: "number", label: "Visit" },
              { column: "starts_at", label: "When" },
              { column: "vet" },
              { column: "reason" },
              { column: "notes", section: "Notes" },
            ],
          },
        },
      ],
    },
  ],
});
await draftInSandbox("front-desk-board", "app", {
  title: "Front desk board",
  description: "Today's visits at a glance.",
  interface: "screens/front-desk-board",
});
// Two top-level folders, each published as a site, so that two sites can share one feedback table.
for (const [folder, title, text] of [
  ["rota", "Fernhill rota guide", "How the rota is made, and who to ask for a swap."],
  ["supplies", "Fernhill supplies guide", "How stock is ordered, and what a manager approves."],
]) {
  await draftInSandbox(`${folder}/index`, "doc", {
    source: `---\ntitle: ${title}\ndescription: ${text}\n---\n\n${text}\n`,
  });
  await draftInSandbox(`${folder}-site`, "app", { title, docs: folder });
}
await shipSandbox(
  ["rota/index", "rota-site", "supplies/index", "supplies-site"],
  "Two docs sites, with feedback off",
);

step("A portal hostname for everything, and the tenant's portal settings");
const domain = await admin.post(`${T}/domains`, {
  workspaceId: prod.id,
  app: "",
  hostname: IS_COPY ? `${SLUG}.localhost` : "fernhill.localhost",
});
await admin.patch(`${T}/domains/${domain.id}`, { enabled: true });
await admin.put(`${T}/portal`, { signUp: false });
await admin.upload(`${T}/portal/logo`, readFileSync(join(HERE, "setup/logo.png")), "image/png");

// The assistant (0.9), for walks and the browser suite: on with the scripted provider, which
// plays examples/fernhill/setup/assistant-scripts/ in place of a real one, so nobody needs a
// provider's key. An instance offers that provider only when ASSISTANT_SCRIPTS_DIR names the
// folder (test and walk instances do); elsewhere the assistant is left for a tenant admin to set
// up with a real key. Maya, Rowan and Devi are given it either way; Amara is not, so a walk has
// someone who sees none of it.
const ASSISTANT_HOLDERS = [
  "maya.brooks@fernhill.example",
  "rowan.ellis@fernhill.example",
  "devi.shah@fernhill.example",
];
step("Giving Maya, Rowan and Devi the assistant");
for (const email of ASSISTANT_HOLDERS) {
  await admin.post(`${T}/bindings`, {
    principalType: "member",
    principalId: members[email],
    roleId: builtin.assistant_user,
  });
}
const offered = (await admin.get(`${T}/assistant/settings`)).providers ?? [];
let assistantOn = false;
if (offered.includes("scripted")) {
  step("Turning the assistant on, with the scripted provider");
  await admin.put(`${T}/assistant/settings`, {
    provider: "scripted",
    key: "scripted-ok",
    model: "scripted-quick",
    enabled: true,
  });
  assistantOn = true;
} else {
  console.log(
    "  This instance offers no scripted provider (ASSISTANT_SCRIPTS_DIR is not set), so the assistant is left unset. A tenant admin sets it up with a provider's key on AI assistant, under Governance.",
  );
}

step("Ending operator access");
await admin.delete(`${T}/access-grants/${grant.id}`);

const demo = {
  url: URL_,
  tenant: { id: tenant.id, slug: SLUG },
  workspaces: { clinics: prod.id, sandbox: dev.id },
  password: PASSWORD,
  members: PEOPLE.map(({ email, name, about, role }) => ({ email, name, about, role })),
  groups: {
    "Practice managers": ["maya.brooks@fernhill.example", "rowan.ellis@fernhill.example"],
    Billing: BILLING_MEMBERS,
  },
  locums: {
    count: LOCUMS,
    first: "locum.01@fernhill.example",
    last: `locum.${LOCUMS}@fernhill.example`,
  },
  frontDesk: desk.map(([email, name, clinic]) => ({ email, name, clinic })),
  owners,
  apps: {
    frontDesk: `${URL_}/apps/${SLUG}/clinics/front-desk/`,
    petPortal: `${URL_}/apps/${SLUG}/clinics/pet-portal/`,
    performance: `${URL_}/apps/${SLUG}/clinics/performance/`,
    operations: `${URL_}/apps/${SLUG}/clinics/operations/`,
    portal: `${URL_}/portal/${SLUG}/`,
    oneHostname: `${URL_.replace("localhost", `${SLUG}.localhost`)}/`,
  },
  agent: {
    mcp: `${URL_}/api/v1${P}/mcp`,
    serviceAccount: "phone-assistant",
    key: assistantKey.token,
  },
  standIns: `${STAND_INS}/`,
  // The data source old-records, bound in both workspaces; null when the seed skipped it.
  oldRecords,
  // The data source vetsupply, bound in both workspaces; null when the seed skipped it.
  vetsupply,
  // The data source lab, reached by the clinic's worker only, and that worker's container; null
  // when the seed skipped it.
  lab,
  assistant: {
    on: assistantOn,
    provider: assistantOn ? "scripted" : null,
    holders: ASSISTANT_HOLDERS,
  },
};
if (IS_COPY) {
  console.log(`\nDone. The copy "${SLUG}" is made; demo.json is the first Fernhill's, unchanged.`);
} else {
  mkdirSync(join(HERE, ".platform"), { recursive: true });
  writeFileSync(join(HERE, ".platform/demo.json"), `${JSON.stringify(demo, null, 2)}\n`);
  console.log(`\nDone. Sign-ins and addresses are in ${join(HERE, ".platform/demo.json")}`);
}
console.log(
  `Who may mark an invoice paid: Practice managers (Maya Brooks, Rowan Ellis) and Billing (Rowan Ellis, Devi Shah). Everyone else sees "Mark paid" grayed.`,
);
