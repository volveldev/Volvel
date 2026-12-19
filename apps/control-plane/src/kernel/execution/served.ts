import { createHash } from "node:crypto";
import { sql } from "@volvel/db";
import type { Db, Trx } from "../audit.js";
import { heldEntraTokens } from "../data/entra.js";
import { sourceSecrets } from "../data/sources.js";
import { HttpError } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { pathNow } from "../resolve.js";
import { revealSecret } from "../secrets.js";
import { readConnection, readGroupMember } from "./bindings.js";
import { walkJson } from "./json-walk.js";
import { BUILD_SLICE_MS } from "./known-matcher.js";
import { storedTokens } from "./oauth.js";
import {
  boundedKnown,
  isSecretKey,
  joinKnown,
  type Known,
  maskFor,
  prepareKnown,
} from "./redact.js";
import { isModelWork, runnable } from "./runs.js";
import { openRow } from "./sealed.js";

/** What identifies a run for finding what it was served. */
export interface ServedRun {
  tenant_id: string;
  workspace_id: string;
  bundle_id: string;
  script_path: string;
  trigger_type: string;
  trigger_detail: Record<string, unknown>;
  /** Set for a code model's run (decision 0017): what it was served is its model's `uses`. */
  model_run_id?: string | null;
}

/**
 * Values under secret-named keys of a connection's settings, to 64 levels deep and 100,000
 * values. False when there was more: settings are refused past half of that when written
 * (`checkConfigShape`), so only settings written before are cut.
 */
function secretSettings(config: unknown, out: string[]): boolean {
  return walkJson(
    config,
    (value, key) => {
      if (typeof value === "string" && key !== undefined && isSecretKey(key)) out.push(value);
    },
    { depth: 64, nodes: 100_000 },
  ).whole;
}

/** Where secret values are held: one workspace, or every workspace of a tenant. */
export interface HeldPlace {
  tenantId: string;
  /** Every workspace of the tenant when absent. */
  workspaceId?: string | undefined;
}

/** The most rows of one kind read for masking. Past it, the rest are not masked, and the log says so. */
const HELD_ROWS = 10_000;

/**
 * Below this many characters, a value a workspace holds is not looked for in what is shown: a
 * value as short as `2026` or `1` would mask dates and counts everywhere. The run's own served
 * values are still masked, the short ones as whole words (`servedValues`).
 */
const HELD_SHORTEST = 8;

/**
 * The most characters one workspace's values take with their forms, to be looked for inside
 * texts. Past it the largest values are left out (and the log says so) rather than every text
 * masked whole. A value longer than `FORMS_LIMIT` counts as it is and by its long lines.
 */
const HELD_CHARS_LIMIT = 4 * 1024 * 1024;

/** About how many bytes a character looked for takes, ready to mask with. */
const BYTES_PER_CHAR = 25;

/**
 * The most bytes the cache of one tenant's workspaces holds: two workspaces at the limit. Past
 * it, the tenant's own least recent workspace goes first, so one tenant does not push out
 * another's.
 */
const TENANT_BYTES_LIMIT = 2 * HELD_CHARS_LIMIT * BYTES_PER_CHAR;

/**
 * The most bytes the cache of every workspace's values holds, about 330 MB: room for three
 * workspaces at the limit and many small ones. Past it, the least recent workspace of the tenant
 * that holds the most goes first.
 */
const CACHE_BYTES_LIMIT = (3 * HELD_CHARS_LIMIT + 1024 * 1024) * BYTES_PER_CHAR;

/**
 * The most values added to a workspace's set since it was last made whole. A write adds its new
 * values to the set made before (one small matcher), and does not make the whole set again.
 */
const ADDED_MOST = 256;

/** A workspace's values made into known values: the values (by digest), and their forms. */
interface HeldSet {
  values: ReadonlySet<string>;
  known: Known;
  /** The characters looked for inside texts. */
  chars: number;
  /** About what it takes in memory, ready to mask with. */
  bytes: number;
}

interface HeldEntry {
  tenantId: string;
  /** What the rows were when they were read: changed by any write to them. */
  fingerprint: string;
  /** The Entra tokens held in memory for its data sources when it was made. */
  entra: string;
  sources: string[];
  /** What is masked: `base`, and the values added since it was made. */
  known: Known;
  /** The set last made whole. Values since removed stay in it until it is made again. */
  base: HeldSet;
  chars: number;
  bytes: number;
}

