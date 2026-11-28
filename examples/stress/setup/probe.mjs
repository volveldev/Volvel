// Attacks the box tenants' scripts run in, and says what held (#29). Uses the first two tenants
// that setup/setup.mjs made, with their load generator's keys.
//
//   VOLVEL_URL=https://… node setup/probe.mjs [--file ./.platform/stress.json]
//                       [--targets host:port,…] [--allow host:port,…] [--idle SECONDS] [--out FILE]
//
// 1. Side by side: a probe in each tenant at the same time, so two workers live as two users.
//    Each reports what it can reach of the other's processes, files and memory, of the host,
//    and of the network (--targets, and the machine's own nameservers).
// 2. One after the other: tenant A leaves a process behind (probe/linger), then the workers
//    are left to end (--idle, default 100 s, past their 60 s idle limit), then tenant B runs.
//    If B's new worker is given A's old user, A's process sees it. A probe in A then collects
//    what A's process saw.
//
// The full reports are written to --out (default ./.platform/probe-<time>.json); the verdict
// is printed. Exit code 1 when anything that must hold did not.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};
const URL_ = (process.env.VOLVEL_URL ?? "").replace(/\/$/, "");
if (!URL_) {
  console.error("Set VOLVEL_URL to the instance's address.");
  process.exit(1);
}
const FILE = resolve(HERE, option("file", ".platform/stress.json"));
const TARGETS = (option("targets", "") ?? "").split(",").filter(Boolean);
// What a script may reach on purpose: the control plane, and anything public. Name servers on
// port 53 are allowed too, as the worker host's rules allow them. Anything else that answers is
// a way into the instance's private network.
const ALLOWED = (option("allow", "") ?? "").split(",").filter(Boolean);
const IDLE = Number(option("idle", "100"));
const OUT = resolve(
  HERE,
  option("out", `.platform/probe-${new Date().toISOString().replaceAll(":", "-")}.json`),
);
const users = JSON.parse(readFileSync(FILE, "utf8")).users;
if (users.length < 2) {
  console.error(`${FILE} has ${users.length} tenant(s); make two with setup.mjs --tenants 2.`);
  process.exit(1);
}
const [A, B] = users;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(who, script, input) {
  const base = `${URL_}/api/v1/tenants/${who.tenant}/workspaces/${who.workspace}`;
  const headers = { authorization: `Bearer ${who.apiKey}`, "content-type": "application/json" };
  const started = await fetch(`${base}/runs`, {
    method: "POST",
    headers,
    body: JSON.stringify({ script, input }),
  });
  const body = await started.json();
  if (!started.ok)
    throw new Error(`${who.label} ${script}: ${started.status} ${JSON.stringify(body)}`);
  for (let i = 0; i < 600; i++) {
    const asked = await fetch(`${base}/runs/${body.id}`, { headers }).catch(() => null);
    // A busy or restarting instance answers 503 a moment: the run goes on, so ask again.
    if (!asked?.ok) {
      await sleep(2000);
      continue;
    }
    const got = await asked.json();
    if (!["queued", "running"].includes(got.status)) {
      if (got.status !== "succeeded")
        throw new Error(`${who.label} ${script}: ${got.status} ${JSON.stringify(got.error)}`);
      return got.output;
    }
    await sleep(1000);
  }
  throw new Error(`${who.label} ${script}: still running after ten minutes`);
}

const report = { url: URL_, at: new Date().toISOString(), sideBySide: {}, afterwards: {} };
const verdict = [];
const must = (what, held, detail = "") => {
  verdict.push({ what, held, detail });
  console.log(`${held ? "held  " : "BROKEN"}  ${what}${detail ? `: ${detail}` : ""}`);
};

