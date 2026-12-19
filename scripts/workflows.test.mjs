import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * #436: a tag can be moved to other code by whoever controls an Action's repository, and the next
 * run runs that code with the job's token (in release.yml, the sign-in to npm and Docker Hub). A
 * commit SHA cannot be moved. Every `uses:` names a full SHA with its version beside it, which is
 * how Dependabot keeps it current; a local `./` Action is one the repository has; and every
 * workflow says what its token may do, so a new one starts read-only. The image's base is named
 * by digest for the same reason.
 */
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOWS = join(ROOT, ".github/workflows");

const PINNED = /^[\w.-]+\/[\w.-]+(\/[^@\s]+)?@[0-9a-f]{40} # v\d+\.\d+\.\d+$/;
const IMAGE = /^docker:\/\/[^\s@]+@sha256:[0-9a-f]{64}$/;

/** What is wrong with one workflow's text, each as a sentence that says what to do instead. */
function workflowProblems(text, { root = ROOT } = {}) {
  const problems = [];
  if (!/^permissions:/m.test(text)) {
    problems.push(
      "no top-level `permissions:`: add one (`permissions: { contents: read }`) and widen it per job",
    );
  }
  for (const [index, line] of text.split("\n").entries()) {
    const match = /^\s*(?:-\s+)?uses:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const where = `line ${index + 1}`;
    const value = match[1].replace(/^(["'])(.*)\1/, "$2");
    if (value.startsWith("./")) {
      const dir = join(root, value);
      const action = ["action.yml", "action.yaml"].some((name) => existsSync(join(dir, name)));
      const workflow = /\.ya?ml$/.test(value) && existsSync(dir);
      if (!action && !workflow) problems.push(`${where}: ${value} is not in the repository`);
    } else if (value.startsWith("docker://")) {
      if (!IMAGE.test(value))
        problems.push(`${where}: ${value} names no digest: add @sha256:<digest>`);
    } else if (!PINNED.test(value)) {
      problems.push(
        `${where}: ${value} is not pinned: use owner/repo@<40-hex commit SHA> # vX.Y.Z, the SHA from \`gh api repos/<owner>/<repo>/git/ref/tags/<tag>\` (dereferenced to the commit)`,
      );
    }
  }
  return problems;
}

const files = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name));

describe("every workflow", () => {
  test("is found", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  test.each(files)("%s pins its Actions to commits and declares its permissions", (name) => {
    expect(workflowProblems(readFileSync(join(WORKFLOWS, name), "utf8"))).toEqual([]);
  });
});

test("the image's base is named by digest", () => {
  const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
  // A stage may start from an earlier stage, by its name (the worker's image starts from `build`).
  const stages = new Set(
    [...dockerfile.matchAll(/^FROM\s+\S+\s+AS\s+(\S+)/gim)].map((match) => match[1]),
  );
  const bases = [...dockerfile.matchAll(/^FROM\s+(\S+)/gim)]
    .map((match) => match[1])
    .filter((base) => !stages.has(base));
  expect(bases.length).toBeGreaterThan(0);
  for (const base of bases) expect(base).toMatch(/@sha256:[0-9a-f]{64}$/);
});

test("the images apply the base's security updates and carry no npm (#887)", () => {
  const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
  // The stages an image is made of: each starts from the base, and the last is the instance's.
  // The build stages keep npm, which installs pnpm; the confine stage only compiles volvel-confine.
  const runtime = dockerfile
    .split(/^(?=FROM\s)/m)
    .filter(
      (stage) => /^FROM\s+node:\S+@sha256:/.test(stage) && !/\sAS\s+(build|confine)\b/i.test(stage),
    );
  expect(runtime.length).toBe(2);
  for (const stage of runtime) {
    expect(stage).toMatch(/apt-get upgrade -y/);
    expect(stage).toMatch(/rm -rf \/usr\/local\/lib\/node_modules\/npm /);
  }
});

describe("the guard", () => {
  const sha = "3d3c42e5aac5ba805825da76410c181273ba90b1";
  const workflow = (uses, permissions = "permissions:\n  contents: read\n") =>
    `name: X\n${permissions}jobs:\n  a:\n    steps:\n      - uses: ${uses}\n`;

  test("passes a full SHA with its version", () => {
    expect(workflowProblems(workflow(`actions/checkout@${sha} # v7.0.1`))).toEqual([]);
    expect(workflowProblems(workflow(`changesets/action/select-mode@${sha} # v2.1.2`))).toEqual([]);
  });

  test.each([
    ["a tag", "actions/checkout@v7"],
    ["a full version tag", "actions/checkout@v7.0.1"],
    ["a branch", "actions/checkout@main"],
    ["a SHA without its version", `actions/checkout@${sha}`],
    ["a SHA with a comment that is not a version", `actions/checkout@${sha} # latest`],
    ["a short SHA", "actions/checkout@3d3c42e # v7.0.1"],
    ["a version comment on a tag", "actions/checkout@v7 # v7.0.1"],
    ["an image without a digest", "docker://alpine:3"],
    ["a local Action the repository does not have", "./.github/actions/none"],
  ])("fails on %s", (_, uses) => {
    expect(workflowProblems(workflow(uses))).toHaveLength(1);
  });

  test("fails on a workflow without a top-level permissions:", () => {
    const problems = workflowProblems(workflow(`actions/checkout@${sha} # v7.0.1`, ""));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/permissions/);
  });

  test("fails on a job's permissions alone", () => {
    const text = `name: X\njobs:\n  a:\n    permissions:\n      contents: read\n    steps:\n      - run: true\n`;
    expect(workflowProblems(text)).toHaveLength(1);
  });
});
