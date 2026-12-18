#!/usr/bin/env node
// Mutation testing of the modules that decide who may do what, keep tenants apart, seal secrets
// and guard the network (issue #446, CONTRIBUTING.md "Mutation testing").
//
// Stryker changes each module's code in small ways (a `===` to `!==`, a condition to `true`, a
// line removed) and runs the module's tests against each change, a "mutant". A mutant no test
// fails on "survives": the tests would let that mistake through. The score is the share of
// mutants the tests caught, and it may not fall below the module's `floor`.
//
//   pnpm mutation                      every module, incrementally
//   pnpm mutation --module crypto      one module (or several, comma separated)
//   pnpm mutation --changed origin/main  the modules whose files or tests changed since then
//   pnpm mutation --force              every mutant again, not only the changed ones
//   node scripts/mutation.mjs list     the modules, as JSON
//   node scripts/mutation.mjs plan [--changed <base>]  the names of the modules to run, as JSON
//   node scripts/mutation.mjs below <folder>  the modules below their floor, from score files
//
// Each module's report is reports/mutation/<module>/index.html and mutation.json (ignored by
// git). The incremental file of each, reports/mutation/incremental/<module>.json, lets the next
// run test again only the mutants whose code or tests changed. CI keeps none: it says which
// mutants survived, and a pull request from a fork can read the Actions cache. The scores alone
// are in reports/mutation/scores/<module>.json.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const REPORTS = join(ROOT, "reports", "mutation");

const CP = "apps/control-plane/src";

/**
 * The modules. `mutate` names whole files, a file and the top-level functions in it that make
 * the decision (a file of a thousand lines is mostly not), or a file but the functions in it
 * that make none (`except`). `tests` are the files that
 * test it. `floor` is the lowest score the module may have: it starts at the first full run's
 * score, rounded down, rises when tests are added, and is lowered only with the owner's say.
 * @type {{ name: string, what: string, mutate: (string | { file: string, functions?: string[], except?: string[] })[], tests: string[], floor: number }[]}
 */