/** Each workspace's values, prepared once, by workspace. Map order is the least recent first. */
const heldCache = new Map<string, HeldEntry>();
let cachedBytes = 0;
const tenantBytes = new Map<string, number>();
/** The values being read for a workspace, by workspace and fingerprint: read once for all. */
const building = new Map<string, Promise<Known>>();

function drop(workspaceId: string, entry: HeldEntry) {
  heldCache.delete(workspaceId);
  cachedBytes -= entry.bytes;
  const left = (tenantBytes.get(entry.tenantId) ?? 0) - entry.bytes;
  if (left > 0) tenantBytes.set(entry.tenantId, left);
  else tenantBytes.delete(entry.tenantId);
}

/** The least recent workspace of a tenant, but `but`. */
function leastOf(tenantId: string, but: string): [string, HeldEntry] | undefined {
  for (const [id, one] of heldCache) if (one.tenantId === tenantId && id !== but) return [id, one];
  return undefined;
}

function keep(workspaceId: string, entry: HeldEntry) {
  const old = heldCache.get(workspaceId);
  if (old) drop(workspaceId, old);
  heldCache.set(workspaceId, entry);
  cachedBytes += entry.bytes;
  tenantBytes.set(entry.tenantId, (tenantBytes.get(entry.tenantId) ?? 0) + entry.bytes);
  // The tenant's own first.
  while ((tenantBytes.get(entry.tenantId) ?? 0) > TENANT_BYTES_LIMIT) {
    const least = leastOf(entry.tenantId, workspaceId);
    if (!least) break;
    drop(...least);
  }
  // Then from the tenant that holds the most.
  while (cachedBytes > CACHE_BYTES_LIMIT) {
    let most: string | undefined;
    for (const [tenantId, bytes] of tenantBytes) {
      if (!most || bytes > (tenantBytes.get(most) ?? 0)) most = tenantId;
    }
    const least = most ? leastOf(most, workspaceId) : undefined;
    if (!least) break;
    drop(...least);
  }
}

/** Forgets every workspace's values: for tests. */
export function forgetHeld() {
  heldCache.clear();
  building.clear();
  tenantBytes.clear();
  cachedBytes = 0;
}

/**
 * What the secret rows of a workspace are now, in one short text: their count, and a digest of
 * their sealed values and settings. Any write to them (a new secret, a rotated credential, a
 * refreshed OAuth token, a removed binding) changes it. Read-only.
 */
async function fingerprintOf(db: Db | Trx, workspaceId: string): Promise<string> {
  const row = await sql<{ print: string }>`
    select concat_ws('|',
      (select count(*) || ':' || coalesce(md5(string_agg(id || md5(ciphertext), ',' order by id)), '')
         from secret where workspace_id = ${workspaceId}),
      (select count(*) || ':' || coalesce(md5(string_agg(id || md5(coalesce(credential, ''::bytea))
         || md5(coalesce(oauth_tokens, ''::bytea)) || md5(config::text), ',' order by id)), '')
         from connection_binding where workspace_id = ${workspaceId}),
      (select count(*) || ':' || coalesce(md5(string_agg(id || md5(coalesce(credential, ''::bytea))
         || md5(config::text), ',' order by id)), '')
         from connection_group_member where workspace_id = ${workspaceId}),
      (select count(*) || ':' || coalesce(md5(string_agg(id || md5(coalesce(credential, ''::bytea))
         || md5(config::text), ',' order by id)), '')
         from data_source_binding where workspace_id = ${workspaceId})
    ) as print`.execute(db);
  return row.rows[0]?.print ?? "";
}

/**
 * Every secret value a workspace holds: its secrets, its connections' credentials, secret
 * settings and tokens, its connection groups' credentials, and its data sources' passwords and
 * tokens. Read only: nothing is sealed again, and the tenant's key is read, never made, so it is
 * safe inside a transaction. A row that cannot be opened with the tenant's key is not served
 * either, and is passed over; `whole` says whether every row was read. A read that fails throws:
 * the caller masks by the set made before, or refuses (`heldKnown`), never by nothing.
 */
