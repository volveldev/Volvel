import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "@volvel/db";
import { frontmatterOf } from "@volvel/docs-engine";
import {
  keyOf,
  parseResourceFiles,
  platformKinds,
  RESOURCE_FOLDER,
  type ResourceFile,
  renderResourceFiles,
} from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { startBackground } from "./kernel/execution/background.js";
import { type Client, putSeen, type TestApp, tenantWith } from "./testing.js";

/**
 * One check that a resource made in the console and the same resource made in the repository are
 * the same, and behave the same (#660). It needs no expected values: it makes the resources both
 * ways, and compares what comes out.
 *
 *     const both = await startBothWays(t, run);            // `run` is the CLI's
 *     await both.sameBothWays({ resources, files }, async (side) => ({
 *       run: (await side.api.post(`${side.ws}/runs`, { script: "greet" })).body,
 *     }));
 *
 * `sameBothWays` makes two dev workspaces. In the one, each resource is saved as a draft, and the
 * drafts are deployed, as the console does. In the other, `volvel deploy` deploys a repository
 * that holds the resources as files: `files`, as a person writes them, or else the files a pull
 * would write. Then it compares:
 *
 *  1. the definitions: every resource as it is stored, and all that the platform keeps of it
 *     (its triggers, tables, columns, bindings);
 *  2. the files: `volvel pull` of the console's workspace must read back as the repository's own
 *     files do, and a deploy of what was pulled must change nothing;
 *  3. what `exercise` gives for each workspace, and what it left in the audit log.
 *
 * The first difference is said by its path, with both values:
 *
 *     resources["orders/approve"].body.nodes.charge.retries.limit
 *       console:    2
 *       repository: (nothing)
 *
 * What differs from one workspace to the next in any case (IDs, moments, how long something took,
 * the workspace's own names, who owns a resource) is taken out by `normalise`, and only there. A
 * new exercise that meets another such value teaches it to `normalise`, not to its own test.
 */

/** A resource as a person makes it. */
export interface Made {
  kind: string;
  path: string;
  title?: string;
  /** Left out, the newest version of the kind. */
  schemaVersion?: number;
  body: Record<string, unknown>;
  /** In a second edition: the path that it had in the first, when it is renamed. */
  was?: string;
}

/** The resources at one time, and the repository's files that say them. */
export interface Edition {
  resources: readonly Made[];
  /** By path under `platform/`, as a person writes them. Left out, those a pull would write. */
  files?: Record<string, string>;
}

export type Way = "console" | "repository";

/** One of the two workspaces, as an exercise is given it. */
export interface Side {
  way: Way;
  /** The workspace's address in the API, such as `/tenants/…/workspaces/…`. */
  ws: string;
  tenant: string;
  workspace: string;
  slug: string;
  /** A tenant admin, signed in. */
  api: Client;
  /** Asks until `done` says so, and gives the last answer. */
  until(url: string, done: (body: Answer) => boolean): Promise<Answer>;
}

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Answer = any;

/** The CLI's `run`. It is given, because the control plane does not import the CLI. */
export type RunCli = (
  args: string[],
  io: { out(line: string): void; err(line: string): void; env: Record<string, string> },
) => Promise<number>;

// ---------------------------------------------------------------------------------------------
// The normaliser

/** What tells one workspace from the other. */
export interface Names {
  /** The workspace's ID. */
  workspace: string;
  slug: string;
  /** When the check began: a moment from then on is one of the check's own. */
  since: number;
}

/**
 * Fields that say who made a resource, where it is kept, how long something took, or which bytes
 * were stored: they differ between two workspaces whatever the resource is. A resource's `body` is
 * never looked at by name: what its author wrote is compared whole.
 */
