// The images a release publishes, checked once they are built: both are there under every tag the
// release gives them, and the worker's image is the worker alone. The release runs it after its
// builds (and, once it pushes, against Docker Hub), the release pull request's rehearsal and CI's
// image job after theirs. Needs Docker, and nothing installed: it runs on the runner's own Node.
//
//   node scripts/release-images.mjs <tag> [<tag>...]              the images built here
//   node scripts/release-images.mjs <tag> [<tag>...] --registry   and the ones on Docker Hub
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** What a release publishes. `target` is the Dockerfile's stage, none for its last. */
export const IMAGES = [
  { name: "volvel/volvel", target: undefined },
  { name: "volvel/worker", target: "worker" },
];

/** What the worker's image must be: what the issue that made it (#596) holds it to. */
export function workerImageProblems(reference, config, ran) {
  const problems = [];
  // It starts as root to read its credential's file, and becomes node, uid 10001, before it runs a
  // script: not uid 1000, the uid a person's own file on the machine often has.
  if (config.User && config.User !== "root" && config.User !== "0")
    problems.push(
      `${reference}: starts as "${config.User}", not root, so it cannot read a credential its scripts cannot.`,
    );
  if (!config.Healthcheck?.Test?.join(" ").includes("volvel-worker-alive"))
    problems.push(`${reference}: has no health check on volvel-worker-alive.`);
  if (JSON.stringify(config.Entrypoint) !== JSON.stringify(["node", "dist/bin.js"]))
    problems.push(
      `${reference}: does not start the worker (its entrypoint is ${config.Entrypoint}).`,
    );
  if (!ran.help.startsWith("Usage: volvel-worker"))
    problems.push(`${reference}: --help did not print the worker's usage.`);
  for (const [what, there] of Object.entries(ran.holds)) {
    if (!there) problems.push(`${reference}: has no ${what}.`);
  }
  for (const [what, there] of Object.entries(ran.lacks)) {
    if (there) problems.push(`${reference}: holds ${what}, which the worker's image should not.`);
  }
  return problems;
}

const run = (args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Runs a shell test in the image, as its own user: true when it passes. */
const holds = (reference, test) => {
  try {
    run(["run", "--rm", "--entrypoint", "sh", reference, "-c", test]);
    return true;
  } catch {
    return false;
  }
};

function check(tags, registry) {
  const problems = [];
  const sizes = [];
  for (const { name } of IMAGES) {
    for (const tag of tags) {
      const reference = `${name}:${tag}`;
      let inspected;
      try {
        inspected = JSON.parse(run(["image", "inspect", reference]))[0];
      } catch {
        problems.push(`${reference}: was not built.`);
        continue;
      }
      if (registry) {
        try {
          run(["buildx", "imagetools", "inspect", reference]);
        } catch {
          problems.push(`${reference}: is not on Docker Hub.`);
        }
      }
      if (tag !== tags[0]) continue;
      // What its files take, read inside it: `docker images` counts otherwise with containerd.
      let size = "";
      try {
        size = run([
          "run",
          "--rm",
          "--user",
          "0",
          "--entrypoint",
          "sh",
          reference,
          "-c",
          "du -sxm / 2>/dev/null",
        ]);
      } catch {}
      sizes.push(`${reference}: ${size.split(/\s/)[0] || "?"} MB on disk`);
      // Nothing in either image runs npm, and the scan would read its modules (#887).
      if (holds(reference, "test -e /usr/local/lib/node_modules/npm || command -v npm"))
        problems.push(
          `${reference}: holds npm. Remove it in the Dockerfile's last stages, as the base image brings it.`,
        );
      if (name !== "volvel/worker") continue;
      const ran = {
        help: (() => {
          try {
            return run(["run", "--rm", reference, "--help"]);
          } catch {
            return "";
          }
        })(),
        holds: {
          "THIRD_PARTY_NOTICES.md naming pg": holds(
            reference,
            "grep -q '^## pg ' /app/THIRD_PARTY_NOTICES.md",
          ),
          "its user node, as uid 10001": holds(
            reference,
            'test "$(id -u node):$(id -g node)" = 10001:10001',
          ),
          "@volvel/manifest beside it": holds(
            reference,
            "test -d /app/node_modules/@volvel/manifest",
          ),
        },
        lacks: {
          "the control plane": holds(reference, "test -e /app/node_modules/@volvel/control-plane"),
          "the console": holds(reference, "test -e /app/console"),
          "the worker host": holds(reference, "test -e /usr/local/bin/volvel-worker-host"),
          nftables: holds(reference, "command -v nft"),
          tests: holds(reference, "find /app/dist -name '*.test.*' | grep -q ."),
        },
      };
      problems.push(...workerImageProblems(reference, inspected.Config, ran));
    }
  }
  return { problems, sizes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const registry = args.includes("--registry");
  const tags = args.filter((arg) => !arg.startsWith("--"));
  if (tags.length === 0) {
    console.error("Give the tags to check: node scripts/release-images.mjs 1.2.3 latest");
    process.exit(2);
  }
  const { problems, sizes } = check(tags, registry);
  for (const size of sizes) console.log(size);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`\nThe release's images are not right: ${problems.length} problem(s).`);
    process.exit(1);
  }
  console.log(
    `\n${IMAGES.map((image) => image.name).join(" and ")} are there as ${tags.join(", ")}${registry ? ", here and on Docker Hub" : ""}.`,
  );
}
