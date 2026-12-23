/** A baseline that a script records and git holds, written the way Biome formats it. */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** `value` as JSON in the format Biome wants for the file at `path`. Throws when Biome refuses. */
export function formatted(path, value) {
  const biome = join(ROOT, "node_modules/.bin/biome");
  const result = spawnSync(biome, ["format", `--stdin-file-path=${path}`], {
    cwd: ROOT,
    encoding: "utf8",
    input: JSON.stringify(value, null, 2),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`biome exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

/** Writes a baseline, so that recording it again changes only the lines of what changed. */
export const writeBaseline = (path, value) => writeFileSync(path, formatted(path, value));
