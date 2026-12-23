import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";

const SCRIPT = fileURLToPath(new URL("./migrations-lock.mjs", import.meta.url));
const MIGRATIONS = "packages/db/migrations";

const repos = [];
afterAll(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/**
 * A repository with the script and two shipped migrations on `main`, and a branch `change` made
 * from there. `origin/main` is what the job fetched last.
 */
function repository() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "migrations-lock-")));
  repos.push(dir);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const run = (...args) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["scripts/migrations-lock.mjs", ...args],
      { cwd: dir, encoding: "utf8" },
    );
    return { status, said: `${stdout}${stderr}` };
  };
  const path = (file) => join(dir, MIGRATIONS, file);
  const write = (file, text) => writeFileSync(path(file), text);
  /** Commits everything, with the lock made again from the files as they are. */
  const commit = (message) => {
    rmSync(join(dir, "packages/db/migrations.lock.json"), { force: true });
    expect(run("--update").status).toBe(0);
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, MIGRATIONS), { recursive: true });
  cpSync(SCRIPT, join(dir, "scripts/migrations-lock.mjs"));
  git("init", "-q", "-b", "main");
  write("0000_start.sql", "create table start ();\n");
  write("0001_first.sql", "create table first ();\n");
  const shipped = commit("first");
  git("update-ref", "refs/remotes/origin/main", shipped);
  git("checkout", "-q", "-b", "change");

  /** Ships another migration on `main`, as another pull request does. */
  const mainMovesOn = () => {
    git("checkout", "-q", "main");
    write("0002_second.sql", "create table second ();\n");
    git("update-ref", "refs/remotes/origin/main", commit("second"));
  };
  /** The commit GitHub tests: `change` merged into `main` as it is now, `main` the first parent. */
  const mergeForTheRun = () => {
    git("checkout", "-q", "--detach", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "change");
  };
  return { git, run, path, write, commit, shipped, mainMovesOn, mergeForTheRun };
}

/** Each way to change a migration that has shipped, with the lock made to agree. */
const CHANGES = {
  edited: ({ write }) => write("0001_first.sql", "create table other ();\n"),
  renamed: ({ path }) => renameSync(path("0001_first.sql"), path("0001_other.sql")),
  deleted: ({ path }) => rmSync(path("0001_first.sql")),
};
const REFUSED = "0001_first.sql already shipped on";

describe("the migrations of a pull request", () => {
  test("pass when main got a migration after the tested merge was made", () => {
    const repo = repository();
    repo.write("../notes.txt", "no migration\n");
    repo.commit("a change with no migration");
    repo.mergeForTheRun();
    const tested = repo.git("rev-parse", "HEAD");
    repo.mainMovesOn();
    repo.git("checkout", "-q", "--detach", tested);
    expect(repo.run("--base", "origin/main")).toEqual({
      status: 0,
      said: "Migrations match the lock (2 files).\n",
    });
  });

  test("pass when the pull request adds one", () => {
    const repo = repository();
    repo.write("0002_new.sql", "create table new ();\n");
    repo.commit("a new migration");
    repo.mergeForTheRun();
    expect(repo.run("--base", "origin/main").status).toBe(0);
  });

  describe.each(Object.entries(CHANGES))("a shipped one that is %s", (_, change) => {
    test("fails", () => {
      const repo = repository();
      change(repo);
      repo.commit("change what shipped");
      repo.mergeForTheRun();
      const { status, said } = repo.run("--base", "origin/main");
      expect(status).toBe(1);
      expect(said).toContain(REFUSED);
    });

    test("fails also when main moved on after the merge", () => {
      const repo = repository();
      change(repo);
      repo.commit("change what shipped");
      repo.mergeForTheRun();
      const tested = repo.git("rev-parse", "HEAD");
      repo.mainMovesOn();
      repo.git("checkout", "-q", "--detach", tested);
      const { status, said } = repo.run("--base", "origin/main");
      expect(status).toBe(1);
      expect(said).toContain(REFUSED);
      expect(said).not.toContain("0002_second.sql");
    });
  });

  test("fail when a migration that shipped before the merge was made is changed", () => {
    const repo = repository();
    repo.mainMovesOn();
    repo.git("checkout", "-q", "change");
    repo.git("merge", "-q", "main");
    repo.write("0002_second.sql", "create table other ();\n");
    repo.commit("change what shipped after the branch was made");
    repo.mergeForTheRun();
    const { status, said } = repo.run("--base", "origin/main");
    expect(status).toBe(1);
    expect(said).toContain("0002_second.sql already shipped on origin/main");
  });
});

describe("the migrations of a group in the merge queue", () => {
  test.each(Object.entries(CHANGES))("fail when a shipped one is %s", (_, change) => {
    const repo = repository();
    repo.mainMovesOn();
    const base = repo.git("rev-parse", "main");
    repo.git("checkout", "-q", "--detach", base);
    repo.write("0003_third.sql", "create table third ();\n");
    repo.commit("the first pull request of the group");
    change(repo);
    repo.commit("the second one");
    const { status, said } = repo.run("--base", base);
    expect(status).toBe(1);
    expect(said).toContain(`${REFUSED} ${base}`);
  });

  test("fail when one that main got last is changed", () => {
    const repo = repository();
    repo.mainMovesOn();
    const base = repo.git("rev-parse", "main");
    repo.git("checkout", "-q", "--detach", base);
    repo.write("0002_second.sql", "create table other ();\n");
    repo.commit("change what main got last");
    const { status, said } = repo.run("--base", base);
    expect(status).toBe(1);
    expect(said).toContain(`0002_second.sql already shipped on ${base}`);
  });

  test("pass when the group only adds", () => {
    const repo = repository();
    const base = repo.shipped;
    repo.write("0002_new.sql", "create table new ();\n");
    repo.commit("a new migration");
    expect(repo.run("--base", base).status).toBe(0);
  });
});

test("a base that git does not know fails, and is not taken for one with no migrations", () => {
  const repo = repository();
  const { status, said } = repo.run("--base", "origin/gone");
  expect(status).not.toBe(0);
  expect(said).toContain("origin/gone");
});

test("a base from before the lock file has shipped nothing", () => {
  const repo = repository();
  repo.git("checkout", "-q", "--orphan", "older");
  repo.git("rm", "-rfq", "--cached", ".");
  repo.git("commit", "-q", "--allow-empty", "-m", "before the lock");
  const base = repo.git("rev-parse", "HEAD");
  repo.commit("the lock");
  expect(repo.run("--base", base).status).toBe(0);
});
