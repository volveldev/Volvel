import { createReadStream, createWriteStream } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { basename, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { passphraseHeaders } from "@volvel/manifest";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import type { ApiReply, Io, RequestOptions, Settings } from "./cli.js";
import { CliError } from "./errors.js";
import { isProxys, patiently, patientRequest } from "./patience.js";

/** How many times an export that is told to wait is asked for again before the command gives up. */
export const EXPORT_TRIES = 10;
/** Used when the instance says to wait and does not say how long. */
const WAIT_SECONDS = 30;
/** The tar archive ends with two empty blocks. */
const TAR_END = 1024;

interface Api {
  failure: (response: Response, doing: string) => Promise<CliError>;
  refusal: (reply: ApiReply, doing: string) => CliError;
  findTenant: (settings: Settings, slug: string) => Promise<{ id: string; slug: string }>;
  request: (url: string, path: string, token?: string, send?: RequestOptions) => Promise<ApiReply>;
}

/** The passphrase for an export file. Kept out of the command line, where it would be visible to others. */
export function passphrase(io: Io): string {
  const value = io.env.VOLVEL_EXPORT_PASSPHRASE;
  if (!value) {
    throw new CliError(
      "Set VOLVEL_EXPORT_PASSPHRASE to the passphrase for the export file. The passphrase protects the tenant's secrets. Make it long, and pass it on separately from the file.",
    );
  }
  return value;
}

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const duration = (seconds: number) =>
  seconds < 60
    ? `${Math.round(seconds)} s`
    : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;

/** Counts the bytes that pass, and says so once a second where there is a terminal. */
/**
 * Sends a stream as a request's body with node:http, and answers a fetch Response. Not fetch:
 * Node's fetch keeps every byte of a streamed body it has sent until the request ends, so a file
 * of several gigabytes took as much memory as its size and the process was killed (issue #34).
 * Here the file is read only as fast as the connection takes it, and nothing sent is kept.
 */
export function sendStream(
  url: string,
  headers: Record<string, string>,
  body: Readable,
): Promise<Response> {
  const target = new URL(url);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((done, fail) => {
    const req = send(target, { method: "POST", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => {
        const answer = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (value !== undefined)
            answer.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const status = res.statusCode ?? 0;
        // A 204 or 304 carries no body, and a Response refuses one.
        const content = status === 204 || status === 304 ? null : Buffer.concat(chunks);
        done(new Response(content, { status, headers: answer }));
      });
    });
    req.on("error", fail);
    pipeline(body, req).catch((error: Error) => {
      req.destroy(error);
      fail(error);
    });
  });
}

function counting(io: Io, verb: string, total?: number) {
  const started = Date.now();
  let bytes = 0;
  let shown = 0;
  const show = () => {
    const seconds = Math.max(1, (Date.now() - started) / 1000);
    const of = total ? ` of ${megabytes(total)}` : "";
    io.progress?.(
      `${verb} ${megabytes(bytes)}${of}, ${megabytes(bytes / seconds)}/s, ${duration(seconds)}`,
    );
  };
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (Date.now() - shown >= 1000) {
        shown = Date.now();
        show();
      }
      done(null, chunk);
    },
  });
  return {
    stream,
    bytes: () => bytes,
    seconds: () => (Date.now() - started) / 1000,
    done: () => io.progress?.(""),
  };
}

/** What the instance says its export limits are, from the header it sends with an export. */
export function limitsOf(
  response: Response,
): { maxMinutes: number; stallSeconds: number } | undefined {
  const text = response.headers.get("x-export-limits");
  const maxMinutes = /max-minutes=(\d+)/.exec(text ?? "")?.[1];
  const stallSeconds = /stall-seconds=(\d+)/.exec(text ?? "")?.[1];
  return maxMinutes && stallSeconds
    ? { maxMinutes: Number(maxMinutes), stallSeconds: Number(stallSeconds) }
    : undefined;
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Why an export that was being written stopped, as far as the command can tell. */
export function endedBecause(
  reason: string,
  limits: ReturnType<typeof limitsOf>,
  seconds: number,
  bytes: number,
): CliError {
  const where = `after ${megabytes(bytes)} and ${duration(seconds)}`;
  if (limits && limits.maxMinutes > 0 && seconds >= limits.maxMinutes * 60 - 15) {
    return new CliError(
      `The export was ended ${where}: one export may take ${limits.maxMinutes} minutes on this instance (its setting EXPORT_MAX_MINUTES). Ask whoever runs the instance to raise it, or to set it to 0 for no limit. The partial file was removed.`,
    );
  }
  const stall = limits
    ? ` An export is also ended when its reader takes nothing for ${limits.stallSeconds} seconds (EXPORT_STALL_SECONDS): check that the disk was not full or stuck.`
    : "";
  return new CliError(
    `The export stopped ${where}: ${reason}. It was not ended by the time limit.${stall} The tenant's audit log says why when the instance ended it for another reason, such as a table that changed while the export was made. The partial file was removed. Nothing is resumed: run it again.`,
  );
}

/** Whether the file ends as a complete archive does: with its two empty blocks. */
async function endsWholly(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    if (size < TAR_END) return false;
    const end = Buffer.alloc(TAR_END);
    await file.read(end, 0, TAR_END, size - TAR_END);
    return end.every((byte) => byte === 0);
  } finally {
    await file.close();
  }
}

