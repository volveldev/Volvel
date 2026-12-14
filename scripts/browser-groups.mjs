#!/usr/bin/env node
/**
 * CI runs the browser tests in groups, one runner each (CONTRIBUTING.md, "How CI runs"), cut by
 * how long each spec took on `main`, so that the groups finish together. `e2e/playwright.config.ts`
 * runs the group named in E2E_GROUP (of E2E_GROUPS) with this cut, and the scope job of `ci.yml`
 * asks it which groups a run needs.
 *
 * How a group spends its time:
 *
 * - Only a group with a Fernhill spec seeds Fernhill, in a step before its walk (about 50 s).
 * - Its Fernhill specs walk that one Fernhill, one after another on one worker (they change its
 *   Sandbox), while the other workers take the specs that make tenants of their own. Making
 *   copies of Fernhill to walk side by side, as a run on one machine does, cost more than it
 *   gave: seeding three copies at once took two minutes, and the copies' project runs in a phase
 *   of its own, before the Fernhill specs.
 * - Then the specs that must run alone, one after another.
 *
 * The cut tries each number of groups that seed Fernhill, deals the specs out longest first, each
 * to the group it would end soonest in, and keeps the cut whose longest group is shortest. The
 * same specs and times always give the same groups, wherever they run.
 *
 *   node scripts/browser-groups.mjs show [count]
 *     Prints each group's specs and what it is expected to take.
 *
 *   node scripts/browser-groups.mjs plan <count>
 *     Prints the matrix of CI's browser job as JSON: the groups that have a spec to run (all of
 *     them, or those of E2E_SPECS when it names some), whether each seeds Fernhill, and whether
 *     each starts MySQL and SQL Server (a spec of it reads E2E_MYSQL_URL or E2E_MSSQL_URL).
 *
 *   node scripts/browser-groups.mjs record <run id or directory>
 *     Writes `browser-times.json` from the times a full run's groups wrote: downloaded with `gh`
 *     from the run of CI with that id (a run on `main`, say), or read from a directory of them.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const E2E = fileURLToPath(new URL("../e2e", import.meta.url));
export const TIMES = fileURLToPath(new URL("./browser-times.json", import.meta.url));

/**
 * The specs that change the whole instance (every identity provider, the branding and its minute
 * of cache, the logo) or what every signed-in operator shares: one worker, after everything else.
 */
export const ALONE = ["exit-criterion", "redesign", "favicon", "polish-behaviour"];
/** The specs that walk Fernhill, the seeded example. */
export const FERNHILL =
  /^(phase-2[2-8].*|approvals-mine|apps-isolation|assistant|flow-builder|flow-editor|flow-expression-field|flow-foreach-drawer|flow-starts|flow-test-run|folders|pipelines-fernhill|pipelines-ingestion|pipelines-json|pipelines-sources|screenshots|table-columns|column-widths)$/;

/** A runner's workers (E2E_WORKERS in CI). */
export const WORKERS = 4;
/**
 * What the four workers get done as one: the runner has fewer cores than workers, so specs
 * walking side by side slow each other. Fitted to the groups' walks on 13 runs of `main`.
 */
export const POOL = 2.5;
/** The Fernhill line's pace beside the others' load: its recorded seconds, and a tenth more. */
export const LINE = 1.1;
/**
 * What a spec whose tests spread over every worker counts for in the others' load: its recorded
 * seconds sum every worker's, which each ran slowed by the others, so it costs the others less.
 */
export const SPREAD = 0.64;
/** The seed step of a group that seeds Fernhill (measured: 44 to 59 seconds). */
export const SEED = 50;

export const nameOf = (file) => file.replace(/\.spec\.ts$/, "");
export const isFernhill = (file) => FERNHILL.test(nameOf(file));
export const isAlone = (file) => ALONE.includes(nameOf(file));

/** Every spec, by file name. */
export function specFiles(dir = E2E) {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".spec.ts"))
    .sort();
}