async function heldValues(
  kernel: Kernel,
  db: Db | Trx,
  place: { tenantId: string; workspaceId: string },
): Promise<{ values: string[]; sources: string[]; whole: boolean }> {
  const values: string[] = [];
  const sources: string[] = [];
  /** Every row was read: none past the limit, and no read failed. */
  let whole = true;
  const { tenantId, workspaceId } = place;
  const full = (kind: string, rows: unknown[]) => {
    if (rows.length >= HELD_ROWS) {
      whole = false;
      kernel.log.warn(
        { tenantId, workspaceId, kind, rows: HELD_ROWS },
        "a workspace holds more secret rows than are read for masking: the rest are not masked",
      );
    }
  };
  try {
    const wrapped = await db
      .selectFrom("tenant_key")
      .select("wrapped_key")
      .where("tenant_id", "=", tenantId)
      .executeTakeFirst();
    // No key: nothing was ever sealed for the tenant.
    if (!wrapped) return { values, sources, whole };
    const key = kernel.vault.unwrapTenantKey(tenantId, wrapped.wrapped_key);
    /**
     * What a row keeps sealed. One that no name opens is not served either: passed over. Any
     * other failure (the database) throws, and the row is passed over as not read (`row`).
     */
    const open = async (
      kind: Parameters<typeof openRow>[2],
      row: Parameters<typeof openRow>[3],
      sealed: Buffer,
      what?: string,
    ) => {
      try {
        return await openRow(kernel, db, kind, row, sealed, what, { key, readOnly: true });
      } catch (error) {
        if (error instanceof HttpError && error.problemCode === "connection_unusable") {
          return undefined;
        }
        throw error;
      }
    };
    /**
     * Its settings' secret values. Settings cut short read the same each time, so the set is
     * kept: the log says so.
     */
    const settings = (config: unknown, kind: string, id: string) => {
      if (!secretSettings(config, values)) {
        kernel.log.warn(
          { tenantId, workspaceId, kind, id },
          "a binding's settings are too deep or too large: values past the limit are not masked",
        );
      }
    };
    /** One row read: one that fails is passed over, the log says so, and the set is not whole. */
    const row = async (kind: string, id: string, read: () => Promise<void>) => {
      try {
        await read();
      } catch (error) {
        notWhole(kind, id, error);
      }
    };
    const notWhole = (kind: string, id: string, why: unknown) => {
      whole = false;
      kernel.log.warn(
        { tenantId, workspaceId, kind, id, err: why },
        "a row of a workspace's secret values could not be read for masking: it is not masked",
      );
    };

    const secretRows = await db
      .selectFrom("secret")
      .select(["name", "ciphertext"])
      .where("tenant_id", "=", tenantId)
      .where("workspace_id", "=", workspaceId)
      .limit(HELD_ROWS)
      .execute();
    full("secret", secretRows);
    let since = performance.now();
    for (const one of secretRows) {
      if (performance.now() - since >= BUILD_SLICE_MS) {
        await new Promise((resolve) => setImmediate(resolve));
        since = performance.now();
      }
      try {
        values.push(
          kernel.vault.decrypt(key, { tenantId, workspaceId, name: one.name }, one.ciphertext),
        );
      } catch {
        // Not readable with the tenant's key: not served either, nothing to mask it by.
      }
    }

    const connections = await db
      .selectFrom("connection_binding")
      .select(["id", "path", "config", "credential", "oauth_tokens"])
      .where("tenant_id", "=", tenantId)
      .where("workspace_id", "=", workspaceId)
      .limit(HELD_ROWS)
      .execute();
    full("connection_binding", connections);
    for (const one of connections) {
      await row("connection_binding", one.id, async () => {
        const at = { tenantId, workspaceId, rowId: one.id, path: one.path };
        if (one.credential) {
          const opened = await open("connection", at, one.credential);
          if (opened) values.push(opened);
        }
        settings(one.config, "connection_binding", one.id);
        if (one.oauth_tokens) {
          const opened = await open("connection-oauth", at, one.oauth_tokens, "connection");
          let tokens: Record<string, unknown> = {};
          try {
            tokens = opened ? (JSON.parse(opened) as Record<string, unknown>) : {};
          } catch {
            // Not tokens: nothing to mask.
          }
          for (const token of [tokens.accessToken, tokens.refreshToken]) {
            if (typeof token === "string") values.push(token);
          }
        }
      });
    }

    const members = await db
      .selectFrom("connection_group_member")
      .select(["id", "group_path", "key", "config", "credential"])
      .where("tenant_id", "=", tenantId)
      .where("workspace_id", "=", workspaceId)
      .limit(HELD_ROWS)
      .execute();
    full("connection_group_member", members);
    for (const one of members) {
      await row("connection_group_member", one.id, async () => {
        settings(one.config, "connection_group_member", one.id);
        if (!one.credential) return;
        const opened = await open(
          "connection-group-member",
          { tenantId, workspaceId, rowId: one.id, path: one.group_path, key: one.key },
          one.credential,
        );
        if (opened) values.push(opened);
      });
    }

    const bound = await db
      .selectFrom("data_source_binding")
      .select(["id", "path", "config", "credential"])
      .where("tenant_id", "=", tenantId)
      .where("workspace_id", "=", workspaceId)
      .limit(HELD_ROWS)
      .execute();
    full("data_source_binding", bound);
    for (const one of bound) {
      sources.push(one.id);
      await row("data_source_binding", one.id, async () => {
        settings(one.config, "data_source_binding", one.id);
        if (!one.credential) return;
        const opened = await open(
          "data-source",
          { tenantId, workspaceId, rowId: one.id, path: one.path },
          one.credential,
          "password",
        );
        if (opened) values.push(opened);
      });
    }
  } catch (error) {
    kernel.log.warn({ err: error }, "the secret values a workspace holds could not all be read");
    throw error;
  }
  return { values, sources, whole };
}

