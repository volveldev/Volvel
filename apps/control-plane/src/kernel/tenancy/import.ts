import { createHash } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import { isId, sql } from "@volvel/db";
import {
  Bundle,
  bundleDigest,
  COLUMN_TYPES,
  MODEL_KIND,
  type ModelBody,
  storedTablePolicySchema,
  validateJson,
  withRepositorySource,
} from "@volvel/manifest";
import { type Actor, mutate, type Trx } from "../audit.js";
import type { PassphraseWrappedKey } from "../crypto.js";
import { restoreRules, restoreStructure, type TableKey, workspaceSchema } from "../data/apply.js";
import { modelIndexes, modelKey } from "../data/derived.js";
import { ASKING, LOOK_FIRST, NOT_KNOWN } from "../data/model-run.js";
import { querySchema } from "../data/query/view-name.js";
import { cleanEmail } from "../endusers.js";
import { badRequest, conflict, HttpError } from "../errors.js";
import { NOT_SETTLED } from "../execution/alerts.js";
import { upgradeBundle } from "../execution/bundles.js";
import type { Kernel } from "../kernel.js";
import { INSTANCE_ONLY_ROLE } from "../kinds.js";
import { passwordSetBy } from "../members.js";
import { expectObjects, keepObjects, removeUnkept, takeBackObjects } from "../object-removal.js";
import { markCopied } from "../pipelines.js";
import { holdAccount, holdsAnyPlace, startOverIfUnproved } from "../sign-ins.js";
import {
  EXPORT_FORMAT,
  EXPORT_FORMATS_READ,
  type ExportManifest,
  isWholeRow,
  manifestText,
} from "./export.js";
import { CLOSED_ON_IMPORT, OF_A_MEMBER, OWNED_TABLES } from "./tables.js";
import { type TarIndexEntry, tarChunks, tarIndex, tarLines, tarRead } from "./tar.js";

export interface ImportOptions {
  passphrase: string;
  /** A different slug for the tenant on this instance. Default: the one it had. */
  slug?: string | undefined;
  /** The dedicated database for its custom tables. Default: the platform database. */
  dataLocation?: string | undefined;
  /**
   * Keep the password of each account the import creates. Off by default: whoever made the
   * archive would know every password in it, so an account made from one has none, and its owner
   * sets one through a link. On, for an operator moving their own tenant between their own
   * instances. An account that is already here is never given anything from the archive.
   */
  keepSignIns?: boolean | undefined;
}

export interface ImportReport {
  tenant: { id: string; slug: string; name: string; dataLocation: string | null };
  /** Rows loaded per table, as counted afterwards. Equal to the export's own counts, or the import fails. */
  counts: Record<string, number>;
  members: {
    created: number;
    linked: number;
    /** Of the accounts created, how many came with the password the archive held. */
    withPassword: number;
    withoutPassword: number;
  };
  objects: number;
  /** Runs, flow runs and pipeline runs that were unfinished in the export, recorded here as canceled. */
  cancelled: { runs: number; flowRuns: number; pipelineRuns: number };
  /** Every workspace arrives with its triggers paused. */
  pausedWorkspaces: number;
  /** The models that a change of their inputs starts, and that wait: what they had read is not known. */
  heldModels: { workspace: string; model: string }[];
  notCarried: string[];
  /**
   * What the import did not bring in for members who already had an account here: their links
   * to identity providers and what directories pushed about them. Null when nothing was left out.
   */
  leftOut: LeftOut | null;
}

/** Links and pushed records of accounts that were here before the import, which it left out. */
export interface LeftOut {
  /** How many accounts that were already here had something left out. */
  people: number;
  /** Their emails here, the first 50 of them. */
  accounts: string[];
  signInLinks: number;
  directoryRecords: number;
  directoryGroupPlaces: number;
  /** The same, in words, for the console, the command line and the audit log. */
  note: string;
}