/**
 * Whether a spec reads MySQL or SQL Server (E2E_MYSQL_URL, E2E_MSSQL_URL), itself or in a suite it
 * imports: only a group with such a spec starts them (#586), as SQL Server wants 2 GB.
 */
export function readsEngines(file, dir = E2E) {
  const text = readFileSync(join(dir, file), "utf8");
  const suites = [...text.matchAll(/from "\.\/([\w.-]+\.suite\.ts)"/g)].map((m) => m[1]);
  return [text, ...suites.map((suite) => readFileSync(join(dir, suite), "utf8"))].some((one) =>
    /\bE2E_(MYSQL|MSSQL)_URL\b/.test(one),
  );
}

/** Specs whose tests run side by side on every worker (`mode: "parallel"`). */
export function parallelSpecs(dir = E2E, files = specFiles(dir)) {
  return files.filter((file) =>
    /describe\.configure\(\{\s*mode:\s*"parallel"/.test(readFileSync(join(dir, file), "utf8")),
  );
}

/** The recorded times: a spec's seconds of work, summed over its tests. */
export function readTimes(path = TIMES) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

/** What a spec is expected to take: its recorded time, or the average of the specs recorded. */
export function estimator(times) {
  const known = Object.entries(times)
    .filter(([file]) => file.endsWith(".spec.ts"))
    .map(([, seconds]) => seconds);
  const average = known.length ? known.reduce((sum, s) => sum + s, 0) / known.length : 30;
  return (file) => times[file] ?? average;
}

/**
 * How long a group is expected to take, in seconds, from its seed to its last spec. `files` are
 * spec file names, `cost` gives a spec's seconds, and `parallel` lists specs whose tests spread
 * over the workers.
 */
export function estimate(files, cost, parallel = []) {
  const fernhill = files.filter(isFernhill);
  const alone = files.filter((file) => !isFernhill(file) && isAlone(file));
  const rest = files.filter((file) => !isFernhill(file) && !isAlone(file));
  const weight = (file) => cost(file) * (parallel.includes(file) ? SPREAD : 1);
  const sum = (list) => list.reduce((total, file) => total + cost(file), 0);
  const line = sum(fernhill) * LINE;
  const load =
    fernhill.reduce((total, file) => total + cost(file), 0) +
    rest.reduce((t, f) => t + weight(f), 0);
  const longest = Math.max(
    line,
    ...rest.map((file) => (parallel.includes(file) ? weight(file) / WORKERS : cost(file))),
  );
  const sideBySide = Math.max(load / POOL, longest);
  return Math.round((fernhill.length ? SEED : 0) + sideBySide + sum(alone));
}

/**
 * Cuts `files` into `count` groups. Returns each group's files (by name), whether it seeds
 * Fernhill, and what it is expected to take. Group `n` is the n-th (from 1).
 */
export function cut(files, times, count, parallel = []) {
  const cost = estimator(times);
  const order = [...new Set(files)].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1));
  const anyFernhill = order.some(isFernhill);
  let best;
  for (let seeding = anyFernhill ? 1 : 0; seeding <= (anyFernhill ? count : 0); seeding++) {
    const groups = Array.from({ length: count }, (_, index) => ({
      group: String(index + 1),
      fernhill: index < seeding,
      files: [],
    }));
    for (const file of order) {
      const open = isFernhill(file) ? groups.filter((one) => one.fernhill) : groups;
      let chosen = open[0];
      let soonest = Number.POSITIVE_INFINITY;
      for (const one of open) {
        const ends = estimate([...one.files, file], cost, parallel);
        if (ends < soonest) {
          soonest = ends;
          chosen = one;
        }
      }
      chosen.files.push(file);
    }
    for (const one of groups) {
      one.fernhill = one.files.some(isFernhill);
      one.seconds = estimate(one.files, cost, parallel);
    }
    const longest = Math.max(...groups.map((one) => one.seconds));
    if (!best || longest < best.longest) best = { longest, groups };
  }
  return best.groups;
}