/** The Entra tokens held in memory now for a workspace's data sources. */
const entraOf = (sources: string[]) => sources.flatMap((id) => heldEntraTokens(id));

/** Values as the cache keeps them: their digests, not the values. Made a few at a time. */
async function digestsOf(values: string[]): Promise<string[]> {
  const out: string[] = [];
  let since = performance.now();
  for (const value of values) {
    if (performance.now() - since >= BUILD_SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      since = performance.now();
    }
    out.push(createHash("sha256").update(value).digest("base64"));
  }
  return out;
}

/**
 * Values made into known values with every form `maskFor` gives with `encoded`, the smallest
 * first: past `room` characters, the largest are left out. Made a few values at a time, so the
 * event loop is not held for long.
 */
async function heldSet(
  values: string[],
  digests: ReadonlySet<string>,
  room: number,
): Promise<HeldSet & { left: number; failed: number }> {
  const kept: string[] = [];
  let chars = 0;
  let left = 0;
  let failed = 0;
  let since = performance.now();
  for (const value of [...values].sort((a, b) => a.length - b.length)) {
    if (performance.now() - since >= BUILD_SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      since = performance.now();
    }
    // Past the room, a value is left out before its forms are made.
    if (chars + value.length > room) {
      left++;
      continue;
    }
    let forms: readonly string[];
    try {
      forms = maskFor([value], { encoded: true });
    } catch {
      // Its forms could not be made: it is looked for as it is, and the log says so.
      failed++;
      forms = [value];
    }
    const size = forms.reduce((sum, form) => sum + form.length, 0);
    if (chars + size > room) {
      left++;
      continue;
    }
    chars += size;
    kept.push(...forms);
  }
  const known = boundedKnown([...new Set(kept)].sort((a, b) => b.length - a.length));
  await prepareKnown(known);
  return {
    values: digests,
    known,
    chars,
    bytes: chars * BYTES_PER_CHAR,
    left,
    failed,
  };
}

/** Reads a workspace's values, and keeps what they make when every row was read. */
async function buildHeld(
  kernel: Kernel,
  db: Db | Trx,
  place: { tenantId: string; workspaceId: string },
  fingerprint: string,
  before: HeldEntry | undefined,
): Promise<Known> {
  const { values, sources, whole } = await heldValues(kernel, db, place);
  const entra = entraOf(sources);
  const long = [...new Set([...values, ...entra])].filter((value) => value.length >= HELD_SHORTEST);
  const base = before?.base;
  const digests = await digestsOf(long);
  const now = new Set(digests);
  const added = base ? long.filter((_, index) => !base.values.has(digests[index] as string)) : long;
  let gone = 0;
  if (base) for (const value of base.values) if (!now.has(value)) gone++;
  let entry: Omit<HeldEntry, "tenantId" | "fingerprint" | "entra" | "sources">;
  let left: number;
  let failed: number;
  if (base && added.length <= ADDED_MOST && gone <= Math.max(ADDED_MOST, base.values.size / 4)) {
    // The set made before, and a small one of what was added since.
    const more = await heldSet(added, new Set(), HELD_CHARS_LIMIT - base.chars);
    left = more.left;
    failed = more.failed;
    entry = {
      base,
      known: joinKnown(base.known, more.known),
      chars: base.chars + more.chars,
      bytes: base.bytes + more.bytes,
    };
  } else {
    const made = await heldSet(long, now, HELD_CHARS_LIMIT);
    left = made.left;
    failed = made.failed;
    entry = { base: made, known: made.known, chars: made.chars, bytes: made.bytes };
  }
  if (left > 0) {
    kernel.log.warn(
      { tenantId: place.tenantId, workspaceId: place.workspaceId, left },
      "a workspace's secret values are too large to all be masked: the largest are not",
    );
  }
  if (failed > 0) {
    kernel.log.warn(
      { tenantId: place.tenantId, workspaceId: place.workspaceId, failed },
      "some of a workspace's secret values are masked only as they are: their forms could not be made",
    );
  }
  // A read that stopped short is used once, and read again next time.
  // An entry larger than a tenant's room is used for this read, and not kept.
  if (whole && entry.bytes <= TENANT_BYTES_LIMIT) {
    keep(place.workspaceId, {
      ...entry,
      tenantId: place.tenantId,
      fingerprint,
      entra: entra.join("\n"),
      sources,
    });
  }
  return entry.known;
}

