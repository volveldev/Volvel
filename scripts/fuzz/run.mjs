#!/usr/bin/env node
/**
 * `pnpm fuzz`: runs each fuzz harness (#447) under Jazzer.js, coverage-guided, one at a time, for
 * a fixed time each. CONTRIBUTING.md, "Fuzzing".
 *
 *   pnpm fuzz                      every harness, 60 seconds each
 *   pnpm fuzz sql markup           only these
 *   pnpm fuzz sql --seconds 600    for longer
 *   pnpm fuzz --list               the harnesses, and what each checks
 *
 * Needs the build (`pnpm exec tsc -b`): the harnesses read what it makes.
 *
 * Each harness keeps the inputs that reached new code in `reports/fuzz/corpus/<name>/`, and starts
 * from them and from its seeds the next time. An input that breaks a promise is written to
 * `reports/fuzz/<name>/` (`crash-…`, `timeout-…`), and the run ends with a failure. Replay one with
 * `pnpm fuzz <name> --replay <file>`. `reports/` is not in git.
 *
 * `--private` keeps the failing input and the broken promise out of the output, for a run whose log
 * anyone can read (the Fuzz workflow): they stay in `reports/fuzz/<name>/`. A failure may be a
 * security weakness, which is reported privately (SECURITY.md), never in an issue.
 *
 * One harness runs at a time, in a process held under 2 GB.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HARNESSES, loadHarness } from "./targets.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPORTS = join(ROOT, "reports", "fuzz");
/** The process a harness runs in: its heap, and what libFuzzer stops it at. */
const HEAP_MB = 1536;
const RSS_LIMIT_MB = 2048;
/** How long one input may take before Jazzer calls it a hang. */
const TIMEOUT_MS = 10_000;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: "string", default: "60" },
    list: { type: "boolean", default: false },
    private: { type: "boolean", default: false },
    replay: { type: "string" },
  },
});

if (values.list) {
  for (const name of HARNESSES) console.log(`${name}: ${(await loadHarness(name)).what}`);
  process.exit(0);
}

const seconds = Number(values.seconds);
if (!Number.isInteger(seconds) || seconds < 1) {
  console.error(`--seconds takes a whole number of seconds, not "${values.seconds}".`);
  process.exit(2);
}
const names = positionals.length > 0 ? positionals : HARNESSES;
for (const name of names) await loadHarness(name);
if (values.replay !== undefined && names.length !== 1) {
  console.error(
    "--replay replays one input: name its harness, as `pnpm fuzz sql --replay <file>`.",
  );
  process.exit(2);
}

const jazzerPackage = createRequire(import.meta.url).resolve("@jazzer.js/core/package.json");
const jazzer = join(
  dirname(jazzerPackage),
  JSON.parse(readFileSync(jazzerPackage, "utf8")).bin.jazzer,
);
const target = join(ROOT, "scripts", "fuzz", "jazzer-target.mjs");

/** Writes a harness's seeds as a corpus of files, named by their content, as libFuzzer names its own. */
function writeSeeds(harness) {
  const folder = join(REPORTS, "seeds", harness.name);
  mkdirSync(folder, { recursive: true });
  for (const seed of harness.seeds) {
    const bytes = harness.toBytes(seed);
    const file = join(folder, createHash("sha1").update(bytes).digest("hex"));
    if (!existsSync(file)) writeFileSync(file, bytes);
  }
  return folder;
}

const results = [];
for (const name of names) {
  const harness = await loadHarness(name);
  const corpus = join(REPORTS, "corpus", name);
  const found = join(REPORTS, name);
  mkdirSync(corpus, { recursive: true });
  mkdirSync(found, { recursive: true });
  const before = new Set(readdirSync(found));
  const instrument = harness.instrument ?? ["packages/", "apps/control-plane/dist/"];
  const args = [
    jazzer,
    target,
    ...(values.replay !== undefined ? [] : [corpus, writeSeeds(harness)]),
    ...instrument.flatMap((path) => ["-i", path]),
    // Jazzer's own code and the test tools are not what is fuzzed.
    "-e",
    "node_modules/@jazzer.js/",
    "-e",
    "node_modules/fast-check/",
    ...(harness.sync ? ["--sync", "-f", "fuzzSync"] : []),
    "--timeout",
    String(TIMEOUT_MS),
    "--",
    `-rss_limit_mb=${RSS_LIMIT_MB}`,
    `-artifact_prefix=${found}/`,
    ...(values.replay !== undefined ? ["-runs=1", values.replay] : [`-max_total_time=${seconds}`]),
  ];
  console.log(`\n== ${name}: ${values.replay ?? `${seconds} s`}`);
  const run = spawnSync(process.execPath, [`--max-old-space-size=${HEAP_MB}`, ...args], {
    cwd: ROOT,
    env: { ...process.env, VOLVEL_FUZZ_TARGET: name },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    // A harness that starts a thread (cel-sandbox) can keep the process open after Jazzer is done.
    timeout: ((values.replay !== undefined ? 0 : seconds) + 45) * 1000,
    killSignal: "SIGKILL",
  });
  const output = `${run.stdout}${run.stderr}`;
  const inputs = readdirSync(found).filter((file) => !before.has(file));
  // Done, with nothing written, and only kept open after: the time limit is not a failure.
  const done = /^Done \d+ runs in/m.test(output) && inputs.length === 0;
  const failed = run.status !== 0 && !(done && run.signal === "SIGKILL");
  writeFileSync(join(found, "last-run.log"), output);
  const executions = /Done (\d+) runs in (\d+) second/.exec(output);
  const corpusSize = readdirSync(corpus).length;
  if (!failed) {
    console.log(
      `   kept its promises: ${executions?.[1] ?? "?"} inputs, corpus of ${corpusSize}. Log: ${relative(ROOT, join(found, "last-run.log"))}`,
    );
  } else if (values.private) {
    console.log(
      `   FAILED. The input and what broke are in ${relative(ROOT, found)}/, not shown here.`,
    );
  } else {
    console.log(output.split("\n").slice(-60).join("\n"));
    console.log(
      `   FAILED. The input: ${inputs.map((file) => relative(ROOT, join(found, file))).join(", ") || values.replay || "none written"}`,
    );
  }
  results.push({ name, failed, executions: executions?.[1], corpusSize, inputs });
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map(
    (result) =>
      `| ${result.name} | ${result.failed ? "failed" : "kept its promises"} | ${result.executions ?? "?"} | ${result.corpusSize} |`,
  );
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      `### Fuzzing, ${seconds} s each`,
      "",
      "| Harness | Result | Inputs tried | Corpus |",
      "|---|---|---|---|",
      ...rows,
      "",
    ].join("\n"),
  );
}

const failures = results.filter((result) => result.failed);
if (failures.length > 0) {
  console.error(
    `\n${failures.length} harness${failures.length === 1 ? "" : "es"} failed: ${failures.map((one) => one.name).join(", ")}.` +
      " A failure that could matter to security is reported privately (SECURITY.md), never in an issue.",
  );
  process.exit(1);
}
