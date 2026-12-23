// Guards the rule that a shipped migration is never edited.
//
//   node scripts/migrations-lock.mjs                 check files against the lock
//   node scripts/migrations-lock.mjs --update        record new migrations
//   node scripts/migrations-lock.mjs --base <ref>    also require that every
//                                                    migration locked where HEAD
//                                                    and <ref> parted is
//                                                    unchanged here
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = join(root, "packages/db/migrations");
const lockRelative = "packages/db/migrations.lock.json";
const lockPath = join(root, lockRelative);

const args = process.argv.slice(2);
const update = args.includes("--update");
const baseIndex = args.indexOf("--base");
const base = baseIndex === -1 ? null : args[baseIndex + 1];

/** What git says. A ref that it does not know ends the check: it must not pass unread. */
const git = (...rest) => execFileSync("git", rest, { cwd: root, encoding: "utf8" });

function readLock() {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

const current = Object.fromEntries(
  readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(dir, file)))
        .digest("hex"),
    ]),
);
const lock = readLock();
const problems = [];

for (const [file, sum] of Object.entries(lock)) {
  if (!(file in current)) problems.push(`${file} is locked but the file is gone.`);
  else if (current[file] !== sum) problems.push(`${file} was edited after it was locked.`);
}

const unlocked = Object.keys(current).filter((file) => !(file in lock));
if (update) {
  if (problems.length === 0 && unlocked.length > 0) {
    writeFileSync(lockPath, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`Locked ${unlocked.join(", ")}.`);
  }
} else {
  for (const file of unlocked) {
    problems.push(`${file} is not locked. Run "pnpm lock:migrations".`);
  }
}

if (base) {
  // From where this commit and the base parted, not from the base as it is now: a migration that
  // the base got since then is not here, or is here as it was, and this commit changed neither.
  // In the merge queue, the base is the commit the group is built on, so it is compared itself.
  const from = git("merge-base", base, "HEAD").trim();
  // Before the lock file, nothing had shipped.
  const locked = git("ls-tree", "--name-only", from, lockRelative).trim() !== "";
  const baseLock = locked ? JSON.parse(git("show", `${from}:${lockRelative}`)) : {};
  for (const [file, sum] of Object.entries(baseLock)) {
    if (current[file] !== sum) {
      problems.push(`${file} already shipped on ${base} and must not change. Add a new migration.`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`Migrations match the lock (${Object.keys(current).length} files).`);
