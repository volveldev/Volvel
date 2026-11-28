import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { processesOf, sweepUser } from "./sweep.js";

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
