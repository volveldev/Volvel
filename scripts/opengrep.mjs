#!/usr/bin/env node
/**
 * Volvel's own rules, checked by Opengrep (#441). Each rule in `scripts/opengrep/rules/` holds one
 * convention of SECURITY.md, CONTRIBUTING.md or a decision in docs/adr/, and its message says what
 * to use instead. Each has a file of the shapes it must and must not match in
 * `scripts/opengrep/tests/`, with `// ruleid:` and `// ok:` before each line.
 *
 * The places a rule matches today, each with why it may, are `ALLOWED` below: path, rule and
 * count, as `apps/control-plane/src/path-lookups.test.ts` keeps its list. More hits than allowed
 * fails, with the rule's message. Fewer also fails, so the list only shrinks: bring the number
 * down with the code. There are no inline `nosemgrep` comments; this list is the one place to look.
 * A rule of severity WARNING is reported and never fails.
 *
 *   node scripts/opengrep.mjs install
 *     Downloads the pinned Opengrep release into node_modules/.cache/opengrep and checks it
 *     against its SHA-256. `check` and `test` do this themselves when it is not there.
 *
 *   node scripts/opengrep.mjs check [--sarif <file>]
 *     Runs the rules over apps/ and packages/ and compares the hits with ALLOWED.
 *
 *   node scripts/opengrep.mjs test
 *     Runs `opengrep test` on the rules and their test files.
 *
 * `OPENGREP=<path>` uses an Opengrep already installed instead.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RULES = join(ROOT, "scripts/opengrep/rules");
const TESTS = join(ROOT, "scripts/opengrep/tests");

/** The release, and the SHA-256 of each binary GitHub lists for it. */
export const VERSION = "2.1.0";
const BINARIES = {
  "linux x64": {
    name: "opengrep_linux_x86",
    sha256: "d6a68a84c01a3d8ee933f60847decf1b4d0fd7791a26833b32b95922baf28974",
  },
  "linux arm64": {
    name: "opengrep_linux_aarch64",
    sha256: "3abfc87d66f208efd143a1b408d489af934cea7d9968ab1f37dca001f9886092",
  },
  "darwin arm64": {
    name: "opengrep_osx_arm64",
    sha256: "0beb60121c3f1702c0aee34c0a7ca02599902f16676f54e4a95f317838f19bdd",
  },
  "darwin x64": {
    name: "opengrep_osx_x86",
    sha256: "4009b6fa5c45e027835b54837eedf7aa5ea7d778c77a9f98f27cfbc463b2a0da",
  },
};

/**
 * Where each rule may match today: rule, then path, then how many, each with why. A new hit is
 * fixed, not added, unless it is the sanctioned place itself or as plainly safe as these.
 */
