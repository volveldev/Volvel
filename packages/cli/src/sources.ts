import { parseArgs } from "node:util";
import { type Io, loadSettings, locate, refusal, request } from "./cli.js";
import { CliError, Unfinished } from "./errors.js";
import { patientRequest } from "./patience.js";
import { bindSource, testSource, unbindSource } from "./source-bindings.js";

/**
 * `volvel sources`: the workspace's data sources and what was found in their tables, or one
 * source's schema as the instance last saw it, its history and its findings (decision 0026 §7).
 * `volvel sources read` asks a worker to read a source again, and waits as a deploy does. Nothing
 * here is in the repository: it is the instance's record of a database the tenant does not own.
 */

/** How long `sources read` waits for a worker, as a deploy waits. */
const READ_WAIT_MS = 30_000;

interface Change {
  said: string;
  weight: string;
}
interface Version {
  firstSeenAt: string;
  lastSeenAt: string;
  asked: string;
  gone: boolean;
  changes: Change[];
}
interface SchemaTable {
  name: string;
  gone: boolean;
  readAt: string;
  here: boolean;
  key: string | null;
  columns: { name: string; sourceType: string; type: string | null; nullable: boolean }[];
  /** About how many rows, at the last read: null when not counted, absent when the worker did not say (#672). */
  rows?: { estimate: number; exact: false } | null;
  changes?: { column: string; type: string; zone?: true } | null;
  suggestion?: { copy: "changed" | "whole"; reason: string };
  copiedBy: string[];
  versions: Version[];
  moreVersions: boolean;
}
interface Finding {
  extract: string;
  words: { text: string };
}
interface Schema {
  source: string;
  bound: boolean;
  readEveryHours: number;
  tables: SchemaTable[];
  findings: Finding[];
}

/** A moment, as the CLI says it: "2026-12-07 14:20 UTC". */
const when = (at: string) => `${at.slice(0, 16).replace("T", " ")} UTC`;

const ASKED: Record<string, string> = {
  deploy: "a deploy",
  run: "a run",
  schedule: "the schedule",
  person: "a person",
};

/** About how many rows a table held at its last read, as a sentence, or nothing when not said (#672). */
export function rowsWords(rows: SchemaTable["rows"]): string {
  if (rows === undefined) return "";
  if (rows === null) return " Rows not counted yet.";
  return ` About ${rows.estimate.toLocaleString("en-US")} ${rows.estimate === 1 ? "row" : "rows"}.`;
}

/** One source's schema, as `volvel sources <path>` prints it. */
export function schemaLines(schema: Schema, table?: string): string[] {
  const lines: string[] = [];
  lines.push(
    `${schema.source}${schema.bound ? "" : " (not set up in this workspace)"}: ${schema.tables.length} ${schema.tables.length === 1 ? "table" : "tables"} as workers last read ${schema.tables.length === 1 ? "it" : "them"}. The tables extracts copy are read every ${schema.readEveryHours} hours.`,
  );
  for (const finding of schema.findings) lines.push("", `! ${finding.words.text}`);
  for (const one of schema.tables) {
    lines.push("");
    const copied = one.copiedBy.length > 0 ? ` Copied by ${one.copiedBy.join(", ")}.` : "";
    lines.push(
      one.gone
        ? `${one.name}: gone at the read of ${when(one.readAt)}.${copied}`
        : `${one.name}: read ${when(one.readAt)}${one.here ? "" : " for another workspace"}.${rowsWords(one.rows)}${copied}`,
    );
    if (!one.gone && one.suggestion) {
      lines.push(
        `  Suggested copy: ${one.suggestion.copy === "changed" ? "only changed rows" : "the whole table"}. ${one.suggestion.reason}`,
      );
    }
    if (table !== undefined || schema.tables.length === 1) {
      for (const column of one.columns) {
        lines.push(
          `  ${column.name.padEnd(24)} ${column.sourceType.padEnd(28)} ${column.type ?? "left out"}${column.nullable ? "" : ", not empty"}${column.name === one.key ? ", key" : ""}`,
        );
      }
    }
    for (const version of one.versions) {
      const said = version.changes.map((change) => change.said).join(" ");
      lines.push(
        `  ${when(version.firstSeenAt)}, by ${ASKED[version.asked] ?? version.asked}: ${said}`,
      );
    }
    if (one.moreVersions) {
      lines.push(`  Older versions: volvel sources ${schema.source} --table ${one.name}`);
    }
  }
  return lines;
}