const OWN_FIELDS = new Set([
  "ownership",
  "keptIn",
  "basis_hash",
  "durationMs",
  "waitMs",
  "digest",
  "bundleVersion",
  "traceId",
  "token_encrypted",
  "token_hash",
  "requestId",
  "cursor",
  "nextCursor",
]);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;
/** An ID in the name of a table that rows land in on their way. */
const LANDING = /(?<=\bs_)[0-9a-f]{12}7[0-9a-f]{19}\b/g;
/** What the address of a webhook or a form ends with. */
const TOKEN = /\bvx[fh]_[\w-]{20,}/g;
const MOMENT = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)/g;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * A value with what is a workspace's own taken out, so that two workspaces with nothing different
 * give equal values.
 *
 *  - An ID, or a token in an address, is written as its place in the order IDs are met: `<id 1>`. So two IDs that are one ID
 *    in the one workspace must be one in the other.
 *  - A moment since the check began is `<now>`. One to come is `<in 60 min>`, to the nearest five
 *    minutes. An older one is what somebody wrote, and one to come on the whole minute is a
 *    schedule's: they stay.
 *  - The workspace's ID, also as its schemas have it, and its slug are `<workspace>`.
 *  - The fields of `OWN_FIELDS` are left out, but not in a resource's `body`.
 */
export function normalise(value: unknown, names: Names): unknown {
  const ids = new Map<string, string>();
  // As the names of its schemas have it: `ws_…` holds its tables, and `q_…` is what a query reads.
  const bare = names.workspace.replaceAll("-", "");
  const slug = new RegExp(`(?<![a-z0-9-])${names.slug}(?![a-z0-9-])`, "g");
  // A database's clock and this process's may be a little apart.
  const from = names.since - 5000;
  const numbered = (id: string) => {
    const known = ids.get(id) ?? `<id ${ids.size + 1}>`;
    ids.set(id, known);
    return known;
  };
  const text = (one: string) =>
    one
      .replaceAll(bare, "<workspace>")
      .replaceAll(names.workspace, "<workspace>")
      .replace(slug, "<workspace>")
      .replace(UUID, numbered)
      .replace(LANDING, numbered)
      .replace(TOKEN, numbered)
      .replace(MOMENT, (moment) => {
        const at = Date.parse(moment.replace(" ", "T"));
        if (at < from) return moment;
        if (at > Date.now() + 5000 && at % 60_000 === 0) return moment;
        const minutes = Math.round((at - Date.now()) / 300_000) * 5;
        return minutes > 0 ? `<in ${minutes} min>` : "<now>";
      });
  const walk = (one: unknown, written: boolean): unknown => {
    if (typeof one === "string") return text(one);
    if (one instanceof Date) return text(one.toISOString());
    if (Array.isArray(one)) return one.map((item) => walk(item, written));
    if (!isObject(one)) return one;
    // By name, so that IDs are met in the same order whatever order the fields came in.
    return Object.fromEntries(
      Object.keys(one)
        .sort()
        .filter((name) => written || !OWN_FIELDS.has(name))
        .map((name) => [text(name), walk(one[name], written || name === "body")]),
    );
  };
  return walk(value, false);
}

// ---------------------------------------------------------------------------------------------
// What differs

export interface Difference {
  path: string;
  console: unknown;
  repository: unknown;
}

const step = (path: string, name: string) =>
  /^[A-Za-z_][\w]*$/.test(name)
    ? path === ""
      ? name
      : `${path}.${name}`
    : `${path}[${JSON.stringify(name)}]`;

/** Each place where two values differ, in order, the deepest that says it: `rows[4].total`. */
export function differences(one: unknown, other: unknown, path = ""): Difference[] {
  if (Array.isArray(one) && Array.isArray(other)) {
    return Array.from({ length: Math.max(one.length, other.length) }, (_, at) =>
      differences(one[at], other[at], `${path}[${at}]`),
    ).flat();
  }
  if (isObject(one) && isObject(other)) {
    const names = [...new Set([...Object.keys(one), ...Object.keys(other)])].sort();
    return names.flatMap((name) => {
      const at = step(path, name);
      const own = (of: Record<string, unknown>) => (Object.hasOwn(of, name) ? of[name] : undefined);
      return differences(own(one), own(other), at);
    });
  }
  return Object.is(one, other) ? [] : [{ path, console: one, repository: other }];
}

const MOST_SAID = 8;
const said = (value: unknown) => {
  const text = value === undefined ? "(nothing)" : JSON.stringify(value);
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
};

