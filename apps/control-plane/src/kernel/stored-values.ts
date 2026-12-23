import { conflict } from "./errors.js";
import type { Kernel } from "./kernel.js";

/**
 * A stored value that something starts again from. One whose file is gone is refused, so that
 * nothing starts with an empty value in its place.
 */
export async function valueToStartFrom(
  kernel: Kernel,
  inline: unknown,
  ref: string | null,
  /** What is said when it is gone: what it was, and what to do. */
  gone: string,
): Promise<unknown> {
  if (ref === null) return inline ?? null;
  const content = await kernel.storage.find(ref);
  if (!content) throw conflict(gone);
  return JSON.parse(content.toString("utf8"));
}

/** What is sent in place of a large value. `missing`: its file is not in the file storage any more. */
interface StoredValue {
  stored: string;
  missing?: true;
}

const AT_ONCE = 8;

/**
 * Which of these files are not in the file storage any more. One that the storage gives no answer
 * for counts as there: a page is shown with what is known.
 */
export async function missingFrom(
  kernel: Kernel,
  refs: Iterable<string | null>,
): Promise<Set<string>> {
  const asked = [...new Set(refs)].filter((ref) => ref !== null);
  const missing = new Set<string>();
  for (let from = 0; from < asked.length; from += AT_ONCE) {
    await Promise.all(
      asked.slice(from, from + AT_ONCE).map(async (ref) => {
        if (!(await kernel.storage.has(ref).catch(() => true))) missing.add(ref);
      }),
    );
  }
  return missing;
}

/** Marks a value sent as the name of its file when that file is one of the missing. */
export function markMissing(value: unknown, missing: ReadonlySet<string>): unknown {
  const stored = (value as StoredValue | null)?.stored;
  return typeof stored === "string" &&
    missing.has(stored) &&
    Object.keys(value as object).length === 1
    ? ({ stored, missing: true } satisfies StoredValue)
    : value;
}
