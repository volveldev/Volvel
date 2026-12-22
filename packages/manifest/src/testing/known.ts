import type { BundleManifest } from "../bundle.js";
import { FOLDER_KIND, MODEL_KIND } from "../files.js";

/** Whether any text in a value, its keys too, is one `holds` says yes to. */
const someText = (value: unknown, holds: (text: string) => boolean): boolean => {
  if (typeof value === "string") return holds(value);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([name, one]) => holds(name) || someText(one, holds));
};
const sqlOf = ({ kind, body }: BundleManifest): string[] =>
  kind === MODEL_KIND
    ? [body.sql, ...((body.tests ?? []) as { sql?: string }[]).map((one) => one.sql)].filter(
        (one) => typeof one === "string",
      )
    : [];

/**
 * The bugs the property tests found that are not fixed yet, each by its issue, and what a resource
 * looks like that shows it. The properties run without those resources (`sound`), and once more
 * with only them in a test that is skipped until its issue is closed. To fix one: take its line
 * out, and the skipped test with it.
 */
export const KNOWN: Record<number, (manifest: BundleManifest) => boolean> = {
  // A model's SQL that is not written as a block, and is then refused.
  987: ({ kind, body }) =>
    kind === MODEL_KIND && /\n[ \t]+$|[^\P{Cc}\t\n]/u.test(String(body.sql ?? "")),
  // A folder named `docs`.
  988: ({ kind, path }) => kind === FOLDER_KIND && path.startsWith("docs/"),
  // Text of only spaces and tabs, with a line break or as SQL.
  989: (manifest) =>
    someText(manifest, (text) => /^\s*$/.test(text) && /[ \t]/.test(text) && text.includes("\n")) ||
    sqlOf(manifest).some((sql) => sql.trim() === ""),
};

/** A resource that shows none of the bugs in `KNOWN`. */
export const sound = (manifest: BundleManifest): boolean =>
  !Object.values(KNOWN).some((shows) => shows(manifest));