/**
 * Every value one workspace holds (`heldValues`), as known values ready to mask with: each value
 * of at least `HELD_SHORTEST` characters, in every form `maskFor` gives with `encoded`. Kept
 * between calls, and read again when the workspace's secret rows change, before anything is
 * masked with them: a value just written is masked in the next answer. Reads that happen at once
 * share one read. Read only, so it is safe inside a transaction.
 */
export async function heldKnown(
  kernel: Kernel,
  db: Db | Trx,
  place: { tenantId: string; workspaceId: string },
): Promise<Known> {
  let fingerprint: string | undefined;
  try {
    fingerprint = await fingerprintOf(db, place.workspaceId);
    const cached = heldCache.get(place.workspaceId);
    if (cached && cached.fingerprint === fingerprint) {
      const entra = entraOf(cached.sources).join("\n");
      if (entra === cached.entra) {
        keep(place.workspaceId, cached);
        return cached.known;
      }
    }
    // Rows that read the same are the same values, whichever connection or transaction read them.
    const key = `${place.workspaceId}|${fingerprint}`;
    let made = building.get(key);
    if (!made) {
      made = buildHeld(kernel, db, place, fingerprint, cached).finally(() => building.delete(key));
      building.set(key, made);
    }
    return await made;
  } catch (error) {
    // Never nothing. The set made before, while the rows are as they were then (a token since
    // changed, a database that failed once); else no answer: a value added since is in no set.
    const before = heldCache.get(place.workspaceId);
    if (before && fingerprint !== undefined && before.fingerprint === fingerprint) {
      kernel.log.warn(
        { err: error, workspaceId: place.workspaceId },
        "the secret values a workspace holds could not be read: masked by those read before",
      );
      return before.known;
    }
    kernel.log.error(
      { err: error, workspaceId: place.workspaceId },
      "the secret values a workspace holds could not be read: nothing of it is shown",
    );
    throw maskingUnavailable();
  }
}

/**
 * What is answered when what a workspace holds could not be read, so nothing could be masked: a
 * `busy` answer, safe to send again.
 */
const maskingUnavailable = () =>
  new HttpError(
    503,
    "busy",
    "This is not shown, because Volvel could not read the secret values to hide in it. Try again in a moment.",
    undefined,
    { "retry-after": "5" },
  );

/**
 * What is masked in anything shown of a workspace, or of every workspace of a tenant: every value
 * it holds (`heldKnown`), and `also`, values of the one thing shown (what a run was served, the
 * secret-named fields of its payloads), masked as before, the short ones as whole words. The one
 * way a run, a step, a flow run, a log line or anything the assistant reads is masked, so the
 * console and the assistant mask alike.
 */
export async function knownIn(
  kernel: Kernel,
  db: Db | Trx,
  place: HeldPlace,
  also: Iterable<string | null | undefined> = [],
): Promise<Known> {
  const workspaces = place.workspaceId
    ? [place.workspaceId]
    : (
        await db
          .selectFrom("workspace")
          .select("id")
          .where("tenant_id", "=", place.tenantId)
          .execute()
      ).map((row) => row.id);
  // One at a time: `db` may be a transaction's one connection.
  const held: Known[] = [];
  for (const workspaceId of workspaces) {
    held.push(await heldKnown(kernel, db, { tenantId: place.tenantId, workspaceId }));
  }
  return joinKnown(...held, maskFor(also));
}