export async function tenantExport(
  args: string[],
  io: Io,
  settings: Settings,
  api: Api,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tenant: { type: "string" as const },
      out: { type: "string" as const },
      history: { type: "boolean" as const },
    },
  });
  const slug = values.tenant ?? positionals[0];
  if (!slug || !values.out) {
    throw new CliError("This needs --tenant <slug> and --out <file>.");
  }
  const secret = passphrase(io);
  const base = `${trimTrailingSlashes(settings.url)}/api/v1`;
  const found = await api.findTenant(settings, slug);
  /**
   * Asks for the export. To ask twice is safe: it changes nothing, and the instance ends an export
   * that nobody reads. So no answer, or a proxy's in place of the instance's, is asked again.
   */
  const ask = () =>
    patiently<Response>(
      io,
      {
        gaveUp: (happened, long) =>
          new CliError(
            `${happened} for ${long}. Nothing was exported. Run the command again when the instance answers.`,
          ),
      },
      async () => {
        const reply = await fetch(`${base}/tenants/${found.id}/exports`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${settings.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ passphrase: secret, history: values.history ?? false }),
        }).catch(() => undefined);
        if (!reply) return { happened: `Could not reach ${settings.url}` };
        if (reply.status < 500) return { answer: reply };
        const text = await reply.text().catch(() => "");
        const said = parsed(text);
        return isProxys(reply.status, said)
          ? { happened: `${settings.url} answered ${reply.status}` }
          : { answer: new Response(text, { status: reply.status, headers: reply.headers }) };
      },
    );
  const pause = io.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  let response: Response | undefined;
  for (let attempt = 1; attempt <= EXPORT_TRIES; attempt++) {
    response = await ask();
    if (response.status !== 429) break;
    const detail = ((await response.json().catch(() => null)) as { detail?: string } | null)
      ?.detail;
    if (attempt === EXPORT_TRIES) {
      throw new CliError(
        `Could not export ${slug}. The instance still answered "${detail ?? "try again later"}" after ${EXPORT_TRIES} tries. Try again later, or ask whoever runs the instance to raise EXPORTS_AT_ONCE or EXPORTS_PER_TENANT.`,
      );
    }
    const seconds = Number(response.headers.get("retry-after")) || WAIT_SECONDS;
    io.err(
      `${detail ?? "The instance is busy with other exports."} Waiting ${seconds} s (try ${attempt} of ${EXPORT_TRIES}).`,
    );
    await pause(seconds * 1000);
  }
  if (!response || !response.ok || !response.body) {
    throw await api.failure(response as Response, `export ${slug}`);
  }

  const file = resolve(values.out);
  // The archive is written beside its final name and moved there when it is whole, so that
  // a file that was cut short is never taken for an export.
  const partial = `${file}.part`;
  const limits = limitsOf(response);
  const counted = counting(io, "Writing");
  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      counted.stream,
      createWriteStream(partial, { mode: 0o600 }),
    );
  } catch (error) {
    counted.done();
    await rm(partial, { force: true });
    const cause = (error as { cause?: Error }).cause;
    throw endedBecause(
      cause?.message ?? (error as Error).message,
      limits,
      counted.seconds(),
      counted.bytes(),
    );
  }
  counted.done();
  if (!(await endsWholly(partial))) {
    await rm(partial, { force: true });
    throw endedBecause(
      "the archive does not end as a whole one does",
      limits,
      counted.seconds(),
      counted.bytes(),
    );
  }
  await rename(partial, file);
  const { size } = await stat(file);
  io.out(
    `Exported ${slug} to ${file} (${megabytes(size)}, ${megabytes(size / Math.max(1, counted.seconds()))}/s).`,
  );
  io.out(
    values.history
      ? "It includes run, flow and event history."
      : "Run, flow and event history is not in it. Add --history to include it.",
  );
  io.out(
    "API keys and worker credentials are never exported. Make new ones where the tenant goes.",
  );
  io.out(
    "The passphrase protects the tenant's secrets in the file. Anyone who has the file can read its rows, files and history.",
  );
  io.out(
    "If a script or flow returned a secret, passed it between steps or wrote it into a file, the export holds it in plain text. Volvel masks secrets where it shows them, but not in the export.",
  );
  io.out("Keep the file somewhere safe.");
}