const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Says in words what an import left out for accounts that were already here. */
export function leftOutNote(people: string[], tables: ReadonlyMap<string, number>): LeftOut | null {
  const signInLinks = tables.get("identity_link") ?? 0;
  const directoryRecords = tables.get("scim_user") ?? 0;
  const directoryGroupPlaces = tables.get("scim_group_member") ?? 0;
  if (people.length === 0) return null;
  const shown = people.slice(0, 5);
  const names =
    people.length > shown.length
      ? `${shown.join(", ")} and ${counted(people.length - shown.length, "other")}`
      : shown.length > 1
        ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`
        : shown[0];
  const parts = [
    signInLinks ? counted(signInLinks, "single sign-on link") : "",
    directoryRecords
      ? `${counted(directoryRecords, "record", "records")} that a directory pushed over SCIM`
      : "",
    directoryGroupPlaces
      ? counted(directoryGroupPlaces, "place in a pushed group", "places in pushed groups")
      : "",
  ].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const who =
    people.length === 1
      ? `${names} already had an account on this instance.`
      : `${counted(people.length, "member")} already had an account on this instance: ${names}.`;
  return {
    people: people.length,
    accounts: people.slice(0, 50),
    signInLinks,
    directoryRecords,
    directoryGroupPlaces,
    note:
      `${who} The import did not bring in their ${list}. ` +
      "Once the provider's domain is proved on this instance, each person is linked to the provider again when they next sign in through it. A directory pushes them again.",
  };
}

/** What a row says that was unfinished in the export, and is closed here. */
const UNFINISHED = "This was unfinished when the tenant was exported, and was not carried over.";

const refuse = (detail: string) => new HttpError(400, "import_refused", detail);

interface ExportedMember {
  id: string;
  name: string;
  email: string;
  email_verified: boolean;
  image: string | null;
  created_at: string;
  /** Format 1: the hash as it was. */
  password_hash?: string | null;
  /** Format 2: the hash sealed under the tenant's key, or null when it was left out. */
  password_sealed?: string | null;
}

/**
 * The members of an archive, read from its files. An address is held to the rule every other
 * route applies (one @, no white space, at most 254 characters) and is lower-cased the same way,
 * so that matching it to an account here is exact. A row that fails refuses the archive, and
 * says which row.
 */
async function readMembers(checked: Checked): Promise<ExportedMember[]> {
  const members: ExportedMember[] = [];
  for (const entry of parts(checked, "members")) {
    for await (const line of tarLines(checked.file, entry)) {
      const member = JSON.parse(line) as ExportedMember;
      const row = members.length + 1;
      let email: string | null = null;
      if (typeof member.email === "string" && member.email.trim().length <= 254) {
        try {
          email = cleanEmail(member.email);
        } catch {
          email = null;
        }
      }
      if (email === null) {
        throw refuse(
          `The export is refused: member ${row} (in ${entry.path}) has an address that is not an email address.`,
        );
      }
      member.email = email;
      members.push(member);
    }
  }
  return members;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether a list of contents has the parts the rest of the import reads, each of the right kind:
 * the list of files, the counts, and the words. The tenant and the workspaces are checked with
 * the files, in `checkLayout`.
 */
function wellFormed(
  manifest: Record<string, unknown>,
): manifest is ExportManifest & Record<string, unknown> {
  const { entries, counts, notCarried } = manifest;
  return (
    Array.isArray(entries) &&
    entries.every(
      (one) =>
        isRecord(one) &&
        typeof one.path === "string" &&
        Number.isSafeInteger(one.bytes) &&
        typeof one.sha256 === "string",
    ) &&
    isRecord(counts) &&
    Object.values(counts).every((n) => Number.isSafeInteger(n)) &&
    Array.isArray(notCarried) &&
    notCarried.every((one) => typeof one === "string") &&
    typeof manifest.history === "boolean" &&
    typeof manifest.migrationLevel === "number" &&
    typeof manifest.coreVersion === "string" &&
    (manifest.modelInputs === undefined || inputsWellFormed(manifest.modelInputs))
  );
}

/** What the models had read: by workspace, then by the model's path. */
function inputsWellFormed(read: unknown): boolean {
  const names = (list: unknown) =>
    Array.isArray(list) && list.every((one) => typeof one === "string");
  return (
    isRecord(read) &&
    Object.values(read).every(
      (models) =>
        isRecord(models) &&
        Object.values(models).every(
          (one) =>
            isRecord(one) &&
            typeof one.built === "boolean" &&
            names(one.read) &&
            names(one.unknown),
        ),
    )
  );
}

/** An archive on disk that has been checked from end to end. */
interface Checked {
  file: FileHandle;
  manifest: ExportManifest;
  byPath: Map<string, TarIndexEntry>;
}

/**
 * Reads the archive's list of contents and checks every file against it,
 * before anything is written anywhere. A damaged, shortened or altered
 * archive stops here.
 */
async function check(file: FileHandle): Promise<Checked> {
  let index: TarIndexEntry[];
  try {
    index = await tarIndex(file);
  } catch (error) {
    throw refuse(`The export cannot be read. ${(error as Error).message}`);
  }
  const last = index.at(-1);
  if (last?.path !== "manifest.json") {
    throw refuse("The export is incomplete: it does not end with its list of contents.");
  }
  let read: unknown;
  try {
    read = JSON.parse((await tarRead(file, last)).toString("utf8"));
  } catch {
    throw refuse("The export's list of contents cannot be read.");
  }
  if (!isRecord(read) || read.format !== EXPORT_FORMAT) {
    throw refuse("This file is not a tenant export.");
  }
  if (!EXPORT_FORMATS_READ.includes(read.formatVersion as number)) {
    throw refuse(
      `This export is in format ${String(read.formatVersion).slice(0, 20)}. This instance reads formats ${EXPORT_FORMATS_READ.join(" and ")}.`,
    );
  }
  if (!wellFormed(read)) throw refuse("The export's list of contents cannot be read.");
  const manifest = read;
  const byPath = new Map(index.slice(0, -1).map((entry) => [entry.path, entry]));
  if (byPath.size !== manifest.entries.length) {
    throw refuse("The export does not hold exactly the files it lists.");
  }
  for (const listed of manifest.entries) {
    const entry = byPath.get(listed.path);
    if (!entry || entry.size !== listed.bytes) {
      throw refuse(`The export is damaged: ${listed.path} is missing or the wrong size.`);
    }
    const hash = createHash("sha256");
    for await (const chunk of tarChunks(file, entry)) hash.update(chunk);
    if (hash.digest("hex") !== listed.sha256) {
      throw refuse(`The export is damaged: ${listed.path} is not what was written.`);
    }
  }
  checkLayout(manifest, [...byPath.keys()]);
  return { file, manifest, byPath };
}

/**
 * How much is inserted at once. Postgres refuses a JSON array of 256 MB or more, and a character
 * takes up to 3 bytes.
 */
const BATCH_ROWS = 500;
const BATCH_CHARACTERS = 16 * 1024 * 1024;

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PART = /\.\d{4}\.jsonl$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const unsafeKey = (key: string) =>
  key === "" ||
  key.split("/").some((segment) => segment === "" || segment === "." || segment === "..");

/**
 * Holds the archive to the files this format has. The list of contents is the archive's
 * own word, and in format 1 nothing signs it, so a file it lists is not a file to trust:
 * a table this format does not export, a workspace the manifest does not name, or an
 * object key that leaves the store's folders is refused before anything is read as rows.
 */
function checkLayout(manifest: ExportManifest, paths: string[]) {
  const tenant = manifest.tenant;
  if (
    !tenant ||
    !isId(String(tenant.id)) ||
    typeof tenant.slug !== "string" ||
    !SLUG.test(tenant.slug) ||
    typeof tenant.name !== "string"
  ) {
    throw refuse("The export's list of contents does not name a valid tenant.");
  }
  if (
    !Array.isArray(manifest.workspaces) ||
    manifest.workspaces.some((one) => !isId(String(one?.id)))
  ) {
    throw refuse("The export's list of contents names a workspace that is not valid.");
  }
  const workspaces = new Set(manifest.workspaces.map((one) => one.id));
  const tables = new Set(
    OWNED_TABLES.filter(
      (entry) => entry.export === "always" || (entry.export === "history" && manifest.history),
    ).map((entry) => entry.table as string),
  );
  for (const path of paths) {
    if (path === "key.json") continue;
    if (path.startsWith("objects/")) {
      if (unsafeKey(path.slice("objects/".length))) {
        throw refuse(`The export holds an object with a name that is not allowed: ${path}.`);
      }
      continue;
    }
    if (PART.test(path)) {
      const base = path.replace(PART, "");
      if (base === "members" || base === "data/catalog/data_table") continue;
      if (base === "data/catalog/data_column") continue;
      if (base.startsWith("platform/") && tables.has(base.slice("platform/".length))) continue;
      const custom = /^data\/([^/]+)\/([^/]+)$/.exec(base);
      if (custom && workspaces.has(custom[1] as string) && IDENTIFIER.test(custom[2] as string)) {
        continue;
      }
    }
    throw refuse(`The export holds a file that this format does not have: ${path}.`);
  }
}

/**
 * Format 2 signs the list of contents under the tenant's key, which only the passphrase
 * opens. Returns true when the signature is right, and
 * refuses a signature that is wrong or missing.
 */
function authenticate(kernel: Kernel, manifest: ExportManifest, wrappedKey: Buffer): boolean {
  const given = manifest.authentication;
  if (
    given?.alg !== "hmac-sha256" ||
    !kernel.vault.manifestMacMatches(
      manifest.tenant.id,
      wrappedKey,
      manifestText(manifest),
      given.mac,
    )
  ) {
    throw refuse(
      "The export's list of contents was not signed with this export's key, or was changed after it was. It is not imported.",
    );
  }
  return true;
}

/** The numbered parts of one table, in order. */
function parts(checked: Checked, prefix: string): TarIndexEntry[] {
  return [...checked.byPath.values()]
    .filter((entry) => entry.path.startsWith(`${prefix}.`) && entry.path.endsWith(".jsonl"))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export interface ImportInspection {
  /** Why the file cannot be imported at all: damaged, not an export, another format. */
  problem: string | null;
  tenant: { id: string; slug: string; name: string } | null;
  exportedAt: string | null;
  coreVersion: string | null;
  migrationLevel: number | null;
  /** Whether this instance is at the database level the export was made at. */
  levelMatches: boolean;
  history: boolean;
  workspaces: { name: string; type: string }[];
  rows: number;
  members: number;
  /**
   * How many accounts the import would create: the members who match no account here by id or
   * email. They get no password unless the import is asked to keep sign-ins.
   */
  accountsToCreate: number;
  pendingRuns: number;
  notCarried: string[];
  /** Null when no passphrase was given to try. */
  passphraseOk: boolean | null;
  formatVersion: number | null;
  /**
   * Whether the list of contents is signed under the export's key and the signature is right.
   * False for a format with no signature: such a file is held to the tenant's own rows and files,
   * but nobody vouches for it. Null until a passphrase is given to check a signed one.
   */
  authenticated: boolean | null;
  tenantPresent: boolean;
  slugTaken: boolean;
}

/** The accounts on this instance that an archive's members match, by id or by email. */
const accountsHere = (kernel: Kernel, members: ExportedMember[]) =>
  kernel.db
    .selectFrom("member")
    .select(["id", "email"])
    .where((eb) =>
      eb.or([
        eb(
          "id",
          "in",
          members.map((member) => member.id),
        ),
        eb(
          "email",
          "in",
          members.map((member) => member.email),
        ),
      ]),
    )
    .execute();

/**
 * What an export holds and whether it can come in here, read without writing
 * anything: its contents and version, whether a passphrase opens it, and
 * whether its tenant or slug is taken.
 */
export async function inspectImport(
  kernel: Kernel,
  archivePath: string,
  options: { passphrase?: string | undefined; slug?: string | undefined } = {},
): Promise<ImportInspection> {
  const empty: ImportInspection = {
    problem: null,
    tenant: null,
    exportedAt: null,
    coreVersion: null,
    migrationLevel: null,
    levelMatches: false,
    history: false,
    workspaces: [],
    rows: 0,
    members: 0,
    accountsToCreate: 0,
    pendingRuns: 0,
    notCarried: [],
    passphraseOk: null,
    formatVersion: null,
    authenticated: null,
    tenantPresent: false,
    slugTaken: false,
  };
  const file = await open(archivePath, "r");
  try {
    let checked: Checked;
    try {
      checked = await check(file);
    } catch (error) {
      return { ...empty, problem: (error as Error).message };
    }
    const { manifest } = checked;
    let accountsToCreate = 0;
    try {
      const members = await readMembers(checked);
      const here = members.length === 0 ? [] : await accountsHere(kernel, members);
      accountsToCreate = members.filter(
        (member) =>
          !here.some((candidate) => candidate.id === member.id || candidate.email === member.email),
      ).length;
    } catch (error) {
      return { ...empty, problem: (error as Error).message };
    }
    let passphraseOk: boolean | null = null;
    let authenticated: boolean | null = null;
    let problem: string | null = null;
    if (options.passphrase) {
      const entry = checked.byPath.get("key.json");
      const exported = entry
        ? (JSON.parse((await tarRead(file, entry)).toString("utf8")) as PassphraseWrappedKey | null)
        : null;
      try {
        if (!exported) throw new Error("no key");
        const wrapped = kernel.vault.importTenantKey(
          manifest.tenant.id,
          exported,
          options.passphrase,
        );
        passphraseOk = true;
        try {
          authenticated = authenticate(kernel, manifest, wrapped);
        } catch (error) {
          authenticated = false;
          problem = (error as Error).message;
        }
      } catch {
        passphraseOk = false;
      }
    }
    const slug = options.slug ?? manifest.tenant.slug;
    const present = await kernel.db
      .selectFrom("tenant")
      .select(["id", "slug"])
      .where((eb) => eb.or([eb("id", "=", manifest.tenant.id), eb("slug", "=", slug)]))
      .execute();
    return {
      problem,
      tenant: { id: manifest.tenant.id, slug: manifest.tenant.slug, name: manifest.tenant.name },
      exportedAt: manifest.exportedAt,
      coreVersion: manifest.coreVersion,
      migrationLevel: manifest.migrationLevel,
      levelMatches: manifest.migrationLevel === (await kernel.migrationLevel()),
      history: manifest.history,
      workspaces: manifest.workspaces.map((one) => ({ name: one.name, type: one.type })),
      rows: Object.values(manifest.counts).reduce((sum, n) => sum + n, 0),
      members: manifest.counts.member ?? 0,
      accountsToCreate,
      pendingRuns: manifest.pendingRuns,
      notCarried: manifest.notCarried,
      passphraseOk,
      formatVersion: manifest.formatVersion,
      authenticated,
      tenantPresent: present.some((one) => one.id === manifest.tenant.id),
      slugTaken: present.some((one) => one.slug === slug && one.id !== manifest.tenant.id),
    };
  } finally {
    await file.close();
  }
}

/** Files that the import stored were removed before it ended, such as when it took a day. */
const filesWent = () =>
  conflict(
    "Files of this tenant were removed while it was imported, so nothing was imported. Import the file again.",
  );

/**
 * A tenant deleted while its database did not answer leaves its schemas there, and its rows in the
 * catalog of tables. Whoever runs that database drops the schemas. The catalog rows of a schema that
 * is gone describe nothing, so they go here, and the tenant can come back to that database. A schema
 * that is still there may be in use by another instance: it is named, and nothing is touched.
 */
async function clearLeftBehind(
  data: Trx,
  location: string,
  tenantId: string,
  workspaceIds: string[],
) {
  const listed = await data
    .selectFrom("data_table")
    .select("workspace_id")
    .distinct()
    .where("tenant_id", "=", tenantId)
    .execute();
  const ids = [...new Set([...listed.map((row) => row.workspace_id), ...workspaceIds])];
  const wanted = ids.map(workspaceSchema);
  const there = await sql<{ name: string }>`
    select nspname as name from pg_namespace where nspname = any(${wanted}::text[]) order by 1
  `.execute(data);
  if (there.rows.length > 0) {
    throw conflict(
      `The database location "${location}" still holds tables of this tenant, from an earlier stay. Drop these schemas in that database, then import again: ${there.rows.map((row) => row.name).join(", ")}. If another instance uses them, import into another location.`,
    );
  }
  // The query views went with the tables they read. Their schema stays, marked as up to date, so a
  // query would look for views that are not there: it is made again when a query needs it.
  for (const id of ids) {
    await sql`drop schema if exists ${sql.id(querySchema(id))} cascade`.execute(data);
  }
  await data.deleteFrom("data_table").where("tenant_id", "=", tenantId).execute();
}

/**
 * Brings an exported tenant into this instance as a new tenant. Either all of
 * it arrives or none of it does.
 */
/**
 * Whether a stored bundle's bytes are a bundle an upload would take: its shape, its digest, the
 * digest its row says, and each table and model definition held to its kind's schema.
 */
function validBundle(kernel: Kernel, bytes: Buffer, digest: string): boolean {
  let bundle: Bundle;
  try {
    bundle = JSON.parse(bytes.toString("utf8")) as Bundle;
  } catch {
    return false;
  }
  if (!Array.isArray(bundle?.manifests)) return false;
  if (bundleDigest(bundle) !== bundle.digest || bundle.digest !== digest) return false;
  // A resource's file stored before it had to be one a build finds is left out, and the resource
  // is the console's file, rather than the archive being refused. The rest is held to the shape
  // an upload is before anything reads it.
  const sources = {
    ...bundle,
    manifests: bundle.manifests.map((manifest) =>
      manifest?.source ? withRepositorySource(manifest) : manifest,
    ),
  };
  if (validateJson(Bundle, sources, "/body", true).length > 0) return false;
  return upgradeBundle(sources).manifests.every(
    (manifest) =>
      (manifest.kind !== "table" && manifest.kind !== MODEL_KIND) ||
      kernel.kinds.validateManifest(manifest).ok,
  );
}

/**
 * Brings an exported tenant into this instance as a new tenant. Either all of
 * it arrives or none of it does.
 */
export async function importTenant(
  kernel: Kernel,
  actor: Actor,
  archivePath: string,
  options: ImportOptions,
): Promise<ImportReport> {
  const file = await open(archivePath, "r");
  const written: string[] = [];
  try {
    const checked = await check(file);
    const { manifest } = checked;
    const level = await kernel.migrationLevel();
    if (manifest.migrationLevel !== level) {
      throw refuse(
        `This export was made at database level ${manifest.migrationLevel} (core ${manifest.coreVersion}). ` +
          `This instance is at level ${level} (core ${kernel.version}). Bring both instances to the same version, then export again.`,
      );
    }
    const tenantId = manifest.tenant.id;
    const slug = options.slug ?? manifest.tenant.slug;
    const location = options.dataLocation ?? null;

    const read = async (path: string) => {
      const entry = checked.byPath.get(path);
      if (!entry) throw refuse(`The export is missing ${path}.`);
      return tarRead(file, entry);
    };
    const exportedKey = JSON.parse(
      (await read("key.json")).toString("utf8"),
    ) as PassphraseWrappedKey | null;
    if (!exportedKey) throw refuse("The export has no key, so it cannot be checked or used.");
    let wrappedKey: Buffer;
    try {
      wrappedKey = kernel.vault.importTenantKey(tenantId, exportedKey, options.passphrase);
    } catch {
      throw refuse("The passphrase does not open this export.");
    }
    authenticate(kernel, manifest, wrappedKey);

    const existing = await kernel.db
      .selectFrom("tenant")
      .select(["id", "slug"])
      .where((eb) => eb.or([eb("id", "=", tenantId), eb("slug", "=", slug)]))
      .executeTakeFirst();
    if (existing) {
      throw conflict(
        existing.id === tenantId
          ? "This tenant is already on this instance. Delete it here first if it should be replaced."
          : `Another tenant here already uses the slug "${slug}". Import with a different slug.`,
      );
    }
    if (location !== null) {
      const known = await kernel.db
        .selectFrom("database_location")
        .select("name")
        .where("name", "=", location)
        .executeTakeFirst();
      if (!known) throw badRequest(`No database location is registered as "${location}".`);
    }

    // Members are matched by ID first, then by email. Someone already here keeps their account
    // and password, and everything in the export that names them is rewritten to name the
    // account here.
    const members = await readMembers(checked);
    const here = members.length === 0 ? [] : await accountsHere(kernel, members);
    const renamed = new Map<string, string>();
    const known = new Set<string>();
    /** The email of each account that was already here, by its ID here. */
    const emailHere = new Map<string, string>();
    for (const member of members) {
      const byId = here.find((candidate) => candidate.id === member.id);
      const byEmail = here.find((candidate) => candidate.email === member.email);
      if (byId && byEmail && byId.id !== byEmail.id) {
        throw conflict(
          `The member ${member.email} in this export is one account here (${byId.email}) and another by email (${byEmail.id}). Change one of their emails here, then import again.`,
        );
      }
      const found = byId ?? byEmail;
      if (!found) continue;
      known.add(member.id);
      emailHere.set(found.id, found.email);
      if (found.id !== member.id) renamed.set(member.id, found.id);
    }
    const rewrite = (text: string) => {
      let result = text;
      // IDs are unique everywhere, so replacing one wherever it appears is exact.
      for (const [from, to] of renamed) result = result.replaceAll(from, to);
      return result;
    };

    // What the archive may say about whose a row is. The list of contents is not trusted, so
    // every row is held to this tenant and its workspaces, however the file was made.
    const memberIds = new Set(members.map((member) => rewrite(member.id)));
    /** The accounts that were here before the import, as the rows name them after renaming. */
    const hereAlready = new Set([...known].map((id) => renamed.get(id) ?? id));
    /** Rows of the archive that are not brought in, per table, so that the counts still add up. */
    const leftOut = new Map<string, number>();
    const leftOutScimUsers = new Set<string>();
    const leftOutDashboards = new Set<string>();
    /** The accounts already here that had a link or a pushed record left out. */
    const leftOutPeople = new Set<string>();
    const leave = (table: string) => {
      leftOut.set(table, (leftOut.get(table) ?? 0) + 1);
      return false;
    };
    const workspaceIds = new Set(manifest.workspaces.map((one) => one.id));
    const seen = new Map<string, Set<string>>();
    const seenIds = (table: string) => seen.get(table) ?? new Set<string>();
    const REMEMBERED = new Set([
      "workspace",
      "bundle",
      "principal_group",
      "resource",
      "flow_run",
      "run",
      "end_user_group",
      "scim_group",
      "member_dashboard",
      "data_table",
      "end_user",
      "assistant_conversation",
      "scim_user",
      "identity_provider",
    ]);
    // Tables with no tenant of their own are held to a parent that was loaded before them.
    const PARENTS: Record<string, [column: string, parent: string]> = {
      group_member: ["group_id", "principal_group"],
      flow_layout: ["resource_id", "resource"],
      step_run: ["flow_run_id", "flow_run"],
      run_log: ["run_id", "run"],
      end_user_group_member: ["group_id", "end_user_group"],
      scim_group_member: ["group_id", "scim_group"],
      dashboard_share: ["dashboard_id", "member_dashboard"],
      assistant_message: ["conversation_id", "assistant_conversation"],
      assistant_action: ["conversation_id", "assistant_conversation"],
      assistant_unasked_run: ["resource_id", "resource"],
    };
    const owning = await sql<{ table: string; column: string }>`
      select table_name as "table", column_name as "column" from information_schema.columns
      where table_schema = 'public' and (column_name in ('tenant_id', 'workspace_id')
        -- Every table of an identity provider's names it by this column.
        or (column_name = 'provider_id' and data_type = 'uuid'))
    `.execute(kernel.db);
    const hasColumn = (table: string, column: string) =>
      owning.rows.some((one) => one.table === table && one.column === column);
    /**
     * Whether an object key is under this tenant's own folders: the places the platform keeps a
     * tenant's files, bundles, app files and branding, and the folder of a run or flow run of this
     * export. Another tenant's key, though the archive carries bytes for it, is not taken.
     */
    const ownKey = (key: string) => {
      const [folder, owner] = key.split("/");
      if (folder === "runs" || folder === "flow-runs") {
        return seenIds("run").has(String(owner)) || seenIds("flow_run").has(String(owner));
      }
      return (
        ["bundles", "files", "assets", "branding"].includes(String(folder)) && owner === tenantId
      );
    };
    /** The object keys the loaded rows name. Only these may be in the archive. */
    const named = new Set<string>();
    /** The object keys of the bundles the rows list, and the digest each row says it has. */
    const bundleKeys = new Map<string, string>();
    /** Holds a row to this tenant, or refuses the file. False when the row is left out. */
    const validate = (table: string, row: Record<string, unknown>): boolean => {
      const wrong = (what: string) => refuse(`The export is refused: ${table} holds ${what}.`);
      if (hasColumn(table, "tenant_id") && row.tenant_id !== tenantId) {
        throw wrong("a row that is not this tenant's own, or is of the instance");
      }
      if (row.scope_type === "instance") throw wrong("a row of the whole instance");
      if (
        hasColumn(table, "workspace_id") &&
        row.workspace_id != null &&
        !seenIds("workspace").has(String(row.workspace_id))
      ) {
        throw wrong("a row of a workspace that is not in this export");
      }
      if (
        hasColumn(table, "provider_id") &&
        !seenIds("identity_provider").has(String(row.provider_id))
      ) {
        throw wrong("a row of an identity provider that is not in this export");
      }
      if (table === "dashboard_share" && leftOutDashboards.has(String(row.dashboard_id))) {
        return leave(table);
      }
      const parent = PARENTS[table];
      if (parent && !seenIds(parent[1]).has(String(row[parent[0]]))) {
        throw wrong("a row of something that is not in this export");
      }
      if (table === "workspace") {
        if (!workspaceIds.has(String(row.id))) throw wrong("a workspace the list does not name");
        if (row.linked_workspace_id != null && !workspaceIds.has(String(row.linked_workspace_id))) {
          throw wrong("a link to a workspace that is not in this export");
        }
      }
      // A table's or a model's definition is compiled into the workspace's tables and row rules,
      // now and at each deploy: it is held to its kind's schema, as a deploy holds it.
      if (table === "resource" && (row.kind === "table" || row.kind === MODEL_KIND)) {
        const shape = kernel.kinds.validateManifest({
          kind: row.kind,
          schemaVersion: row.schema_version,
          path: row.path,
          ownership: row.ownership,
          body: row.body,
        });
        if (!shape.ok) throw wrong("a table or model definition that is not valid");
      }
      const stranger = OF_A_MEMBER[table as keyof typeof OF_A_MEMBER];
      if (stranger && !memberIds.has(String(row.member_id))) throw wrong(stranger);
      if (REMEMBERED.has(table) && typeof row.id === "string") {
        const ids = seen.get(table) ?? new Set<string>();
        ids.add(row.id);
        seen.set(table, ids);
      }
      // A link ties a provider's subject to an account, and what a provider pushed names the
      // account it changes. Each may name only someone the archive lists. For an account that
      // was here before the import, neither is brought in: the archive does not speak for that
      // account. The person ties again at their next sign-in, under the domain rules, and a
      // directory pushes them again.
      if (table === "identity_link" || table === "scim_user") {
        const person = String(row.principal_id);
        const listed =
          row.principal_type === "member" ? memberIds.has(person) : seenIds("end_user").has(person);
        if (!listed) throw wrong("a link to someone the export does not list");
        if (row.principal_type === "member" && hereAlready.has(person)) {
          leftOutPeople.add(person);
          if (table === "scim_user") {
            seen.get("scim_user")?.delete(String(row.id));
            leftOutScimUsers.add(String(row.id));
          }
          return leave(table);
        }
      }
      if (table === "end_user_group_member" && !seenIds("end_user").has(String(row.end_user_id))) {
        throw wrong("an end user the export does not list");
      }
      if (table === "scim_group_member" && leftOutScimUsers.has(String(row.user_id))) {
        return leave(table);
      }
      if (table === "scim_group_member" && !seenIds("scim_user").has(String(row.user_id))) {
        throw wrong("a pushed user the export does not list");
      }
      if (
        table === "identity_group_map" &&
        ((row.member_group_id != null &&
          !seenIds("principal_group").has(String(row.member_group_id))) ||
          (row.end_user_group_id != null &&
            !seenIds("end_user_group").has(String(row.end_user_group_id))))
      ) {
        throw wrong("a group the export does not list");
      }
      for (const column of OWNED_TABLES.find((entry) => entry.table === table)?.stored ?? []) {
        const key = row[column];
        if (key == null) continue;
        if (typeof key !== "string" || unsafeKey(key)) throw wrong("a stored file with a bad name");
        if (!ownKey(key)) throw wrong("a stored file that is not this tenant's own");
        named.add(key);
      }
      if (table === "bundle" && typeof row.storage_key === "string") {
        bundleKeys.set(row.storage_key, String(row.digest));
      }
      return true;
    };

    /** Loads one table's parts with the database's own JSON-to-row conversion. */
    async function load(
      db: Trx,
      prefix: string,
      target: ReturnType<typeof sql.id>,
      /** Changes a row in place. A row it returns false for is not loaded. */
      change?: (row: Record<string, unknown>) => unknown,
      /** For records that may already be here, from an earlier stay of the same tenant. */
      skipExisting = false,
      /** Runs before each batch is inserted, with the batch's rows. */
      beforeBatch?: (rows: Record<string, unknown>[]) => Promise<void>,
    ) {
      let batch: string[] = [];
      let size = 0;
      const insert = async () => {
        if (batch.length === 0) return;
        if (beforeBatch) await beforeBatch(batch.map((line) => JSON.parse(line)));
        // Numbers the database would hand out itself are kept as they were.
        await sql`
          insert into ${target} overriding system value
          select (jsonb_populate_record(null::${target}, e)).*
          from jsonb_array_elements(${`[${batch.join(",")}]`}::jsonb) as e
          ${skipExisting ? sql`on conflict do nothing` : sql``}
        `.execute(db);
        batch = [];
        size = 0;
      };
      for (const entry of parts(checked, prefix)) {
        for await (const read of tarLines(file, entry)) {
          let line = rewrite(read);
          if (change) {
            const row = JSON.parse(line);
            if (change(row) === false) continue;
            line = JSON.stringify(row);
          }
          batch.push(line);
          size += line.length;
          if (batch.length >= BATCH_ROWS || size >= BATCH_CHARACTERS) await insert();
        }
        await insert();
      }
    }

    // A dashboard stays when its owner is removed from the tenant: others may have it open, and the
    // owner may come back. The export does not list its owner, and their account may not be here.
    /** The dashboards that are shared with a group. */
    const sharedWithGroup = new Set<string>();
    /** Who gets a shared dashboard whose owner was removed: a tenant admin, or the oldest member. */
    let heir: string | undefined;
    async function findHeir(trx: Trx) {
      for (const entry of parts(checked, "platform/dashboard_share")) {
        for await (const line of tarLines(file, entry)) {
          sharedWithGroup.add(String(JSON.parse(line).dashboard_id));
        }
      }
      const first = await sql<{ id: string }>`
        select m.member_id as id from tenant_member m where m.tenant_id = ${tenantId}
        order by m.suspended_at is not null,
          not exists (
            select 1 from binding b join role r on r.id = b.role_id
            where b.tenant_id = m.tenant_id and b.scope_type = 'tenant' and r.name = 'tenant_admin'
              and r.tenant_id is null
              and ((b.principal_type = 'member' and b.principal_id = m.member_id)
                or (b.principal_type = 'group' and exists (
                  select 1 from group_member g
                  where g.group_id = b.principal_id and g.member_id = m.member_id)))),
          m.created_at, m.member_id
        limit 1
      `.execute(trx);
      heir = first.rows[0]?.id;
    }
    /** Holds a dashboard to someone the export lists. False for one that nobody could open. */
    const ofSomeoneHere = (row: Record<string, unknown>): boolean => {
      if (memberIds.has(String(row.member_id))) return true;
      if (heir !== undefined && (row.shared === true || sharedWithGroup.has(String(row.id)))) {
        row.member_id = heir;
        return true;
      }
      leftOutDashboards.add(String(row.id));
      return leave("member_dashboard");
    };

    const report = await mutate(kernel.db, actor, async (trx, audit) => {
      // Every run, flow run and step loaded here would announce itself to the browsers.
      // Nobody is watching a tenant that does not exist yet.
      await sql`set local vx.quiet = 'on'`.execute(trx);
      await trx
        .insertInto("tenant")
        .values({
          id: tenantId,
          slug,
          name: manifest.tenant.name,
          managed_workers: manifest.tenant.managedWorkers ?? true,
          data_location: JSON.stringify(
            location === null ? { kind: "shared" } : { kind: "dedicated", ref: location },
          ),
        })
        .execute();
      await trx
        .insertInto("tenant_key")
        .values({ tenant_id: tenantId, wrapped_key: wrappedKey })
        .execute();

      let created = 0;
      let withPassword = 0;
      // Whether each account that was already here had a place before this tenant gave it one.
      const hadAPlace = new Map<string, boolean>();
      for (const member of members) {
        if (!known.has(member.id)) continue;
        const accountId = renamed.get(member.id) ?? member.id;
        await holdAccount(trx, accountId);
        hadAPlace.set(accountId, await holdsAnyPlace(trx, accountId));
      }
      for (const member of members) {
        if (known.has(member.id)) continue;
        await trx
          .insertInto("member")
          .values({
            id: member.id,
            name: member.name,
            email: member.email,
            email_verified: member.email_verified,
            image: member.image,
            created_at: member.created_at,
            updated_at: new Date(),
          })
          .execute();
        // An archive's maker knows every password in it. An account made from one has none
        // unless the operator, who may be the maker, asks to keep them.
        const hash = !options.keepSignIns
          ? null
          : (member.password_hash ??
            (member.password_sealed
              ? kernel.vault.decrypt(
                  kernel.vault.unwrapTenantKey(tenantId, wrappedKey),
                  { tenantId, workspaceId: "members", name: member.id },
                  Buffer.from(member.password_sealed, "base64"),
                )
              : null));
        if (hash) {
          withPassword += 1;
          await sql`
            insert into member_account (id, member_id, account_id, provider_id, password)
            values (gen_random_uuid(), ${member.id}, ${member.id}, 'credential', ${hash})
          `.execute(trx);
          // Whoever imports with the passwords is taken to have set them: it is their own
          // tenant they move, and they may put its people in their other tenants without each
          // account starting again. Anyone else who adds one of them starts it again.
          await trx
            .updateTable("member")
            .set(passwordSetBy(actor.principal))
            .where("id", "=", member.id)
            .execute();
        }
        created += 1;
      }

      // Workspaces point at each other and at their bundles, which are not loaded yet.
      const links: { id: string; active: string | null; linked: string | null }[] = [];
      /** An export from before a version kept what of it is the console's (#1082). */
      let versionsUnmarked = false;
      for (const entry of OWNED_TABLES) {
        if (entry.export === "never") continue;
        if (entry.table === "member_dashboard") await findHeir(trx);
        await load(
          trx,
          `platform/${entry.table}`,
          sql.table(entry.table) as never,
          entry.table === "member_dashboard"
            ? (row) => ofSomeoneHere(row) && validate(entry.table, row)
            : entry.table === "workspace"
              ? (row) => {
                  validate(entry.table, row);
                  links.push({
                    id: row.id as string,
                    active: row.active_bundle_id as string | null,
                    linked: row.linked_workspace_id as string | null,
                  });
                  row.active_bundle_id = null;
                  row.linked_workspace_id = null;
                  // The instance it came from may still be running. Two must not both act.
                  row.triggers_paused = true;
                }
              : (row) => {
                  if (entry.table === "bundle" && !("console_changes" in row)) {
                    versionsUnmarked = true;
                  }
                  // Nothing waits here, and the run it waited for can be in a later batch.
                  if (entry.table === "model_run") row.waiting_for = null;
                  // A domain was proved to the instance it came from. It is proved again here, and
                  // another tenant here may have proved it.
                  if (entry.table === "identity_domain") {
                    row.verified_at = null;
                    row.checked_at = null;
                    row.check_error = null;
                  }
                  return validate(entry.table, row);
                },
          // An instance keeps a tenant's audit entries when the tenant is deleted. If the
          // tenant comes back, the entries it brings that are already here are the same ones.
          entry.keep === true,
          // The audit log is kept a month to a partition: each month the entries bring needs
          // its own, or they would sit apart and never age out.
          entry.table === "audit_entry"
            ? async (rows) => {
                const months = new Set(
                  rows
                    .map((row) => new Date(String(row.occurred_at)))
                    .filter((at) => !Number.isNaN(at.getTime()))
                    .map((at) => at.toISOString().slice(0, 7)),
                );
                for (const month of months) {
                  await sql`select audit_partition(${`${month}-01T00:00:00Z`}::timestamptz)`.execute(
                    trx,
                  );
                }
              }
            : undefined,
        );
      }
      // As the upgrade of an instance does for its own versions.
      if (versionsUnmarked) await sql`select mark_unknown_versions(${tenantId}::uuid)`.execute(trx);
      // Nothing here may point at another tenant's rows: a role is this tenant's own or one
      // every tenant has, and who or what a binding or a link names is in this export.
      const stray = await sql<{ what: string }>`
        select 'a binding names a role that is not of this tenant or built in' as what
        from binding b where b.tenant_id = ${tenantId}
          and not exists (
            select 1 from role r where r.id = b.role_id
              and (r.tenant_id = ${tenantId} or (r.tenant_id is null and r.name <> ${INSTANCE_ONLY_ROLE}))
          )
        union all
        select 'a binding names someone the export does not list' from binding b
          where b.tenant_id = ${tenantId}
            and ((b.principal_type = 'member' and not (b.principal_id = any(${[...memberIds]}::uuid[])))
              or (b.principal_type = 'group' and not exists (
                select 1 from principal_group g where g.id = b.principal_id and g.tenant_id = ${tenantId}))
              or (b.principal_type = 'service_account' and not exists (
                select 1 from service_account s where s.id = b.principal_id and s.tenant_id = ${tenantId}))
              or (b.principal_type = 'end_user' and not exists (
                select 1 from end_user u where u.id = b.principal_id and u.tenant_id = ${tenantId}))
              or (b.principal_type = 'end_user_group' and not exists (
                select 1 from end_user_group g where g.id = b.principal_id and g.tenant_id = ${tenantId})))
        union all
        select 'a row names an identity provider that is not of this tenant' from (
          select provider_id from identity_domain where tenant_id = ${tenantId}
          union all select provider_id from identity_link where tenant_id = ${tenantId}
          union all select provider_id from identity_group_map where tenant_id = ${tenantId}
          union all select provider_id from scim_user where tenant_id = ${tenantId}
          union all select provider_id from scim_group where tenant_id = ${tenantId}
        ) p
          where not exists (
            select 1 from identity_provider ip where ip.id = p.provider_id and ip.tenant_id = ${tenantId})
        union all
        select 'a binding names a resource that is not in this export' from binding b
          where b.tenant_id = ${tenantId}
            and ((b.resource_id is not null
                  and not exists (select 1 from resource r where r.id = b.resource_id and r.tenant_id = ${tenantId}))
              or (b.source_resource_id is not null
                  and not exists (select 1 from resource r where r.id = b.source_resource_id and r.tenant_id = ${tenantId})))
        limit 1
      `.execute(trx);
      if (stray.rows[0]) throw refuse(`The export is refused: ${stray.rows[0].what}.`);
      // An account already here that the archive puts in this tenant gains a place. If nobody has
      // proved it, what could sign in as it ends, as when any tenant's admin adds it; one its owner
      // proved is left as it is. The import never marks an account proved.
      for (const [accountId, had] of hadAPlace) {
        const joined = await trx
          .selectFrom("tenant_member")
          .select("member_id")
          .where("tenant_id", "=", tenantId)
          .where("member_id", "=", accountId)
          .executeTakeFirst();
        if (joined) await startOverIfUnproved(trx, audit, accountId, had);
      }
      for (const link of links) {
        if (link.active !== null && !seenIds("bundle").has(link.active)) {
          throw refuse("The export is refused: a workspace names a bundle that is not in it.");
        }
        await trx
          .updateTable("workspace")
          .set({ active_bundle_id: link.active, linked_workspace_id: link.linked })
          .where("id", "=", link.id)
          .execute();
      }

      // What a trigger source gave belongs to the instance it was given on, which may pass it on yet.
      await trx
        .updateTable("run")
        .set({ relay_pending_since: null })
        .where("tenant_id", "=", tenantId)
        .where("relay_pending_since", "is not", null)
        .execute();

      // Counters the database keeps for itself move past every number that just arrived.
      const counters = await sql<{ table: string; column: string }>`
        select table_name as "table", column_name as "column" from information_schema.columns
        where table_schema = 'public' and is_identity = 'YES'
      `.execute(trx);
      for (const counter of counters.rows) {
        if (!OWNED_TABLES.some((entry) => entry.table === counter.table)) continue;
        await sql`
          select setval(
            pg_get_serial_sequence(${counter.table}, ${counter.column}),
            greatest(
              nextval(pg_get_serial_sequence(${counter.table}, ${counter.column})),
              (select coalesce(max(${sql.ref(counter.column)}), 0) from ${sql.table(counter.table)})
            )
          )
        `.execute(trx);
      }

      // History is a record here, not work to resume: whatever was unfinished is closed.
      // A model run whose database had not said if it kept the rows (decision 0014 §3) cannot be
      // asked about here: the export holds no such answer. It is closed as not known.
      await sql`
        update model_run set status = 'cancelled', finished_at = now(), backend_pid = null,
          error = ${JSON.stringify({
            code: NOT_KNOWN.code,
            message: `${UNFINISHED} Volvel does not know if its rows were saved. ${LOOK_FIRST}`,
          })}::jsonb
        where tenant_id = ${tenantId} and status in ('queued', 'running')
          and error->>'code' = ${ASKING}
      `.execute(trx);
      await sql`update model_run set input_marks = null, table_marks = null
        where tenant_id = ${tenantId} and input_marks is not null`.execute(trx);
      const closed = new Map<string, number>();
      for (const entry of OWNED_TABLES) {
        for (const rule of CLOSED_ON_IMPORT[entry.table] ?? []) {
          const done = await sql`
            update ${sql.table(entry.table)} as t
            set status = ${rule.closed}, ${sql.ref(rule.ended)} = now()
              ${rule.why ? sql`, ${sql.ref(rule.why.column)} = ${JSON.stringify(rule.why.value(UNFINISHED))}::jsonb` : sql``}
            where ${entry.ofTenant(tenantId)} and t.status in (${sql.join(rule.open)})
          `.execute(trx);
          closed.set(
            entry.table,
            (closed.get(entry.table) ?? 0) + Number(done.numAffectedRows ?? 0n),
          );
        }
      }

      // Custom tables: their catalog, then each table as the catalog describes it, then its rows.
      const { db: data, store } = await kernel.data.withinLocation(trx, location);
      if (location !== null) await clearLeftBehind(data, location, tenantId, [...workspaceIds]);
      const tableKeys = new Set<string>();
      await load(data, "data/catalog/data_table", sql.table("data_table") as never, (row) => {
        validate("data_table", row);
        if (typeof row.physical_name !== "string" || !IDENTIFIER.test(row.physical_name)) {
          throw refuse("The export is refused: a custom table has a name that is not allowed.");
        }
        // Its row rules are compiled into SQL once its rows are in: held to the rules' schema.
        if (validateJson(storedTablePolicySchema, row.policy, "/policy", true).length > 0) {
          throw refuse("The export is refused: a custom table has row rules that are not valid.");
        }
        tableKeys.add(`${row.workspace_id}/${row.physical_name}`);
      });
      await load(data, "data/catalog/data_column", sql.table("data_column") as never, (row) => {
        if (
          !seenIds("data_table").has(String(row.table_id)) ||
          typeof row.physical_name !== "string" ||
          !IDENTIFIER.test(row.physical_name) ||
          !(COLUMN_TYPES as readonly string[]).includes(String(row.type))
        ) {
          throw refuse("The export is refused: a custom column is not one of a table in it.");
        }
      });
      for (const path of checked.byPath.keys()) {
        const custom = /^data\/([^/]+)\/([^/]+)\.\d{4}\.jsonl$/.exec(path);
        if (custom && custom[1] !== "catalog" && !tableKeys.has(`${custom[1]}/${custom[2]}`)) {
          throw refuse(`The export is refused: ${path} is a table its catalog does not have.`);
        }
      }
      const indexes = new Map<string, Map<string, string[][]>>();
      // A merge model's key is held unique by an index of its own (decision 0013, section 5); a
      // history model's among its current versions (decision 0020 §12), since a full index over
      // its versions would be refused.
      const keys = new Map<string, Map<string, TableKey>>();
      const definitions = await trx
        .selectFrom("resource")
        .select(["workspace_id", "kind", "path", "body"])
        .where("tenant_id", "=", tenantId)
        .where("kind", "in", ["table", MODEL_KIND])
        .execute();
      for (const definition of definitions) {
        const ofWorkspace = indexes.get(definition.workspace_id) ?? new Map();
        const body = definition.body as {
          indexes?: string[][];
          writeMode?: string;
          mergeKey?: string[];
          incremental?: { by: string };
        };
        // A model's table keeps its own indexes too: one on an incremental model's `by`.
        ofWorkspace.set(
          definition.path,
          definition.kind === MODEL_KIND ? modelIndexes(body) : (body.indexes ?? []),
        );
        indexes.set(definition.workspace_id, ofWorkspace);
        const key =
          definition.kind === MODEL_KIND
            ? modelKey(body as Pick<ModelBody, "writeMode" | "mergeKey">)
            : null;
        if (key) {
          const keyed = keys.get(definition.workspace_id) ?? new Map();
          keyed.set(definition.path, key);
          keys.set(definition.workspace_id, keyed);
        }
      }
      const heldModels: ImportReport["heldModels"] = [];
      for (const workspace of manifest.workspaces) {
        const catalog = await restoreStructure(data, store.role, workspace.id);
        for (const table of catalog) {
          const columns = table.columns.map((column) => column.physicalName);
          await load(
            data,
            `data/${workspace.id}/${table.physicalName}`,
            sql.id(workspaceSchema(workspace.id), table.physicalName),
            undefined,
            false,
            // An export made before 0.15.0 holds one column of a table that has a column named t.
            async (rows) => {
              if (rows.every((row) => isWholeRow(row, columns))) return;
              throw refuse(
                `The export is refused: it does not hold every column of the table "${table.name}" in the workspace "${workspace.slug}". Make a new export of the tenant, then import that file.`,
              );
            },
          );
        }
        if (catalog.length > 0) {
          await restoreRules(
            data,
            store.role,
            workspace.id,
            indexes.get(workspace.id) ?? new Map(),
            keys.get(workspace.id) ?? new Map(),
          );
        }
        // Tables count their writes from the start again here, so what the models had read is
        // written in this instance's counts, and no run's own count from there is compared (#1182).
        const held = await markCopied(
          { db: trx, data },
          workspace.id,
          manifest.modelInputs?.[workspace.id] ?? {},
        );
        heldModels.push(...held.map((model) => ({ workspace: workspace.slug, model })));
      }

      // Bundles, files and large payloads go to this instance's object store under the same keys.
      // Only what the loaded rows name comes in, and nothing that is stored already is
      // replaced or, if the import fails, removed: that belongs to someone else.
      const incoming = [...checked.byPath.values()].filter((entry) =>
        entry.path.startsWith("objects/"),
      );
      const offered = new Set(incoming.map((entry) => entry.path.slice("objects/".length)));
      for (const key of offered) {
        if (!named.has(key)) {
          throw refuse(`The export is refused: the object ${key} is not named by any row in it.`);
        }
      }
      for (const key of named) {
        if (!offered.has(key)) {
          throw refuse(`The export is refused: a row names the object ${key}, which is not in it.`);
        }
      }
      // Every file is this tenant's own, by the checks above. A tenant that was deleted here may
      // come back under the keys it had, and another import of it may have failed just now: files
      // of it that are still to be removed are taken back before the store is asked.
      // One that lost its connection can be writing its entries down at this moment: they are
      // waited for, because only then they can be taken back.
      const turn = sql`select pg_advisory_xact_lock(hashtext(${`import-files:${tenantId}`}))`;
      await kernel.db.transaction().execute((own) => turn.execute(own));
      const taken = await takeBackObjects(trx, [...offered]);
      if (!taken) {
        throw conflict(
          "Files of this tenant are being removed at this moment, so nothing was imported. Try again in a few minutes.",
        );
      }
      // One object at a time is in memory: first every object is checked against what is stored
      // here, then the new ones are read again and written. Nothing is written until all agree.
      const fresh: TarIndexEntry[] = [];
      for (const entry of incoming) {
        const key = entry.path.slice("objects/".length);
        // A bundle is deployed again from what is stored: held to the shape an upload is, and
        // its tables and models to their kinds' schemas, as a deploy holds them.
        const digest = bundleKeys.get(key);
        if (digest !== undefined && !validBundle(kernel, await tarRead(file, entry), digest)) {
          throw refuse(`The export is refused: the bundle ${key} is not a valid bundle.`);
        }
        const stored = await kernel.storage.find(key);
        if (stored === undefined) {
          fresh.push(entry);
        } else if (!stored.equals(await tarRead(file, entry))) {
          throw refuse(
            `The export is refused: the object ${key} is already stored here with other content.`,
          );
        }
      }
      const objects = incoming.length;
      written.push(...fresh.map((entry) => entry.path.slice("objects/".length)));
      // Written down before they are stored: when Volvel stops part way, they are removed later.
      // One that was taken back needs no new entry: its old one is there again if this rolls back.
      const expected = written.filter((key) => !taken.has(key));
      if (expected.length > 0) {
        await kernel.db.transaction().execute(async (own) => {
          await turn.execute(own);
          await expectObjects(own, expected);
          // Fails when the import lost its connection. Then another import of this tenant can have
          // brought these files in already, and nothing may be written down about them.
          await sql`select 1`.execute(trx);
        });
      }
      for (const entry of fresh) {
        const key = entry.path.slice("objects/".length);
        await kernel.storage.put(key, await tarRead(file, entry), "application/octet-stream");
      }

      // Count what arrived, and hold it against what the export says it holds.
      const counts: Record<string, number> = {};
      const count = async (db: Trx, name: string, query: ReturnType<typeof sql>) => {
        const result = await sql<{
          n: string;
        }>`select count(*) as n from (${query}) as counted`.execute(db);
        counts[name] = Number(result.rows[0]?.n ?? 0);
      };
      for (const entry of OWNED_TABLES) {
        if (!(entry.table in manifest.counts)) continue;
        await count(
          trx,
          entry.table,
          sql`select 1 from ${sql.table(entry.table)} as t where ${entry.ofTenant(tenantId)}`,
        );
      }
      await count(data, "data_table", sql`select 1 from data_table where tenant_id = ${tenantId}`);
      await count(
        data,
        "data_column",
        sql`select 1 from data_column where table_id in (select id from data_table where tenant_id = ${tenantId})`,
      );
      const tables = await data
        .selectFrom("data_table")
        .select(["workspace_id", "physical_name"])
        .where("tenant_id", "=", tenantId)
        .execute();
      for (const table of tables) {
        await count(
          data,
          `${table.workspace_id}/${table.physical_name}`,
          sql`select 1 from ${sql.id(workspaceSchema(table.workspace_id), table.physical_name)}`,
        );
      }
      counts.member = members.length;
      const kept = new Set<string>(
        OWNED_TABLES.filter((entry) => entry.keep).map((entry) => entry.table),
      );
      for (const [name, expected] of Object.entries(manifest.counts)) {
        // Of what is never deleted there may be more here than the export brought, never less.
        // Rows left out on purpose (links of accounts already here) are counted as arrived.
        const here = (counts[name] ?? 0) + (leftOut.get(name) ?? 0);
        const arrived = kept.has(name) ? here >= expected : here === expected;
        if (!arrived) {
          throw new HttpError(
            500,
            "import_incomplete",
            `The import was undone: ${name} should have ${expected} rows and has ${counts[name] ?? 0}.`,
          );
        }
        // The report counts what the file brought. A table that is never deleted may hold older
        // rows of the same tenant (its audit entries, when it was here before), which the file did
        // not bring: the same file would otherwise report more rows the second time it is imported.
        if (kept.has(name)) counts[name] = expected;
      }

      // The instance the tenant came from tells of its failures: one that ended just before the
      // export is not told of again here.
      for (const table of ["run", "flow_run", "pipeline_run"]) {
        await sql`update ${sql.table(table)} set alert = '{"none": true}'::jsonb || coalesce(alert, '{}'::jsonb)
          where tenant_id = ${tenantId} and status = 'failed' and ${NOT_SETTLED}`.execute(trx);
      }

      // The tenant came from another instance, which may still be pushing to the same
      // branches. Sync stays off here until someone looks at the repository's settings.
      await trx
        .updateTable("git_repository")
        .set({ paused: true })
        .where("tenant_id", "=", tenantId)
        .execute();

      // The assistant keeps its sealed key and arrives turned off, so a copy spends nothing at
      // the provider until a tenant admin turns it on here.
      await trx
        .updateTable("tenant_assistant")
        .set({ enabled: false })
        .where("tenant_id", "=", tenantId)
        .execute();

      // A provider was told the addresses of the instance the tenant came from. They are
      // confirmed again here.
      await trx
        .updateTable("identity_provider")
        .set({ paused: true })
        .where("tenant_id", "=", tenantId)
        .execute();

      // From this commit on, rows name these files.
      if ((await keepObjects(trx, expected)).size < expected.length) throw filesWent();

      const result: ImportReport = {
        tenant: { id: tenantId, slug, name: manifest.tenant.name, dataLocation: location },
        counts,
        members: {
          created,
          linked: members.length - created,
          withPassword,
          withoutPassword: created - withPassword,
        },
        objects,
        cancelled: {
          runs: closed.get("run") ?? 0,
          flowRuns: closed.get("flow_run") ?? 0,
          pipelineRuns: closed.get("pipeline_run") ?? 0,
        },
        pausedWorkspaces: links.length,
        heldModels,
        notCarried: manifest.notCarried,
        leftOut: leftOutNote(
          [...leftOutPeople].map((id) => emailHere.get(id) ?? id).sort(),
          leftOut,
        ),
      };
      await audit({
        action: "tenant.imported",
        targetType: "tenant",
        targetId: tenantId,
        tenantId,
        details: {
          slug,
          dataLocation: location,
          exportedAt: manifest.exportedAt,
          fromCoreVersion: manifest.coreVersion,
          history: manifest.history,
          members: result.members,
          ...(heldModels.length > 0 ? { heldModels } : {}),
          keepSignIns: options.keepSignIns === true,
          // Sign-in links and pushed records of accounts already here, which were not brought in.
          ...(result.leftOut ? { leftOut: result.leftOut } : {}),
          objects,
          rows: Object.values(counts).reduce((sum, n) => sum + n, 0),
        },
      });
      return result;
    });
    kernel.data.forgetTenant(tenantId);
    return report;
  } catch (error) {
    // What reached the object store belongs to nothing, unless the commit went through and what
    // came after it failed. Then the files have no entry any more, and stay.
    await removeUnkept(kernel, written);
    throw error;
  } finally {
    await file.close();
  }
}
