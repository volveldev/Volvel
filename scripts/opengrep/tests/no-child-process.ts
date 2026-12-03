// ruleid: no-child-process
import { spawn } from "node:child_process";
// ruleid: no-child-process
import * as processes from "child_process";
// ok: no-child-process
import { readFile } from "node:fs/promises";

export async function start() {
  // ruleid: no-child-process
  const { execFile } = await import("node:child_process");
  return [spawn, processes, execFile, readFile];
}