export const ALLOWED = {
  "egress-through-guard": {
    // The guard itself: guardedFetch makes its calls with undici, through its own checked agent.
    "apps/control-plane/src/kernel/egress.ts": 1,
    // The operator's own OTLP endpoint, from the instance's configuration, never a tenant's.
    "apps/control-plane/src/kernel/telemetry.ts": 1,
  },
  "no-child-process": {
    // Starts the managed workers the operator turned on (MANAGED_WORKERS=process).
    "apps/control-plane/src/kernel/execution/supervisor.ts": 1,
    // The CLI runs the tenant repository's own tools on the developer's machine.
    "packages/cli/src/cli.ts": 1,
    "packages/cli/src/convert.ts": 1,
    // The worker host starts workers, each as a user of its own, and ends what they leave.
    "packages/worker/src/host.ts": 1,
    // And runs volvel-confine --check at start, so that no worker starts without its limits.
    "packages/worker/src/host-bin.ts": 1,
    "packages/worker/src/sweep.ts": 1,
    // And loads the per-user nftables sets that open a tenant's data sources to its worker (decision 0018).
    "packages/worker/src/reach.ts": 1,
    // The worker runs each attempt of a script in a process of its own.
    "packages/worker/src/worker.ts": 1,
  },
  "no-code-evaluation": {
    // The CEL sandbox: a thread with memory, time and stack limits (decision 0001, rule 1).
    "apps/control-plane/src/kernel/flows/expressions.ts": 1,
  },
  "no-raw-html": {
    // A diagram's SVG as Mermaid draws it, under its `securityLevel: "strict"`, which sanitizes it.
    "apps/console/src/diagrams/draw.ts": 1,
  },
  "host-through-place": {
    // The log line of a request says which address it came to.
    "apps/control-plane/src/app.ts": 1,
    // A turned-off registered name serves nothing; asked only once place() said "main".
    "apps/control-plane/src/kernel/apps/front.ts": 2,
    // place() itself, and the origin a browser names for the same-origin check.
    "apps/control-plane/src/kernel/apps/hosts.ts": 2,
    // An app sign-in is bound to the address it was made at, and refused at any other.
    "apps/control-plane/src/kernel/apps/sessions.ts": 2,
    // An app token is bound to the address it was made for, and refused at any other.
    "apps/control-plane/src/kernel/apps/tokens.ts": 2,
    // A sign-in handed to an app's own address is taken only at the address it was handed to.
    "apps/control-plane/src/routes/apps.ts": 2,
    // The documentation's feed names its links at the address it was read at, when no DOCS_URL is set.
    "apps/control-plane/src/routes/product-docs.ts": 1,
  },
  "sql-raw-literal": {
    // Values written into DDL, which takes no bound parameter: Kysely's sql.lit quotes them
    // (column defaults, an enum's values, a rule's attribute name); and the dollar-quoted body
    // of a row rule's function, from physical names and an attribute name the schema checks; and
    // a derived table's catalog ID (a UUID the platform made) in its write policy; and the
    // table's workspace and tenant IDs, checked to be UUIDs first, in every policy (#899, two).
    "apps/control-plane/src/kernel/data/apply.ts": 8,
    // A schema's comment and a view's, which take no bound parameter: a sha256 hex the code
    // makes, quoted (two).
    "apps/control-plane/src/kernel/data/query/views.ts": 2,
    // A landing session's staging table (#515), whose DDL takes no bound parameter: each
    // column's type as Postgres's catalog names the derived table's own, and the table's
    // catalog ID (a UUID the platform made, checked first) in its read policy.
    "apps/control-plane/src/kernel/data/landing.ts": 2,
    // A finding's stand-in tables (#597), whose DDL takes no bound parameter: each column's type
    // as the platform's type map gives it or as Postgres's catalog names a model's own.
    "apps/control-plane/src/kernel/data/source-versions.ts": 1,
    // A bucket from the fixed BUCKETS list, checked by rows.ts before (two); a group's position,
    // a number.
    "apps/control-plane/src/kernel/data/dialects/postgres.ts": 3,
    // A group's position, a number (#590).
    "apps/control-plane/src/kernel/data/dialects/mysql.ts": 1,
    // A SQL Server column read as text (#591): the expression is chosen by its type from the fixed
    // table in @volvel/manifest's sqlserverTextSql, around the column's name from the source's
    // catalog, bracketed with its `]` doubled by sqlserverName.
    "apps/control-plane/src/kernel/data/dialects/sqlserver.ts": 1,
    // An operator from the fixed COMPARE table, checked before.
    "apps/control-plane/src/kernel/data/rows.ts": 1,
    // A column name the code passes, one of two fixed names.
    "apps/control-plane/src/kernel/health.ts": 1,
    // A constraint's table as Postgres names it (regclass::text, quoted by Postgres).
    "apps/control-plane/src/kernel/tenancy/clone.ts": 1,
    // A cursor's name: a fixed word and a counter.
    "apps/control-plane/src/kernel/tenancy/export.ts": 1,
    // Role set-up, which takes no bound parameter: hex the instance derives, and a role name
    // made from the database's name. And a change trigger's argument (#423), which takes no
    // bound parameter either: a table's catalog ID, checked to be a UUID first.
    "packages/db/src/datastore.ts": 3,
  },
};