export async function sources(args: string[], io: Io): Promise<number> {
  if (args[0] === "read") return readAgain(args.slice(1), io);
  if (args[0] === "bind") return bindSource(args.slice(1), io);
  if (args[0] === "test") return testSource(args.slice(1), io);
  if (args[0] === "unbind") return unbindSource(args.slice(1), io);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tenant: { type: "string" },
      workspace: { type: "string" },
      table: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const [path, ...extra] = positionals;
  if (extra.length > 0) throw new CliError("Name one data source: volvel sources <path>.");
  if (values.table !== undefined && path === undefined) {
    throw new CliError("--table needs the data source: volvel sources <path> --table <name>.");
  }
  const settings = await loadSettings(io.env);
  const { base } = await locate(settings, values.tenant, values.workspace);
  if (path === undefined) {
    const listed = await request(settings.url, `${base}/data-source-schemas`, settings.token);
    if (listed.status !== 200) throw refusal(listed, "list the data sources");
    const items = listed.body.items as {
      path: string;
      bound: boolean;
      tables: number;
      readAt: string | null;
      findings: number;
    }[];
    if (values.json) {
      io.out(JSON.stringify(items));
      return 0;
    }
    if (items.length === 0) {
      io.out("This workspace has no data sources.");
      return 0;
    }
    for (const item of items) {
      io.out(
        `${item.path.padEnd(28)} ${!item.bound ? "not set up" : item.readAt === null ? "never read" : `${item.tables} ${item.tables === 1 ? "table" : "tables"}, read ${when(item.readAt)}`}${item.findings > 0 ? `; ${item.findings} ${item.findings === 1 ? "change breaks" : "changes break"} an extract` : ""}`,
      );
    }
    return 0;
  }
  const query = values.table !== undefined ? `?table=${encodeURIComponent(values.table)}` : "";
  const found = await request(
    settings.url,
    `${base}/data-source-schemas/${path}${query}`,
    settings.token,
  );
  if (found.status !== 200) throw refusal(found, `read the schema of ${path}`);
  const schema = found.body as Schema;
  if (values.json) {
    io.out(JSON.stringify(schema));
    return 0;
  }
  if (values.table !== undefined && schema.tables.length === 0) {
    throw new CliError(`No worker has read a table "${values.table}" of ${path} here.`);
  }
  for (const line of schemaLines(schema, values.table)) io.out(line);
  return 0;
}

/** `volvel sources read <path> [--table <name>]`: asks a worker to read it again, and waits. */
async function readAgain(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tenant: { type: "string" },
      workspace: { type: "string" },
      table: { type: "string" },
    },
  });
  const [path, ...extra] = positionals;
  if (!path || extra.length > 0) {
    throw new CliError("Name the data source: volvel sources read <path> [--table <name>].");
  }
  const settings = await loadSettings(io.env);
  const { base } = await locate(settings, values.tenant, values.workspace);
  const later = `The read stays asked for 10 minutes. To see what it found: volvel sources ${path} --tenant ${values.tenant} --workspace ${values.workspace}`;
  const asked = await request(settings.url, `${base}/data-source-reads/${path}`, settings.token, {
    method: "POST",
    look: "To ask again does no harm: run the command again.",
    body: values.table !== undefined ? { table: values.table } : {},
  });
  if (asked.status !== 202) throw refusal(asked, `ask a worker to read ${path}`);
  const since = Date.now();
  io.out(
    `Asked a worker to read ${values.table !== undefined ? `${path}.${values.table}` : `the tables of ${path}`}. Waiting up to ${READ_WAIT_MS / 1000} seconds.`,
  );
  const query = values.table !== undefined ? `?table=${encodeURIComponent(values.table)}` : "";
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const look = patientRequest(settings, io, {
    gaveUp: (happened, long) =>
      new Unfinished(`${happened} for ${long}, so this command stopped waiting. ${later}`),
  });
  // Counted in looks a second apart, so that time without an answer is not a worker's silence.
  for (let looks = 1; ; looks++) {
    await sleep(1000);
    const reading = await look(`${base}/data-source-reads/${path}`);
    const state = reading.body?.reading as
      | { status: string; error: string | null }
      | null
      | undefined;
    if (state?.status === "failed") throw new CliError(state.error ?? "The read failed.");
    const found = await look(`${base}/data-source-schemas/${path}${query}`);
    if (found.status !== 200) {
      throw new Unfinished(`${refusal(found, `read the schema of ${path}`).message}\n${later}`);
    }
    const schema = found.body as Schema;
    const fresh = schema.tables.some((one) => Date.parse(one.readAt) >= since - 1000);
    const going = state?.status === "queued" || state?.status === "running";
    if (fresh && !going) {
      for (const line of schemaLines(schema, values.table)) io.out(line);
      return 0;
    }
    if (looks * 1000 >= READ_WAIT_MS) {
      throw new Unfinished(`No worker answered in ${READ_WAIT_MS / 1000} seconds. ${later}`);
    }
  }
}