/**
 * What is masked in what a run shows (`knownIn`): every value its workspace holds, and the values
 * the worker was given for it, the secrets and credentials it declared (and, in a flow, was
 * handed), by the same rules the worker routes serve them by. Nothing here is stored:
 * a value is looked up when a text is shown or sent, so a rotated secret is masked as it is now
 * and the one it replaced is masked from lines that were written while it was current.
 * A served value that is no longer there (a connection since removed) masks less; a read that
 * fails stops the caller, so nothing is shown in clear.
 */
export async function servedValues(kernel: Kernel, db: Db | Trx, run: ServedRun): Promise<Known> {
  return knownIn(
    kernel,
    db,
    { tenantId: run.tenant_id, workspaceId: run.workspace_id },
    await servedStrings(kernel, db, run),
  );
}

/** What `servedValues` adds for one run, as the values themselves. */
export async function servedStrings(
  kernel: Kernel,
  db: Db | Trx,
  run: ServedRun,
): Promise<string[]> {
  const values: string[] = [];
  try {
    const bundle = await db
      .selectFrom("bundle")
      .select(["id", "storage_key"])
      .where("id", "=", run.bundle_id)
      .executeTakeFirst();
    const body = bundle
      ? await runnable(kernel, bundle, run.script_path, isModelWork(run))
      : undefined;
    const handed = (run.trigger_type === "flow" ? run.trigger_detail?.grants : undefined) as
      | { connections?: string[] }
      | undefined;
    const secrets = body?.uses.secrets ?? [];
    const connections = [
      ...new Set([...(body?.uses.connections ?? []), ...(handed?.connections ?? [])]),
    ];
    for (const name of secrets) {
      const value = await revealSecret(db, kernel.vault, {
        tenantId: run.tenant_id,
        workspaceId: run.workspace_id,
        name,
      }).catch(() => undefined);
      if (value) values.push(value);
    }
    for (const declared of connections) {
      values.push(
        ...(await connectionValues(kernel, db, run.tenant_id, run.workspace_id, declared)),
      );
    }
    // A connection group's members are read one at a time by key, so any may have been.
    for (const group of body?.uses.connectionGroups ?? []) {
      const now = await pathNow(db, run.workspace_id, group, "connection_group").catch(() => group);
      const members = await db
        .selectFrom("connection_group_member")
        .select("key")
        .where("workspace_id", "=", run.workspace_id)
        .where("group_path", "=", now)
        .limit(1000)
        .execute();
      for (const member of members) {
        const read = await readGroupMember(kernel, db, {
          tenantId: run.tenant_id,
          workspaceId: run.workspace_id,
          group: now,
          key: member.key,
        }).catch(() => undefined);
        if (read?.credential) values.push(read.credential);
      }
    }
  } catch (error) {
    // Not passed over: a value it was served could be shown in clear.
    kernel.log.warn({ err: error }, "a run's served values could not all be looked up");
    throw error;
  }
  return values;
}

/** The credential, secret settings and tokens of one connection, as the worker is handed them. */
export async function connectionValues(
  kernel: Kernel,
  db: Db | Trx,
  tenantId: string,
  workspaceId: string,
  declared: string,
): Promise<string[]> {
  const values: string[] = [];
  const id = {
    tenantId,
    workspaceId,
    path: await pathNow(db, workspaceId, declared, "connection").catch(() => declared),
  };
  const bound = await readConnection(kernel, db, id).catch(() => undefined);
  if (bound?.credential) values.push(bound.credential);
  if (bound) secretSettings(bound.config, values);
  if (bound?.oauth) values.push(...(await storedTokens(kernel, db, id).catch(() => [])));
  return values;
}

/** What a task was given: the one connection it names, or the one data source it reads. */
export async function taskValues(
  kernel: Kernel,
  db: Db | Trx,
  task: { tenant_id: string; workspace_id: string; request: Record<string, unknown> },
): Promise<Known> {
  const values: string[] = [];
  const connection = task.request.connection;
  if (typeof connection === "string") {
    values.push(
      ...(await connectionValues(kernel, db, task.tenant_id, task.workspace_id, connection)),
    );
  }
  const source = task.request.source;
  if (typeof source === "string") {
    const id = {
      tenantId: task.tenant_id,
      workspaceId: task.workspace_id,
      path: await pathNow(db, task.workspace_id, source, "data_source").catch(() => source),
    };
    // Its password or Entra secret, and the token it was served (decision 0025 §5). Entra is not
    // asked for one here.
    values.push(...(await sourceSecrets(kernel, db, id).catch(() => [])));
  }
  return knownIn(kernel, db, { tenantId: task.tenant_id, workspaceId: task.workspace_id }, values);
}