export const MODULES = [
  {
    name: "crypto",
    what: "The vault: sealing, keys, passphrases",
    mutate: [`${CP}/kernel/crypto.ts`],
    tests: [`${CP}/kernel/crypto.test.ts`, `${CP}/rekey.test.ts`],
    floor: 99,
  },
  {
    name: "tenant-keys",
    what: "Each tenant's data key",
    mutate: [`${CP}/kernel/tenant-keys.ts`],
    tests: [`${CP}/rekey.test.ts`, `${CP}/seal-rename.test.ts`],
    floor: 100,
  },
  {
    name: "addresses",
    what: "Which network addresses may be reached",
    mutate: ["packages/manifest/src/addresses.ts"],
    // They import the rules as built: vitest.mutation.config.ts points them at the source.
    tests: [
      "packages/manifest/src/addresses.test.ts",
      `${CP}/kernel/egress.test.ts`,
      `${CP}/kernel/egress-fetch.test.ts`,
      `${CP}/kernel/egress-sources.test.ts`,
    ],
    floor: 79,
  },
  {
    name: "egress",
    what: "The egress guard of the control plane",
    mutate: [`${CP}/kernel/egress.ts`],
    tests: [
      `${CP}/kernel/egress.test.ts`,
      `${CP}/kernel/egress-fetch.test.ts`,
      `${CP}/kernel/egress-redirect.test.ts`,
      `${CP}/kernel/egress-sources.test.ts`,
    ],
    floor: 89,
  },
  {
    name: "approval-links",
    what: "Approval links: who may use one, and until when",
    mutate: [`${CP}/kernel/flows/approval-links.ts`],
    tests: [`${CP}/approval-links.test.ts`, `${CP}/page-approvals.test.ts`],
    floor: 78,
  },
  {
    name: "access-lock",
    what: "Which access checks are held again under a lock (decision 0011)",
    mutate: [`${CP}/kernel/access-lock.ts`],
    tests: [`${CP}/kernel/access-lock.test.ts`, `${CP}/held-again.test.ts`],
    floor: 97,
  },
  {
    name: "authorize",
    what: "Permissions, standing in a tenant, outside callers",
    mutate: [`${CP}/kernel/authorize.ts`],
    tests: [
      `${CP}/authorize-many.test.ts`,
      `${CP}/access-guards.test.ts`,
      `${CP}/access-lane2.test.ts`,
      `${CP}/access-t3.test.ts`,
      `${CP}/access-releases.test.ts`,
      `${CP}/release-access.test.ts`,
      `${CP}/resource-grants.test.ts`,
      `${CP}/grant-limits.test.ts`,
      `${CP}/kernel.test.ts`,
      // Whether the maker of a link may still do what it does.
      `${CP}/end-user-links.test.ts`,
      `${CP}/member-reset.test.ts`,
      // What an account of the instance may never do there, whatever its role says.
      `${CP}/instance-accounts.test.ts`,
    ],
    floor: 86,
  },
  {
    name: "data-gate",
    what: "The gate that holds a tenant's data requests",
    mutate: [`${CP}/kernel/data/gate.ts`],
    tests: [`${CP}/kernel/data/gate.test.ts`],
    floor: 88,
  },
  {
    name: "rows",
    what: "Whose rows a data request reads and writes",
    mutate: [
      { file: `${CP}/kernel/data/rows.ts`, functions: ["scopeFor", "signedClaim", "withData"] },
    ],
    tests: [
      `${CP}/data.test.ts`,
      `${CP}/data-access.test.ts`,
      `${CP}/data-tab.test.ts`,
      `${CP}/workspace-rows.test.ts`,
      // End users' groups and attributes, and acting as someone else.
      `${CP}/reference-groups.test.ts`,
      `${CP}/models-check-as.test.ts`,
      // The claim a request is signed with, and an end user's scope.
      `${CP}/kernel/data/rows.test.ts`,
    ],
    floor: 85,
  },
  {
    name: "row-rules",
    what: "Row rules, written as database policies",
    mutate: [
      {
        file: `${CP}/kernel/data/apply.ts`,
        functions: [
          "inWorkspace",
          "attributeName",
          "storedRuleProblem",
          "functionBody",
          "throughReference",
          "rulePathProblems",
          "checkRulePaths",
          "policyClauses",
          "derivedReadClause",
          "setPolicy",
        ],
      },
    ],
    tests: [
      `${CP}/kernel/data/apply.test.ts`,
      `${CP}/data.test.ts`,
      `${CP}/data-access.test.ts`,
      `${CP}/workspace-rows.test.ts`,
      `${CP}/row-rules-reference.test.ts`,
      `${CP}/derived-tables.test.ts`,
    ],
    floor: 85,
  },
  {
    name: "datastore",
    what: "The database's own sign-in and rules for row requests",
    mutate: ["packages/db/src/datastore.ts"],
    tests: ["packages/db/src/datastore.test.ts"],
    floor: 58,
  },
  {
    name: "sql-checker",
    what: "Which SQL a query may hold",
    mutate: [
      // The names a query gives its output columns decide nothing about what it may read.
      { file: "packages/sql/src/parse.ts", except: ["outputColumns", "figureName"] },
      "packages/sql/src/allowed.ts",
    ],
    tests: [
      "packages/sql/src/parse.test.ts",
      "packages/sql/src/parse-decisions.test.ts",
      "packages/sql/src/allowed.test.ts",
      "packages/sql/src/extract.test.ts",
      "packages/sql/src/written.test.ts",
      "packages/sql/src/written-keyword.test.ts",
    ],
    floor: 82,
  },
  {
    name: "tenancy-tables",
    what: "What a tenant owns, and what an export carries",
    mutate: [`${CP}/kernel/tenancy/tables.ts`],
    tests: [`${CP}/portability.test.ts`, `${CP}/export-not-carried.test.ts`],
    floor: 73,
  },
  {
    name: "import-checks",
    what: "What an import file is checked for before anything is written",
    mutate: [
      {
        file: `${CP}/kernel/tenancy/import.ts`,
        functions: ["readMembers", "check", "checkLayout", "authenticate", "validBundle"],
      },
    ],
    tests: [
      `${CP}/kernel/tenancy/import-limits.test.ts`,
      `${CP}/kernel/tenancy/tar.test.ts`,
      `${CP}/portability.test.ts`,
    ],
    floor: 90,
  },
];