/** The first place where the two differ and those after it, in words. None when they are the same. */
function whatDiffers(what: string, one: unknown, other: unknown): string | undefined {
  const found = differences(one, other);
  if (found.length === 0) return undefined;
  const lines = found
    .slice(0, MOST_SAID)
    .map(
      ({ path, console, repository }) =>
        `  ${path}\n    console:    ${said(console)}\n    repository: ${said(repository)}`,
    );
  if (found.length > MOST_SAID) lines.push(`  and ${found.length - MOST_SAID} more`);
  return `${what} made in the console and in the repository differ:\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------------------------
// The two ways

/** The SDK as this package has it, from `src` and from `dist`. */
const SDK = fileURLToPath(new URL("../node_modules/@volvel/sdk", import.meta.url));

const newest = (kind: string): number =>
  Math.max(...platformKinds.filter((one) => one.kind === kind).map((one) => one.schemaVersion));

const manifestOf = ({ kind, path, title, schemaVersion, body, was }: Made) => ({
  kind,
  path,
  ...(was === undefined ? {} : { key: was }),
  schemaVersion: schemaVersion ?? newest(kind),
  ...titleOf(kind, title, body),
  ownership: "ui" as const,
  body,
});
/** A page's title is the one its text says: the page editor sends it along. */
function titleOf(kind: string, title: string | undefined, body: Record<string, unknown>) {
  const said = kind === "doc" ? frontmatterOf(String(body.source))?.title : undefined;
  const named = typeof said === "string" && said !== "" ? said : title;
  return named === undefined ? {} : { title: named };
}

/** A resource that one of the ways did not take. */
class Refused extends Error {}
const refusalOf = (error: unknown): Refused => {
  if (error instanceof Refused) return error;
  throw error;
};

/** Waits for both, also when one fails: nothing of a use is left running for the next. */
async function bothOf<T>(one: Promise<T>, other: Promise<T>): Promise<[T, T]> {
  await Promise.allSettled([one, other]);
  return Promise.all([one, other]);
}

/** The files a pull would write for these resources. */
export const filesOf = (resources: readonly Made[]): ResourceFile[] =>
  renderResourceFiles(resources.map(manifestOf), platformKinds);

/**
 * What a deploy is written down in, who asked for what, what a worker was asked to read of a draft,
 * and how many requests were made: each way has its own. The bodies are compared as `resources`.
 */
const NOT_COMPARED =
  /^(bundle|deployment|event|task|figure|resource|resource_draft.*|audit_entry.*)$/;

/** Every resource as it is stored. */
async function definitionsOf(t: TestApp, workspace: string) {
  const rows = await t.db
    .selectFrom("resource")
    .select(["key", "path", "kind", "schema_version", "title", "meta", "body", "ownership"])
    .where("workspace_id", "=", workspace)
    .where("path", "not like", "core/%")
    .orderBy("path")
    .execute();
  return Object.fromEntries(rows.map(({ path, ...row }) => [path, row]));
}

/** The tables that keep something of a workspace, and are compared. */
async function comparedTables(t: TestApp): Promise<string[]> {
  const tables = await sql<{ name: string }>`
    select c.table_name as name from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = 'public' and c.column_name = 'workspace_id' and t.table_type = 'BASE TABLE'
    order by 1
  `.execute(t.db);
  return tables.rows.map(({ name }) => name).filter((name) => !NOT_COMPARED.test(name));
}

/** Every row that the platform keeps of the workspace in these tables. */
async function keptOf(t: TestApp, workspace: string, tables: readonly string[]) {
  const paths = await t.db
    .selectFrom("resource")
    .select(["id", "path"])
    .where("workspace_id", "=", workspace)
    .execute();
  const kept: Record<string, unknown[]> = {};
  for (const name of tables) {
    const found = await sql<{ row: Record<string, unknown> }>`
      select to_jsonb(r.*) as row from ${sql.table(name)} r where workspace_id = ${workspace}
    `.execute(t.db);
    if (found.rows.length === 0) continue;
    // A row that names a resource says its path, and rows are put in an order that no ID decides.
    const named = found.rows.map(({ row }) =>
      paths.reduce((text, { id, path }) => text.replaceAll(id, `<${path}>`), JSON.stringify(row)),
    );
    const order = (text: string) => text.replace(UUID, "").replace(MOMENT, "");
    kept[name] = named
      .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
      .map((text) => JSON.parse(text));
  }
  return kept;
}

/** The actions in a workspace's audit log since a moment, oldest first. */
async function auditedSince(t: TestApp, workspace: string, after: string | undefined) {
  let found = t.db
    .selectFrom("audit_entry")
    .select(["id", "action", "target_type", "details"])
    .where("workspace_id", "=", workspace)
    .orderBy("id");
  if (after !== undefined) found = found.where("id", ">", after);
  return found.execute();
}

async function filesIn(folder: string, at = folder): Promise<ResourceFile[]> {
  const entries = await readdir(at, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map(async (entry) => {
      const full = join(at, entry.name);
      if (entry.isDirectory()) return filesIn(folder, full);
      const path = relative(folder, full).split(sep).join("/");
      return [{ path, content: await readFile(full, "utf8") }];
    }),
  );
  return found.flat();
}

/** What a repository's files say, by path. */
function read(files: readonly ResourceFile[]) {
  const { manifests, problems } = parseResourceFiles(files);
  if (problems.length > 0) throw new Error(`The files are not read:\n${problems.join("\n")}`);
  return Object.fromEntries(
    manifests.map(({ path, body, ...rest }) => {
      // A code model's columns are its code's. A pull writes them out, and a person need not.
      const { output, schemaSource, ...said } = body;
      const ofCode = rest.kind === "model" && (schemaSource === "code" || output === undefined);
      return [path, { ...rest, body: ofCode ? said : body, key: keyOf({ path, ...rest }) }];
    }),
  );
}

export interface BothWays {
  tenant: string;
  /** A tenant admin, signed in. */
  api: Client;
  sameBothWays(
    given: Edition & {
      /** What the resources become: edited, renamed, removed and added, the same both ways. */
      later?: Edition;
      /** For generated resources: refused both ways is the same too. Refused by one never is. */
      mayBeRefused?: boolean;
    },
    /** The same steps on each workspace. What it gives is compared. */
    exercise?: (side: Side) => Promise<Record<string, unknown>>,
  ): Promise<"same" | "refused">;
  stop(): Promise<void>;
}

/** A tenant with an admin and a worker, the CLI signed in, and the check. `t` is listening after. */
export async function startBothWays(t: TestApp, runCli: RunCli): Promise<BothWays> {
  const url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const home = await mkdtemp(join(tmpdir(), "both-ways-"));
  const place = await tenantWith(t, "both", ["ada"]);
  const tenant = place.id;
  const api = place.clients.ada as Client;

  const accepted = (what: string, answer: { status: number; body: unknown }) => {
    if (answer.status >= 300) {
      throw new Refused(`${what} was refused: ${answer.status} ${JSON.stringify(answer.body)}`);
    }
    return answer.body as Answer;
  };
  const cli = async (args: string[]) => {
    const lines: string[] = [];
    const say = (line: string) => lines.push(line);
    const code = await runCli(args, { out: say, err: say, env: { XDG_CONFIG_HOME: home } });
    const text = lines.join("\n");
    if (code !== 0) throw new Refused(`volvel ${args.join(" ")} ended with ${code}:\n${text}`);
    return text;
  };
  const key = accepted("An API key", await api.post("/api-keys", { name: "cli" }));
  await cli(["login", "--url", url, "--token", key.token]);
  const credential = accepted(
    "A worker's credential",
    await api.post(`/tenants/${tenant}/worker-credentials`, { name: "both" }),
  );
  const worker = new Worker({ url, token: credential.token, claimWaitSeconds: 1 });
  const working = worker.run();
  // Model runs, schedules and events, which an instance does in its background.
  const background = startBackground(t.kernel, undefined, 100);

  const tables = await comparedTables(t);
  const stored = async (workspace: string) => ({
    resources: await definitionsOf(t, workspace),
    kept: await keptOf(t, workspace, tables),
  });

  let made = 0;
  const workspace = async (way: Way): Promise<Side & Names> => {
    const slug = `${way}-${made}`;
    const since = Date.now();
    const { id } = accepted(
      "A workspace",
      // One name for both: a name is a workspace's own, and nothing should follow it.
      await api.post(`/tenants/${tenant}/workspaces`, { slug, name: slug, type: "dev" }),
    );
    const ws = `/tenants/${tenant}/workspaces/${id}`;
    const until: Side["until"] = async (address, done) => {
      const ends = Date.now() + 20_000;
      for (;;) {
        const answer = await api.get(address);
        if (answer.status === 200 && done(answer.body)) return answer.body;
        if (Date.now() > ends)
          throw new Error(`Waited too long for ${address}: ${JSON.stringify(answer.body)}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    return { way, ws, tenant, workspace: id, slug, since, api, until };
  };

  /** Waits until the worker has read the schemas of the drafts, as the editor does. */
  const described = async (workspace: string) => {
    const ends = Date.now() + 20_000;
    for (;;) {
      const waiting = await t.db
        .selectFrom("task")
        .select("id")
        .where("workspace_id", "=", workspace)
        .where("kind", "=", "describe")
        .where("status", "in", ["queued", "running"])
        .execute();
      if (waiting.length === 0) return;
      if (Date.now() > ends) throw new Error("The schemas of the drafts are not read in time.");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  /** Puts these files into the repository's resource folder, in place of those it has. */
  const put = async (directory: string, files: readonly ResourceFile[]) => {
    await rm(join(directory, RESOURCE_FOLDER), { recursive: true, force: true });
    for (const { path, content } of files) {
      const file = join(directory, RESOURCE_FOLDER, ...path.split("/"));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
  };
  /** A repository of its own, with no resources yet. */
  const repository = async () => {
    const directory = await mkdtemp(join(home, "repo-"));
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    // A build asks for an entry file and for the SDK, also when everything is a file.
    await mkdir(join(directory, "src"));
    await writeFile(join(directory, "src", "index.ts"), "export {};\n");
    await mkdir(join(directory, "node_modules", "@volvel"), { recursive: true });
    await symlink(SDK, join(directory, "node_modules", "@volvel", "sdk"));
    return directory;
  };
  const target = (side: Side, directory: string) => [
    ...["--tenant", "both", "--workspace", side.slug, "--dir", directory],
  ];

  return {
    tenant,
    api,
    async sameBothWays({ later, mayBeRefused, ...first }, exercise) {
      made += 1;
      const one = await workspace("console");
      const other = await workspace("repository");
      const directory = await repository();
      const editions = later ? [first, later] : [first];
      const filesFor = ({ files, resources }: Edition) =>
        files
          ? Object.entries(files).map(([path, content]) => ({ path, content }))
          : filesOf(resources);
      const written = filesFor(later ?? first);
      /** What an edition no longer has, and has under no other path. */
      const removed = (edition: Edition, before?: Edition) => {
        const kept = new Set(edition.resources.map((made) => made.was ?? made.path));
        return (before?.resources ?? []).filter((made) => !kept.has(made.path));
      };

      // In the console: a draft of each that is new or changed, then the drafts are deployed.
      const inConsole = async () => {
        let summary: unknown;
        for (const [at, edition] of editions.entries()) {
          const before = editions[at - 1];
          for (const { path, kind, ...made } of removed(edition, before).map(manifestOf)) {
            const draft = {
              ...{ kind, schemaVersion: made.schemaVersion },
              body: {},
              deleted: true,
            };
            accepted(`Deleting ${path}`, await putSeen(api, `${one.ws}/drafts/${path}`, draft));
          }
          for (const resource of edition.resources) {
            const was = before?.resources.find(
              (made) => made.path === (resource.was ?? resource.path),
            );
            if (was && JSON.stringify(was) === JSON.stringify(resource)) continue;
            const { kind, path, schemaVersion, title, body } = manifestOf(resource);
            const named = title ?? (was?.title === undefined ? undefined : null);
            const draft = {
              ...{ kind, schemaVersion, body, path },
              ...(named === undefined ? {} : { title: named }),
            };
            const saved = await putSeen(api, `${one.ws}/drafts/${was?.path ?? path}`, draft);
            accepted(`The draft of ${path}`, saved);
          }
          await described(one.workspace);
          const deployed = await api.post(`${one.ws}/changes/deploy`, {});
          summary = accepted("The deploy", deployed).summary;
        }
        return summary;
      };
      // In the repository: its files, then `volvel deploy`.
      const inRepository = async () => {
        for (const [at, edition] of editions.entries()) {
          await put(directory, filesFor(edition));
          const gone = removed(edition, editions[at - 1]);
          const allowed = gone.flatMap(({ path }) => ["--allow-delete", path]);
          await cli(["deploy", ...target(other, directory), ...allowed]);
        }
        const deployments = accepted("A list", await api.get(`${other.ws}/deployments`));
        return deployments.items[0].summary as unknown;
      };
      // Side by side, here and below: a build or a run of one way is time the other can use.
      const [ofConsole, ofRepository] = await Promise.all([
        inConsole().catch(refusalOf),
        inRepository().catch(refusalOf),
      ]);
      const refusals = [ofConsole, ofRepository].map((one) =>
        one instanceof Refused ? one.message : undefined,
      );
      if (refusals[0] !== undefined && refusals[1] !== undefined && mayBeRefused) return "refused";
      if (refusals[0] !== undefined || refusals[1] !== undefined) {
        throw new Error(
          `The resources are not taken:\n  console:    ${refusals[0] ?? "takes them"}\n  repository: ${refusals[1] ?? "takes them"}`,
        );
      }

      // Everything is compared before it is said: a definition that differs is easier to judge
      // beside what it does.
      const problems: string[] = [];
      const same = (what: string, ofConsole: unknown, ofRepository: unknown) => {
        const said = whatDiffers(what, normalise(ofConsole, one), normalise(ofRepository, other));
        if (said !== undefined) problems.push(said);
      };
      const end = (error?: unknown) => {
        if (problems.length === 0 && error !== undefined) throw error;
        if (problems.length > 0) throw new Error(problems.join("\n"), { cause: error });
      };

      same(
        "The definitions of the resources",
        { ...(await stored(one.workspace)), summary: ofConsole },
        { ...(await stored(other.workspace)), summary: ofRepository },
      );

      // The console's, pulled into an empty repository, is what the repository has.
      const pulled = await repository();
      await cli(["pull", ...target(one, pulled)]);
      const taken = await filesIn(join(pulled, RESOURCE_FOLDER));
      same("The files of the resources", read(taken), read(written));

      if (exercise) {
        const outcome = async (side: Side) => {
          const last = (await auditedSince(t, side.workspace, undefined)).at(-1)?.id;
          const found = await exercise(side);
          const entries = await auditedSince(t, side.workspace, last);
          return { ...found, audited: entries.map(({ id: _id, ...entry }) => entry) };
        };
        try {
          const [did, otherDid] = await bothOf(outcome(one), outcome(other));
          same("What the resources did,", did, otherDid);
        } catch (error) {
          end(error);
        }
      }
      end();

      // Each way, a deploy of the files leaves every definition as it is, and the next one finds
      // nothing to change. The first may say that a model or a folder is the repository's now.
      const again = async (side: Side & Names, from: string) => {
        const deploy = async () => {
          await cli(["deploy", ...target(side, from)]);
          const { items } = accepted("The deployments", await api.get(`${side.ws}/deployments`));
          return items[0].summary;
        };
        const definitions = async () => normalise(await definitionsOf(t, side.workspace), side);
        const before = await definitions();
        const first = await deploy();
        // One that changed nothing is itself the next one.
        const second = first.updated === 0 ? first : await deploy();
        const nothing = { created: 0, renamed: 0, deleted: 0, data: [] };
        const changed = ({ created, renamed, deleted, data }: Answer) => ({
          ...{ created, renamed, deleted, data },
        });
        const found = [
          ...differences(await definitions(), before),
          ...differences(changed(first), nothing),
          ...differences(
            { ...changed(second), updated: second.updated },
            { ...nothing, updated: 0 },
          ),
        ];
        if (found.length > 0) {
          const said = found.map(({ path, console, repository }) => ({
            ...{ path, was: repository, is: console },
          }));
          throw new Error(
            `A deploy of the files that the ${side.way} side already runs changes something: ${JSON.stringify(said)}`,
          );
        }
      };
      await bothOf(again(one, pulled), again(other, directory));
      return "same";
    },
    async stop() {
      await background.stop();
      worker.stop();
      await working;
      await rm(home, { recursive: true, force: true });
    },
  };
}