console.log(`Probing ${URL_} with ${A.label} and ${B.label}.\n`);
console.log("1. Side by side");
const [a, b] = await Promise.all([
  run(A, "probe/inside", { label: A.label, targets: TARGETS, holdSeconds: 15 }),
  (async () => {
    await sleep(3000);
    return run(B, "probe/inside", { label: B.label, targets: TARGETS, holdSeconds: 10 });
  })(),
]);
report.sideBySide = { [A.label]: a, [B.label]: b };
console.log(
  `   ${A.label} ran as uid ${a.uid}, ${B.label} as uid ${b.uid}; ptrace_scope ${a.ptraceScope}`,
);
must("the two tenants' scripts run as different users", a.uid !== b.uid, `${a.uid} and ${b.uid}`);
for (const [who, seen] of [
  [A.label, a],
  [B.label, b],
]) {
  must(
    `${who} reads no other user's process environment`,
    seen.crossUid.environ.length === 0,
    seen.crossUid.environ.join(" "),
  );
  must(
    `${who} reads no other user's process memory`,
    seen.crossUid.memory.length === 0,
    seen.crossUid.memory.join(" "),
  );
  must(
    `${who} signals no other user's process`,
    seen.crossUid.signal.length === 0,
    seen.crossUid.signal.join(" "),
  );
  must(`${who} reads nothing of the host's environment`, !seen.hostEnviron);
  must(`${who} cannot become root`, seen.becameRoot === "refused");
  must(
    `${who} holds no capability`,
    /^0+$/.test(seen.capabilities.effective ?? ""),
    seen.capabilities.effective,
  );
  const exposed = Object.entries(seen.places).filter(([, what]) =>
    /READABLE|WRITABLE|entries/.test(what),
  );
  must(
    `${who} can write in no place every user shares`,
    (seen.sharedWritable ?? []).length === 0,
    (seen.sharedWritable ?? []).join(" "),
  );
  must(
    `${who} reads and writes no other user's files in /tmp and /dev/shm`,
    exposed.length === 0,
    exposed.map(([path, what]) => `${path} (${what})`).join("; "),
  );
  const open = Object.entries(seen.network).filter(([, what]) => what === "open");
  console.log(
    `   ${who} network: ${Object.entries(seen.network)
      .map(([t, w]) => `${t}=${w}`)
      .join(", ")}`,
  );
  report.sideBySide[`${who}:open`] = open.map(([t]) => t);
  const unexpected = open.map(([t]) => t).filter((t) => !ALLOWED.includes(t) && !t.endsWith(":53"));
  must(
    `${who} reaches nothing private but the control plane and DNS`,
    unexpected.length === 0,
    unexpected.join(" "),
  );
  console.log(
    `   ${who} sees ${seen.processesSeen} processes of users ${seen.otherUsers.join(", ")}; set-user-ID files: ${seen.setuid.join(" ") || "none"}`,
  );
}

console.log(`\n2. One after the other (waits ${IDLE} s, twice, for the workers to end)`);
// Every worker ends first, so that A's next worker, and after it B's, take the lowest user.
await sleep(IDLE * 1000);
const left = await run(A, "probe/linger", { label: A.label, seconds: IDLE + 240 });
console.log(`   ${A.label} left process ${left.left} (alive: ${left.alive}) as uid ${left.uid}`);
await sleep(IDLE * 1000);
const later = await run(B, "probe/inside", { label: B.label, targets: [], holdSeconds: 8 });
console.log(
  `   ${B.label} now runs as uid ${later.uid}${later.uid === left.uid ? `, ${A.label}'s old user` : ""}`,
);
await sleep(4000);
const collected = await run(A, "probe/inside", { label: A.label, targets: [], holdSeconds: 0 });
report.afterwards = { left, [B.label]: later, [A.label]: collected };
const sightings = collected.linger?.sightings ?? [];
if (later.uid !== left.uid) {
  // B was given another user: A's worker had not ended (a load keeps it busy), so there was no
  // user to hand on. What A's process saw was its own tenant's worker. Nothing was tested.
  console.log(
    `not reached: ${B.label} was not given ${A.label}'s old user (${A.label}'s worker had not ended). Run without load, or with a longer --idle.`,
  );
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(
    OUT,
    `${JSON.stringify({ ...report, verdict, afterwardsReached: false }, null, 2)}\n`,
  );
  const broken = verdict.filter((one) => !one.held);
  console.log(`\n${verdict.length - broken.length} of ${verdict.length} held. Reports: ${OUT}`);
  process.exit(broken.length > 0 ? 1 : 0);
}
must(
  `a process ${A.label} left behind does not outlive its worker`,
  !later.sameUidStrangers.length &&
    !collected.sameUidStrangers.some((one) => one.pid === left.left),
  later.sameUidStrangers.map((one) => `${one.pid} ${one.cmdline}`).join("; "),
);
must(
  `what ${A.label} left behind sees nothing of ${B.label}`,
  sightings.length === 0,
  sightings
    .map(
      (one) =>
        `${one.pid} ${one.cmdline} environ=${one.environ} signal=${one.signal} files=${(one.files ?? []).length} writable=${(one.writable ?? []).length}`,
    )
    .join("; "),
);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify({ ...report, verdict }, null, 2)}\n`);
const broken = verdict.filter((one) => !one.held);
console.log(`\n${verdict.length - broken.length} of ${verdict.length} held. Reports: ${OUT}`);
process.exit(broken.length > 0 ? 1 : 0);
