import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { processesOf, SHARED_PLACES, sweepUser, sysvObjectsOf } from "./sweep.js";

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-"));
  dirs.push(dir);
  return dir;
};

test("a user's processes are found by their real or their effective user", () => {
  const proc = scratch();
  const status = (pid: number, real: number, effective: number) => {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(
      join(proc, String(pid), "status"),
      `Name:\tnode\nUid:\t${real}\t${effective}\t${effective}\t${effective}\n`,
    );
  };
  status(10, 10001, 10001);
  status(11, 10002, 10001);
  status(12, 10001, 0);
  status(13, 10003, 10003);
  mkdirSync(join(proc, "self"));
  expect(processesOf(10001, proc).sort()).toEqual([10, 11, 12]);
  expect(processesOf(10004, proc)).toEqual([]);
});

test("what the user owns in the shared places is removed, and nothing of anyone else's", () => {
  const place = scratch();
  writeFileSync(join(place, "mine.json"), "{}");
  mkdirSync(join(place, "mine-dir"));
  writeFileSync(join(place, "mine-dir", "inside"), "x");
  const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
  const other = sweepUser(
    { uid: me.uid + 1, gid: me.gid + 1 },
    { places: [place], proc: scratch() },
  );
  expect(other.removed).toEqual([]);
  const swept = sweepUser(me, { places: [place], proc: scratch() });
  expect(swept.removed.sort()).toEqual([join(place, "mine-dir"), join(place, "mine.json")]);
  expect(swept.left).toEqual([]);
});

test("the places the worker host closes to workers are the places a user is swept from", () => {
  // The start script closes them at start; the image's build stops at a place every user may write
  // that is not among them (Dockerfile). /run/lock and its other name /var/lock, and the POSIX
  // message queues in /dev/mqueue, are among them.
  const script = readFileSync(
    fileURLToPath(new URL("../../../deploy/image/volvel-worker-host", import.meta.url)),
    "utf8",
  );
  const places = /^places="(.*)"$/m.exec(script)?.[1]?.split(" ");
  expect(places).toEqual(SHARED_PLACES);
  expect(SHARED_PLACES).toEqual(
    expect.arrayContaining([
      "/tmp",
      "/var/tmp",
      "/dev/shm",
      "/run/lock",
      "/var/lock",
      "/dev/mqueue",
    ]),
  );
  const dockerfile = readFileSync(
    fileURLToPath(new URL("../../../Dockerfile", import.meta.url)),
    "utf8",
  );
  expect(dockerfile).toContain("-perm -0002");
  expect(dockerfile).toContain("/usr/local/bin/volvel-worker-host");
});

test("a place with two names is swept once", () => {
  const place = scratch();
  const other = join(scratch(), "lock");
  symlinkSync(place, other);
  writeFileSync(join(place, "mine.lock"), "x");
  const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
  const swept = sweepUser(me, { places: [place, other], proc: scratch(), sysvipc: scratch() });
  expect(swept.removed).toEqual([join(place, "mine.lock")]);
});

test("System V objects a user owns or made are found, and nobody else's", () => {
  const root = scratch();
  writeFileSync(
    join(root, "shm"),
    "       key      shmid perms                  size  cpid  lpid nattch   uid   gid  cuid  cgid      atime      dtime      ctime                   rss                  swap\n" +
      "         0          7   666                  1024   100   100      0 10001 10001 10001 10001          0          0 1766000000                     0                     0\n" +
      "         0          8   600                  1024   100   100      0 10002 10002 10002 10002          0          0 1766000000                     0                     0\n" +
      // Removed already, and only held by a process of another user until it lets go.
      "         0          9  1666                  1024   100   100      1 10001 10001 10001 10001          0          0 1766000000                     0                     0\n",
  );
  writeFileSync(
    join(root, "msg"),
    "       key      msqid perms      cbytes       qnum lspid lrpid   uid   gid  cuid  cgid      stime      rtime      ctime\n" +
      "         0          3   666           0          0     0     0 10002 10002 10001 10001          0          0 1766000000\n",
  );
  writeFileSync(
    join(root, "sem"),
    "       key      semid perms      nsems   uid   gid  cuid  cgid      otime      ctime\n" +
      "         0          5   600          1 10003 10003 10003 10003          0 1766000000\n",
  );
  // A segment removed already is gone for the sweep, so it never holds the user back.
  // The queue was made by 10001 and given to 10002: either may remove it, and either's sweep does.
  expect(sysvObjectsOf(10001, root)).toEqual(["shm 7", "msg 3"]);
  expect(sysvObjectsOf(10002, root)).toEqual(["shm 8", "msg 3"]);
  expect(sysvObjectsOf(10004, root)).toEqual([]);
  // Objects that cannot be removed are reported, so the host does not give the user again.
  const swept = sweepUser(
    { uid: 10003, gid: 10003 },
    { places: [], proc: scratch(), sysvipc: root },
  );
  expect(swept.objectsLeft).toEqual(["sem 5"]);
});

test("the process that signals as the user is started through the workers' confining program", () => {
  const proc = scratch();
  mkdirSync(join(proc, "424242"));
  const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
  writeFileSync(
    join(proc, "424242", "status"),
    `Name:\tnode\nUid:\t${me.uid}\t${me.uid}\t${me.uid}\t${me.uid}\n`,
  );
  const dir = scratch();
  const confine = join(dir, "confine");
  writeFileSync(confine, `#!/bin/sh\necho "$@" > ${JSON.stringify(join(dir, "ran"))}\n`, {
    mode: 0o755,
  });
  const swept = sweepUser(me, { places: [], proc, sysvipc: scratch(), tries: 1, confine });
  expect(readFileSync(join(dir, "ran"), "utf8")).toContain(`${process.execPath} -e`);
  // A process still there: nothing of the user's is handed on, and no System V removal is tried.
  expect(swept.left).toEqual([424242]);
});
