import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { RuntimeFiles } from "./kernel/apps/runtime.js";

test("a first read of the app's files that failed is made again by the next request", async () => {
  const directory = await mkdtemp(join(tmpdir(), "volvel-runtime-"));
  const away = `${directory}-away`;
  try {
    await writeFile(join(directory, "app.js"), "export {};\n");
    const files = new RuntimeFiles(directory);
    // The read fails once, as it does when the process holds too many open files.
    await rename(directory, away);
    await expect(files.files()).rejects.toThrow("ENOENT");
    await rename(away, directory);
    expect([...(await files.files()).keys()]).toEqual(["app.js"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(away, { recursive: true, force: true });
  }
});