/** E2E_SPECS: the specs a pull request's change reaches, by file name; empty is every spec. */
export function chosen(value = process.env.E2E_SPECS ?? "") {
  return value
    .split(/[\s,]+/)
    .map((one) => one.trim())
    .filter(Boolean);
}

/**
 * The groups CI's browser job runs with `count` groups, as `playwright.config.ts` cuts them: of
 * every spec, or of the specs E2E_SPECS names.
 */
export function groupsOf(count, dir = E2E, specs = chosen()) {
  const all = specFiles(dir);
  const files = specs.length ? all.filter((file) => specs.includes(file)) : all;
  return cut(files, readTimes(), count, parallelSpecs(dir, all));
}

/**
 * The matrix of CI's browser job: each group, how many there are, whether it seeds Fernhill, and
 * whether it starts MySQL and SQL Server.
 * The full lane runs `count` groups of every spec. A pull request's specs are cut into as few
 * groups as end no later than the full lane's longest: fewer runners wait for a free one (the
 * account runs a limited number of jobs at once), and none takes longer than on `main`.
 */
export function plan(count, specs = chosen(), dir = E2E) {
  let groups = groupsOf(count, dir, []);
  if (specs.length) {
    const bar = Math.max(...groups.map((one) => one.seconds));
    for (let fewer = 1; fewer <= count; fewer++) {
      groups = groupsOf(fewer, dir, specs);
      if (Math.max(...groups.map((one) => one.seconds)) <= bar) break;
    }
  }
  return groups
    .filter((one) => one.files.length > 0)
    .map((one) => ({
      group: one.group,
      of: String(groups.length),
      fernhill: one.fernhill,
      sources: one.files.some((file) => readsEngines(file, dir)),
    }));
}

/** The times the groups of one run wrote. Each spec runs in one group: a second value is averaged. */
export function merge(records) {
  const seen = new Map();
  for (const record of records) {
    for (const [file, seconds] of Object.entries(record)) {
      seen.set(file, [...(seen.get(file) ?? []), seconds]);
    }
  }
  return Object.fromEntries(
    [...seen.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([file, runs]) => [file, Math.round(runs.reduce((sum, s) => sum + s, 0) / runs.length)]),
  );
}

function jsonFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return jsonFiles(path);
    return name.endsWith(".json") ? [path] : [];
  });
}

function record(from) {
  let directory = from;
  if (/^\d+$/.test(from)) {
    directory = mkdtempSync(join(tmpdir(), "browser-times-"));
    execFileSync(
      "gh",
      ["run", "download", from, "--pattern", "browser-times-*", "--dir", directory],
      {
        stdio: "inherit",
      },
    );
  }
  const times = merge(jsonFiles(directory).map((path) => JSON.parse(readFileSync(path, "utf8"))));
  if (directory !== from) rmSync(directory, { recursive: true, force: true });
  if (Object.keys(times).length === 0) {
    console.error(`No times in ${from}`);
    process.exit(1);
  }
  writeFileSync(TIMES, `${JSON.stringify(times, null, 2)}\n`);
  console.log(`Recorded ${Object.keys(times).length} specs in ${TIMES}`);
}

function show(count) {
  for (const one of groupsOf(count)) {
    const seeds = one.fernhill ? ", seeds Fernhill" : "";
    console.log(`Group ${one.group} of ${count}: about ${one.seconds} s${seeds}`);
    console.log(`  ${one.files.join(" ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, argument] = process.argv.slice(2);
  if (command === "show") show(Number(argument) || 6);
  else if (command === "plan" && Number(argument) > 0)
    console.log(JSON.stringify(plan(Number(argument))));
  else if (command === "record" && argument) record(argument);
  else {
    console.error(
      "Usage: browser-groups.mjs show [count] | plan <count> | record <run id or directory>",
    );
    process.exit(2);
  }
}