/**
 * The lines of top-level functions, as `file:start-end` for Stryker. A function starts at its
 * `function name(` or `const name =` line and ends at the first `}` (or `};`) at the start of a
 * line after it, as Biome formats the repository.
 */
export function functionRanges(file, functions, source = readFileSync(join(ROOT, file), "utf8")) {
  const lines = source.split("\n");
  return functions.map((name) => {
    const head = new RegExp(`^(export )?((async )?function\\*? ${name}\\b|(const|let) ${name}\\b)`);
    const start = lines.findIndex((line) => head.test(line));
    if (start < 0) throw new Error(`${file}: no top-level function "${name}" to mutate.`);
    // A `const` on one line ends where it starts; others end at a line of closing brackets.
    const closing = /function/.test(lines[start]) ? /^}$/ : /^[)}\]]+;?$/;
    const end = /;$/.test(lines[start])
      ? start
      : lines.findIndex((line, i) => i > start && closing.test(line));
    if (end < 0) throw new Error(`${file}: the function "${name}" has no end.`);
    return `${file}:${start + 1}-${end + 1}`;
  });
}

/** A whole file but the named top-level functions, as `file:start-end` ranges. */
export function rangesExcept(file, functions, source = readFileSync(join(ROOT, file), "utf8")) {
  const left = functionRanges(file, functions, source)
    .map((range) =>
      range
        .slice(file.length + 1)
        .split("-")
        .map(Number),
    )
    .sort((a, b) => a[0] - b[0]);
  const ranges = [];
  let from = 1;
  for (const [start, end] of left) {
    if (start > from) ranges.push(`${file}:${from}-${start - 1}`);
    from = end + 1;
  }
  const last = source.split("\n").length;
  if (from <= last) ranges.push(`${file}:${from}-${last}`);
  return ranges;
}

const mutateOf = (module) =>
  module.mutate.flatMap((entry) =>
    typeof entry === "string"
      ? [entry]
      : entry.functions
        ? functionRanges(entry.file, entry.functions)
        : rangesExcept(entry.file, entry.except),
  );

const filesOf = (module) => [
  ...module.mutate.map((entry) => (typeof entry === "string" ? entry : entry.file)),
  ...module.tests,
];

/** The files that say how every module is run. */
const HARNESS = [
  "scripts/mutation.mjs",
  "stryker.config.mjs",
  "vitest.mutation.config.ts",
  "vitest.config.ts",
  ".github/workflows/mutation.yml",
];

/** The modules whose files or tests changed since `base`, or all of them when the harness did. */
function changedSince(base) {
  const changed = new Set(
    execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean),
  );
  // A change to how the tests are run changes every module's score.
  if (HARNESS.some((file) => changed.has(file))) return MODULES;
  return MODULES.filter((module) => filesOf(module).some((file) => changed.has(file)));
}

/**
 * The score as Stryker counts it: the mutants caught (killed, or timed out) out of those caught
 * and those not (survived, or reached by no test). One that does not compile or crashes on load
 * is not counted.
 */
