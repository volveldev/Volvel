import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { readTokenFile, tokenFileAfterStart } from "./token.js";

test("a credential file gives its first line, and says what is wrong with one that does not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "worker-token-"));
  try {
    await writeFile(join(dir, "good"), "vxw_abc \nignored\n");
    expect(readTokenFile(join(dir, "good"))).toBe("vxw_abc");
    await writeFile(join(dir, "empty"), "\n");
    expect(() => readTokenFile(join(dir, "empty"))).toThrow(/is empty/);
    expect(() => readTokenFile(join(dir, "missing"))).toThrow(/cannot be read: ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("nothing the deploy folder gives a standalone worker puts its credential in the environment (HOST-27)", async () => {
  const folder = fileURLToPath(new URL("../../../deploy/worker/", import.meta.url));
  const files = await readdir(folder);
  expect(files).toContain("compose.yaml");
  for (const name of files) {
    const text = await readFile(join(folder, name), "utf8");
    expect(text, name).not.toMatch(/VOLVEL_WORKER_TOKEN/);
  }
});

test("a credential file the scripts' user can still read stops a worker started as root, and warns one that was not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "worker-token-"));
  try {
    const file = join(dir, "worker-token");
    await writeFile(file, "vxw_abc\n", { mode: 0o600 });
    // This process is the user scripts run as: it can read the file.
    expect(tokenFileAfterStart(file, true)).toEqual({
      refuse: true,
      message: expect.stringContaining(
        `The worker credential file ${file} can be read by the user`,
      ),
    });
    expect(tokenFileAfterStart(file, false)).toEqual({
      refuse: false,
      message: expect.stringContaining("--token-stdin"),
    });
    // A file that user cannot read is what a worker started as root leaves behind it.
    if (process.getuid?.() !== 0) {
      await chmod(file, 0o000);
      expect(tokenFileAfterStart(file, true)).toBeUndefined();
      expect(tokenFileAfterStart(file, false)).toBeUndefined();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the worker's own image starts as root to read its credential, and runs its scripts as a user that is not uid 1000", async () => {
  const dockerfile = await readFile(
    fileURLToPath(new URL("../../../Dockerfile", import.meta.url)),
    "utf8",
  );
  const stage = dockerfile
    .split(/^FROM /m)
    .find((part) => / AS worker\s*$/m.test(part.split("\n")[0] ?? ""));
  expect(stage).toBeDefined();
  expect(stage).not.toMatch(/^USER /m);
  expect(stage).toMatch(/usermod --uid 10001 --gid 10001 node/);
  const bin = await readFile(fileURLToPath(new URL("../src/bin.ts", import.meta.url)), "utf8");
  // It becomes that user before it checks the file, and before it runs anything.
  expect(bin.indexOf('process.setuid?.("node")')).toBeGreaterThan(-1);
  expect(bin.indexOf("tokenFileAfterStart(")).toBeGreaterThan(
    bin.indexOf('process.setuid?.("node")'),
  );
  expect(bin.indexOf("new Worker(")).toBeGreaterThan(bin.indexOf("tokenFileAfterStart("));
});
