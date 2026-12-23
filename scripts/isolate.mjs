/**
 * Runs a command in a process namespace of its own (Linux), so that it can see and signal only what
 * it started: a test can signal every process of its user, and one that runs on code it was not
 * written for may do so. When the command ends, everything it started ends too.
 *
 * It gets a home folder that is thrown away, and an environment with only what `KEPT` names, so no
 * token is in it. It cannot become another user (`no-new-privs`). It still reaches the network, which
 * the tests need for their databases, and the files its user may write.
 *
 * `ISOLATED` is set for the command. One that is isolated by sudo cannot isolate another, so the
 * tests of this file and of fix-test.mjs skip there; the unit tests' job runs them.
 *
 * There is no fallback: where neither way below gives a namespace, `isolation` throws.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NAMESPACE = ["--pid", "--fork", "--kill-child", "--mount-proc"];
/** The exit code that says the command did not start, because it would not have been isolated. */
const NOT_ISOLATED = 97;

/**
 * The first process of the namespace. It starts the command only when it is that first process and
 * its namespace is not the one outside ($1). It stays, so that a signal to all leaves it to end.
 */
const FIRST = `ns=$(readlink /proc/self/ns/pid)
if [ "$$" -ne 1 ] || [ -z "$ns" ] || [ "$ns" = "$1" ]; then
  echo "Not in a process namespace of its own: nothing was run." >&2
  exit ${NOT_ISOLATED}
fi
shift
"$@"
exit $?`;

/** The variables a command keeps. */
const KEPT = /^(?:PATH|LANG|LC_\w+|TZ|TERM|CI|NO_COLOR|FORCE_COLOR|TEST_\w+)$/;

const drop = ["setpriv", "--no-new-privs"];
/** The ways to a namespace, the first that works: as the user, then by sudo and back to the user. */
const WAYS = [
  () => ["unshare", "--user", "--map-current-user", ...NAMESPACE, ...drop],
  () => [
    ...["sudo", "--non-interactive", "unshare", ...NAMESPACE, ...drop],
    ...[`--reuid=${process.getuid()}`, `--regid=${process.getgid()}`, "--clear-groups"],
  ],
];

function start(way, command, { env = {}, ...options }) {
  const outside = readlinkSync("/proc/self/ns/pid");
  const kept = Object.entries(process.env).filter(([name]) => KEPT.test(name));
  const variables = Object.entries({ ...Object.fromEntries(kept), ...env, ISOLATED: "1" });
  const [program, ...args] = [
    ...way,
    ...["env", "--ignore-environment", ...variables.map(([name, value]) => `${name}=${value}`)],
    ...["/bin/sh", "-c", FIRST, "isolate", outside, ...command],
  ];
  return spawnSync(program, args, options);
}

/**
 * The function that runs a command isolated, as `spawnSync` does: `run([program, ...args], options)`.
 * Throws when this machine gives no namespace.
 */
export function isolation(ways = WAYS) {
  const said = [];
  if (process.platform === "linux") {
    for (const each of ways) {
      const way = each();
      const { status, error, stderr } = start(way, ["true"], { encoding: "utf8" });
      if (status === 0) return (command, options = {}) => inside(way, command, options);
      said.push(`${way[0]}: ${(error?.message ?? stderr ?? "").trim().split("\n")[0]}`);
    }
  } else said.push(`this is ${process.platform}, not Linux`);
  throw new Error(
    `The tests were not run: they need a process namespace of their own, because a test can signal every process of its user, and this machine gives none (${said.join("; ")}). Allow unprivileged user namespaces, or sudo without a password.`,
  );
}

function inside(way, command, options) {
  const home = mkdtempSync(join(tmpdir(), "isolate-home-"));
  try {
    const result = start(way, command, { ...options, env: { ...options.env, HOME: home } });
    if (result.error || result.status === NOT_ISOLATED) {
      throw result.error ?? new Error("The tests were not run: they were not isolated.");
    }
    return result;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