export function score(report, ranges = []) {
  const counts = { Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0, other: 0 };
  // A file's mutants outside the lines mutated now are left from an earlier run's report.
  const inside = (file, line) => {
    const mine = ranges.filter((range) => range.split(":")[0] === file);
    return (
      mine.length === 0 ||
      mine.some((range) => {
        const lines = range.split(":")[1];
        if (lines === undefined) return true;
        const [start, end] = lines.split("-").map(Number);
        return line >= start && line <= end;
      })
    );
  };
  for (const [name, file] of Object.entries(report.files)) {
    for (const mutant of file.mutants) {
      if (!inside(name, mutant.location.start.line)) continue;
      if (mutant.status in counts) counts[mutant.status] += 1;
      else counts.other += 1;
    }
  }
  const caught = counts.Killed + counts.Timeout;
  const missed = counts.Survived + counts.NoCoverage;
  return {
    ...counts,
    total: caught + missed,
    score: caught + missed ? (100 * caught) / (caught + missed) : 100,
  };
}

/** Drops the databases the tests of this run left behind: a mutant that timed out leaves its own. */
async function dropLeftovers(prefix) {
  const { dropTestDatabases } = await import(join(ROOT, "packages/db/dist/testing.js"));
  return dropTestDatabases(prefix);
}

/** The memory this process and every process under it hold now, in bytes (Linux and macOS). */
function treeMemory() {
  try {
    const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number));
    const mine = new Set([process.pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [pid, ppid] of rows) {
        if (mine.has(ppid) && !mine.has(pid)) {
          mine.add(pid);
          grew = true;
        }
      }
    }
    return rows.reduce((sum, [pid, , rss]) => (mine.has(pid) ? sum + rss * 1024 : sum), 0);
  } catch {
    return 0;
  }
}

async function runModule(module, { force }) {
  const { Stryker } = await import("@stryker-mutator/core");
  const out = join(REPORTS, module.name);
  mkdirSync(join(REPORTS, "incremental"), { recursive: true });
  const prefix = `mutation_${randomBytes(4).toString("hex")}`;
  process.env.TEST_DATABASE_PREFIX = prefix;
  // vitest.mutation.config.ts runs these alone.
  process.env.MUTATION_TESTS = module.tests.join(",");
  // The incremental file is kept only while the module names the same code and tests: Stryker
  // would otherwise carry over the results of code no longer mutated.
  const incremental = join(REPORTS, "incremental", `${module.name}.json`);
  const spec = JSON.stringify({ mutate: module.mutate, tests: module.tests });
  const specFile = join(REPORTS, "incremental", `${module.name}.spec.json`);
  if (!existsSync(specFile) || readFileSync(specFile, "utf8") !== spec)
    rmSync(incremental, { force: true });
  writeFileSync(specFile, spec);
  const ranges = mutateOf(module);
  let peak = 0;
  const sampler = setInterval(() => {
    peak = Math.max(peak, treeMemory());
  }, 2000);
  const started = Date.now();
  try {
    await new Stryker({
      configFile: join(ROOT, "stryker.config.mjs"),
      mutate: ranges,
      incremental: true,
      incrementalFile: incremental,
      force,
      htmlReporter: { fileName: join(out, "index.html") },
      jsonReporter: { fileName: join(out, "mutation.json") },
    }).runMutationTest();
  } finally {
    clearInterval(sampler);
    const left = await dropLeftovers(prefix).catch((error) => {
      console.error(`Could not drop the databases named ${prefix}_*: ${error.message}`);
      return 0;
    });
    if (left) console.log(`Dropped ${left} database(s) that the tests of ${module.name} left.`);
  }
  const counts = score(JSON.parse(readFileSync(join(out, "mutation.json"), "utf8")), ranges);
  return { module, ...counts, minutes: (Date.now() - started) / 60_000, peakGb: peak / 2 ** 30 };
}

/** Lines naming each module whose score, in the `*.json` files under `folder`, is below its floor. */
export function belowTheFloor(folder) {
  const files = existsSync(folder)
    ? readdirSync(folder, { recursive: true }).filter((name) => String(name).endsWith(".json"))
    : [];
  return files
    .map((name) => JSON.parse(readFileSync(join(folder, String(name)), "utf8")))
    .filter((one) => one.score < one.floor)
    .sort((a, b) => a.module.localeCompare(b.module))
    .map((one) => `- ${one.module}: ${one.score.toFixed(2)}, below its floor of ${one.floor}`);
}