interface Inspection {
  problem: string | null;
  tenant: { id: string; slug: string; name: string } | null;
  exportedAt: string | null;
  coreVersion: string | null;
  levelMatches: boolean;
  history: boolean;
  workspaces: { name: string; type: string }[];
  rows: number;
  members: number;
  /** How many accounts the import would create here. Absent from an older instance. */
  accountsToCreate?: number;
  pendingRuns: number;
  notCarried: string[];
  passphraseOk: boolean | null;
  authenticated: boolean | null;
  tenantPresent: boolean;
  slugTaken: boolean;
}
interface Staged {
  id: string;
  sizeBytes: number;
  inspection: Inspection;
}

/** The sentence that says an export cannot come in here, or undefined when it can. */
function whyNot(inspection: Inspection, slug: string | undefined): string | undefined {
  if (inspection.problem) return inspection.problem;
  if (inspection.passphraseOk === false) return "The passphrase does not open this export.";
  // Asked with a passphrase each time, so only an instance that cannot read it answers null.
  if (inspection.passphraseOk === null)
    return "This instance is older than version 0.15.0 and cannot read this passphrase: it has a space at one end, or characters that are not Western European. Upgrade the instance, then import again.";
  if (inspection.authenticated === false)
    return "The export's list of contents is not signed under its key.";
  if (!inspection.levelMatches)
    return "The instance this export came from is at another database level than this one. Bring both to the same version, then export again.";
  if (inspection.tenantPresent) return "This tenant is already on this instance.";
  if (inspection.slugTaken) {
    return `The name "${slug ?? inspection.tenant?.slug}" is taken here. Choose another with --slug.`;
  }
  return undefined;
}

