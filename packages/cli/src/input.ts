import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { CliError } from "./errors.js";

/**
 * The input a run is given: JSON on the command line, or a file of it with @. One reader for a local
 * run and a remote one. `text` is the JSON as it was written: a long number in it is rounded once it
 * is read, and the instance can only say so of the number that it was sent.
 */
export async function inputOf(text: string | undefined): Promise<{ value: unknown; text: string }> {
  if (text === undefined) return { value: {}, text: "{}" };
  const raw = text.startsWith("@")
    ? await readFile(resolve(text.slice(1)), "utf8").catch(() => {
        throw new CliError(`There is no file at ${resolve(text.slice(1))}.`);
      })
    : text;
  try {
    return { value: JSON.parse(raw), text: raw };
  } catch {
    throw new CliError(
      `--input must be JSON, or @ and a file of JSON, for example --input '{"customer":"ada"}'`,
    );
  }
}