function summary(results) {
  const rows = results.map(
    (r) =>
      `| ${r.module.name} | ${r.total} | ${r.Killed + r.Timeout} | ${r.Survived} | ${r.NoCoverage} | ${r.score.toFixed(2)} | ${r.module.floor} | ${r.minutes.toFixed(1)} | ${r.peakGb.toFixed(1)} | ${r.score < r.module.floor ? "below the floor" : "ok"} |`,
  );
  return [
    "| Module | Mutants | Caught | Survived | No test reaches | Score | Floor | Minutes | Peak memory (GB) | |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ...rows,
  ].join("\n");
}

async function main(argv) {
  if (argv[0] === "list") {
    console.log(
      JSON.stringify(
        MODULES.map((m) => ({ name: m.name, files: filesOf(m) })),
        null,
        2,
      ),
    );
    return 0;
  }
  if (argv[0] === "below") {
    // The modules below their floor, from the scores files in the folder named, as lines for an
    // issue: the module and its score, never its surviving mutants.
    const folder = argv[1] ?? join(REPORTS, "scores");
    console.log(belowTheFloor(folder).join("\n"));
    return 0;
  }
  if (argv[0] === "plan") {
    // The names of the modules to run, as JSON, for a workflow's matrix: those changed since the
    // base named after --changed, or every one.
    const modules = argv[1] === "--changed" ? changedSince(argv[2] ?? "origin/main") : MODULES;
    console.log(JSON.stringify(modules.map((m) => m.name)));
    return 0;
  }
  const options = { force: false, modules: MODULES };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--force") options.force = true;
    else if (arg === "--module") {
      const names = (argv[++i] ?? "").split(",").filter(Boolean);
      const unknown = names.filter((n) => !MODULES.some((m) => m.name === n));
      if (unknown.length) {
        console.error(
          `No module named ${unknown.join(", ")}. The modules: ${MODULES.map((m) => m.name).join(", ")}.`,
        );
        return 2;
      }
      options.modules = MODULES.filter((m) => names.includes(m.name));
    } else if (arg === "--changed") options.modules = changedSince(argv[++i] ?? "origin/main");
    else {
      console.error(`Unknown argument "${arg}". See the head of scripts/mutation.mjs.`);
      return 2;
    }
  }
  if (options.modules.length === 0) {
    console.log("No module of the mutation tests changed.");
    return 0;
  }
  const results = [];
  for (const module of options.modules) {
    console.log(`\n== ${module.name}: ${module.what}`);
    results.push(await runModule(module, options));
  }
  const table = summary(results);
  console.log(`\n${table}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Mutation score\n\n${table}\n`);
  }
  writeFileSync(join(REPORTS, "summary.md"), `${table}\n`);
  // The scores alone, for the weekly run's issue: never which mutants survived.
  mkdirSync(join(REPORTS, "scores"), { recursive: true });
  for (const r of results) {
    writeFileSync(
      join(REPORTS, "scores", `${r.module.name}.json`),
      JSON.stringify({ module: r.module.name, score: r.score, floor: r.module.floor }),
    );
  }
  const below = results.filter((r) => r.score < r.module.floor);
  for (const r of below) {
    console.error(
      `${r.module.name}: the score ${r.score.toFixed(2)} is below its floor ${r.module.floor}. ` +
        `Open reports/mutation/${r.module.name}/index.html and write a test that fails on each surviving mutant (CONTRIBUTING.md, "Mutation testing").`,
    );
  }
  return below.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (
    command !== "list" &&
    command !== "plan" &&
    command !== "below" &&
    !existsSync(join(ROOT, "packages/db/dist/testing.js"))
  ) {
    console.error("Build first: pnpm exec tsc -b (the tests import the built packages).");
    process.exit(2);
  }
  process.exitCode = await main(process.argv.slice(2));
}