/** Which binary of the release this machine runs. */
function binary() {
  const found = BINARIES[`${platform()} ${arch()}`];
  if (!found) {
    throw new Error(
      `No Opengrep ${VERSION} binary is listed for ${platform()} ${arch()}: install it and set OPENGREP.`,
    );
  }
  return found;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * What an address answers with. GitHub's downloads fail now and then for a moment: an answer of
 * 5xx, 408 or 429, or a broken connection, is asked again, with a longer pause each time.
 */
export async function download(url, { tries = 5, pauseMs = 5000 } = {}) {
  for (let one = 1; ; one += 1) {
    let problem;
    try {
      const response = await fetch(url);
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      problem = new Error(`${url} answered ${response.status}`);
      if (response.status < 500 && ![408, 429].includes(response.status)) one = tries;
    } catch (error) {
      problem = new Error(`${url} could not be read`, { cause: error });
    }
    if (one >= tries) throw problem;
    console.error(`${problem.message}: try ${one} of ${tries}, asked again`);
    await sleep(one * pauseMs);
  }
}

/** The path of the pinned Opengrep, downloaded and checked first when it is not there. */
export async function install() {
  if (process.env.OPENGREP) return process.env.OPENGREP;
  const { name, sha256: expected } = binary();
  const dir = join(ROOT, "node_modules/.cache/opengrep", VERSION);
  const path = join(dir, name);
  if (existsSync(path) && sha256(readFileSync(path)) === expected) return path;
  const url = `https://github.com/opengrep/opengrep/releases/download/v${VERSION}/${name}`;
  const bytes = await download(url);
  const actual = sha256(bytes);
  if (actual !== expected) {
    throw new Error(`${url} has SHA-256 ${actual}, where ${expected} is pinned: not installed.`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  chmodSync(`${path}.part`, 0o755);
  renameSync(`${path}.part`, path);
  return path;
}

/**
 * What is wrong with the hits, against what is allowed. `hits` is a list of
 * `{ rule, path, severity, message }`. Returns the problems and the warnings, as sentences.
 */
export function compare(hits, allowed = ALLOWED) {
  const found = {};
  const messages = {};
  const warnings = [];
  for (const hit of hits) {
    if (hit.severity === "WARNING") {
      warnings.push(`${hit.path}:${hit.line}: ${hit.rule}`);
      continue;
    }
    found[hit.rule] ??= {};
    found[hit.rule][hit.path] = (found[hit.rule][hit.path] ?? 0) + 1;
    messages[hit.rule] = hit.message;
  }
  const problems = [];
  for (const [rule, paths] of Object.entries(found)) {
    for (const [path, count] of Object.entries(paths)) {
      const may = allowed[rule]?.[path] ?? 0;
      if (count > may) {
        const lines = hits
          .filter((hit) => hit.rule === rule && hit.path === path)
          .map((hit) => hit.line)
          .join(", ");
        problems.push(
          `${path} (lines ${lines}): ${count} of ${rule}, where ${may} ${may === 1 ? "is" : "are"} allowed. ${messages[rule]}`,
        );
      }
    }
  }
  for (const [rule, paths] of Object.entries(allowed)) {
    for (const [path, count] of Object.entries(paths)) {
      const now = found[rule]?.[path] ?? 0;
      if (now < count) {
        problems.push(
          `${path}: ${now} of ${rule}, where ALLOWED in scripts/opengrep.mjs still says ${count}. Bring it down to what is there.`,
        );
      }
    }
  }
  return { problems, warnings };
}

function run(opengrep, args) {
  return spawnSync(opengrep, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

async function check(sarif) {
  const opengrep = await install();
  const args = ["scan", "--config", RULES, "--json", "--quiet", "--disable-version-check"];
  if (sarif) args.push(`--sarif-output=${sarif}`);
  const result = run(opengrep, [...args, "apps", "packages"]);
  if (result.error) throw result.error;
  let output;
  try {
    output = JSON.parse(result.stdout);
  } catch {
    process.stderr.write(result.stderr);
    throw new Error(`opengrep exited ${result.status} without a report`);
  }
  // A file a rule could not read is a place the rule did not look.
  const errors = (output.errors ?? []).map((error) =>
    `${error.path ?? ""} ${error.type ?? ""}: ${error.message ?? ""}`.trim(),
  );
  const hits = output.results.map((result) => ({
    rule: result.check_id.split(".").at(-1),
    path: result.path,
    line: result.start.line,
    severity: result.extra.severity,
    message: result.extra.message,
  }));
  const { problems, warnings } = compare(hits);
  if (sarif) keepFailing(sarif, hits);
  if (warnings.length > 0) {
    console.log(`Warnings, which do not fail (${warnings.length}):`);
    for (const warning of warnings) console.log(`  ${warning}`);
  }
  for (const error of errors) console.error(`Opengrep could not check: ${error}`);
  for (const problem of problems) console.error(`\n${problem}`);
  if (problems.length > 0 || errors.length > 0) process.exit(1);
  console.log(`Opengrep ${VERSION}: ${hits.length - warnings.length} hits, each allowed.`);
}

/**
 * The places a rule matches more often than ALLOWED says, as `rule path`. Only these go to code
 * scanning: an allowed hit has its reason here, and a warning is reported in the log.
 */
export function failing(hits, allowed = ALLOWED) {
  const counts = new Map();
  for (const hit of hits) {
    if (hit.severity === "WARNING") continue;
    const key = `${hit.rule} ${hit.path}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set(
    [...counts]
      .filter(([key, count]) => {
        const [rule, path] = key.split(" ");
        return count > (allowed[rule]?.[path] ?? 0);
      })
      .map(([key]) => key),
  );
}

/** Rewrites the SARIF file to hold only the results of places that fail. */
function keepFailing(file, hits) {
  const over = failing(hits);
  const report = JSON.parse(readFileSync(file, "utf8"));
  for (const run of report.runs ?? []) {
    run.results = (run.results ?? []).filter((result) => {
      const rule = String(result.ruleId ?? "")
        .split(".")
        .at(-1);
      const path = result.locations?.[0]?.physicalLocation?.artifactLocation?.uri;
      return over.has(`${rule} ${path}`);
    });
  }
  writeFileSync(file, JSON.stringify(report));
}

async function test() {
  const opengrep = await install();
  const result = spawnSync(opengrep, ["test", "--config", RULES, TESTS], {
    cwd: ROOT,
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, ...rest] = process.argv.slice(2);
  const sarif = rest[0] === "--sarif" ? rest[1] : undefined;
  if (command === "install") console.log(await install());
  else if (command === "check") await check(sarif);
  else if (command === "test") await test();
  else {
    console.error("Usage: node scripts/opengrep.mjs install | check [--sarif <file>] | test");
    process.exit(2);
  }
}