export async function tenantImport(
  args: string[],
  io: Io,
  settings: Settings,
  api: Api,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      slug: { type: "string" as const },
      location: { type: "string" as const },
      yes: { type: "boolean" as const },
      "keep-sign-ins": { type: "boolean" as const },
    },
  });
  const [path] = positionals;
  if (!path) throw new CliError("This needs the export file: volvel tenant import <file>");
  const secret = passphrase(io);
  const file = resolve(path);
  const { size } = await stat(file).catch(() => {
    throw new CliError(`There is no file at ${file}.`);
  });
  const base = `${trimTrailingSlashes(settings.url)}/api/v1`;
  const headers = { authorization: `Bearer ${settings.token}` };
  // Asked first, because a key that is refused while a file is being sent cannot be told apart from a broken connection.
  const me = await api.request(settings.url, "/me", settings.token);
  if (me.status !== 200) throw api.refusal(me, "import the tenant");

  // The file goes up as a stream, from disk, to be kept and looked at before anything is written.
  const counted = counting(io, "Sending", size);
  const reading = createReadStream(file);
  reading.on("error", (error) => counted.stream.destroy(error));
  reading.pipe(counted.stream);
  const sent = await sendStream(
    `${base}/instance/tenant-imports/staged?name=${encodeURIComponent(basename(file))}`,
    {
      ...headers,
      "content-type": "application/x-tar",
      "content-length": String(size),
      ...passphraseHeaders(secret),
    },
    counted.stream,
  ).catch((error: Error) => {
    counted.done();
    throw new CliError(
      `The file could not be sent to ${settings.url}. ${(error.cause as Error | undefined)?.message ?? error.message}. Nothing was imported. Run the command again.`,
    );
  });
  counted.done();
  if (!sent.ok) throw await api.failure(sent, "import the tenant");
  let staged = (await sent.json()) as Staged;
  const discard = () =>
    fetch(`${base}/instance/tenant-imports/staged/${staged.id}`, {
      method: "DELETE",
      headers,
    }).catch(() => undefined);

  if (values.slug) {
    // A name of its own is tried against what is here before anything is asked.
    const look = patientRequest(settings, io, {
      gaveUp: (happened, long) =>
        new CliError(`${happened} for ${long}. Nothing was imported. Run the command again.`),
    });
    const again = await look(
      `/instance/tenant-imports/staged/${staged.id}?slug=${encodeURIComponent(values.slug)}`,
      { headers: passphraseHeaders(secret), hurry: false },
    );
    if (again.status !== 200) throw api.refusal(again, "look at the export again");
    staged = again.body as Staged;
  }
  const seen = staged.inspection;
  const refused = whyNot(seen, values.slug);
  if (refused) {
    await discard();
    throw new CliError(`Could not import the tenant. ${refused} Nothing was imported.`);
  }

  io.out(
    `${basename(file)} holds ${seen.tenant?.name} (${seen.tenant?.slug}), exported ${seen.exportedAt} by core ${seen.coreVersion}.`,
  );
  io.out(
    `${seen.rows} rows, ${seen.members} members, ${seen.workspaces.length} workspaces (${seen.workspaces.map((one) => `${one.name}, ${one.type}`).join("; ")}). ${seen.history ? "It includes run, flow and event history." : "It has no run, flow or event history."}`,
  );
  if (seen.pendingRuns > 0) {
    io.out(`${seen.pendingRuns} runs were unfinished in it and will be recorded as canceled.`);
  }
  io.out(`It comes in as "${values.slug ?? seen.tenant?.slug}".`);
  const accounts = seen.accountsToCreate ?? 0;
  if (accounts > 0) {
    const many = `${accounts} ${accounts === 1 ? "account" : "accounts"}`;
    io.out(
      values["keep-sign-ins"]
        ? `${many} will be created here with the password the export holds. Use this only for your own tenant, moved between your own instances: whoever made the export knows those passwords.`
        : `${many} will be created here. ${accounts === 1 ? "It has" : "They have"} no password: each person sets one with a member password link. To keep the passwords the export holds, for your own tenant moved between your own instances, run it again with --keep-sign-ins.`,
    );
  }

  if (!values.yes) {
    if (!io.confirm) {
      await discard();
      throw new CliError(
        "Nothing was imported. Run it again with --yes to import it where nobody can be asked.",
      );
    }
    if (!(await io.confirm(`Import ${seen.tenant?.slug} into ${settings.url}?`))) {
      await discard();
      io.out("Nothing was imported.");
      return;
    }
  }

  const query = new URLSearchParams();
  if (values.slug) query.set("slug", values.slug);
  if (values.location) query.set("dataLocation", values.location);
  if (values["keep-sign-ins"]) query.set("keepSignIns", "true");
  io.out(
    "Importing. This can take a long time for a large tenant; the instance answers when it is done.",
  );
  const response = await api.request(
    settings.url,
    `/instance/tenant-imports/staged/${staged.id}/import?${query}`,
    settings.token,
    {
      method: "POST",
      headers: passphraseHeaders(secret),
      look: "The import can still go on, and it is all or nothing: when the tenant is under All tenants in the console, it is done. Look there before you import it again.",
    },
  );
  if (response.status >= 300) throw api.refusal(response, "import the tenant");
  const report = response.body as {
    tenant: { slug: string; dataLocation: string | null };
    counts: Record<string, number>;
    objects: number;
    members: { created: number; linked: number; withPassword?: number; withoutPassword?: number };
    pausedWorkspaces: number;
    /** An older instance does not say which models wait. */
    heldModels?: { workspace: string; model: string }[];
    /** An older instance does not count pipeline runs. */
    cancelled: { runs: number; flowRuns: number; pipelineRuns?: number };
    notCarried: string[];
    leftOut?: { note: string } | null;
  };
  const rows = Object.values(report.counts).reduce((a, b) => a + b, 0);
  io.out(
    `Imported ${report.tenant.slug}: ${rows} rows, ${report.objects} stored objects, ` +
      `${report.members.created} members created and ${report.members.linked} linked to accounts already here.`,
  );
  if (report.members.withoutPassword) {
    io.out(
      `${report.members.withoutPassword} of the accounts created have no password. Make each person a member password link (on the Members screen, or by the API) so that they can set one.`,
    );
  }
  if (report.leftOut) io.out(report.leftOut.note);
  io.out(
    report.tenant.dataLocation
      ? `Its custom tables are in the database location "${report.tenant.dataLocation}".`
      : "Its custom tables are in Volvel's own database.",
  );
  io.out(
    `All ${report.pausedWorkspaces} workspaces arrived with their triggers paused. Resume each one when the instance it came from has stopped.`,
  );
  if (report.heldModels?.length) {
    io.out(
      "These models do not start by themselves for the rows that came with the copy, because Volvel does not know if they had read them. Look at the rows of their tables. If rows are missing, run a full refresh of the model:",
    );
    for (const one of report.heldModels) io.out(`  ${one.workspace}: ${one.model}`);
  }
  const { runs, flowRuns, pipelineRuns = 0 } = report.cancelled;
  if (runs + flowRuns + pipelineRuns > 0) {
    io.out(
      `Not finished in the export, and recorded here as canceled: runs ${runs}, flow runs ${flowRuns}, pipeline runs ${pipelineRuns}.`,
    );
  }
  for (const line of report.notCarried) io.out(`Not carried: ${line}`);
}
