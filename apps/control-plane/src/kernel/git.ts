import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, sql } from "@volvel/db";
import { folderFileWarnings, type ResourceLike } from "@volvel/docs-engine";
import { DOCS_ICON_NAMES } from "@volvel/docs-site";
import {
  type BundleManifest,
  docsRoots,
  fileOf,
  firstOf,
  howToRead,
  ignoredFolder,
  isRepositoryPath,
  isResourceFile,
  keyOf,
  movedFile,
  newFileOf,
  notReadBack,
  ontoWritten,
  pagesOnlyFolders,
  parseRepositoryConfig,
  parseRepositoryFiles,
  platformKinds,
  REPOSITORY_CONFIG,
  type RepositoryConfig,
  type ResourceFile,
  renderRepositoryFiles,
  renderTenantFiles,
  TENANT_FOLDER,
} from "@volvel/manifest";
import type { HttpClient } from "isomorphic-git";
import git from "isomorphic-git";
import type { Actor, Db, Trx } from "./audit.js";
import { mutate } from "./audit.js";
import { activeConsoleManaged, deployConsoleManaged, RunsAnother, whatRuns } from "./authoring.js";
import { guardedFetch } from "./egress.js";
import { conflict, HttpError, notFound } from "./errors.js";
import { setBasis } from "./execution/basis.js";
import { decryptFor, encryptFor } from "./execution/bindings.js";
import type { WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { sameOrigin } from "./origin.js";
import { keepsRepository } from "./repository-draft.js";
import { storable, storableJson } from "./storable.js";
import { currentAccess } from "./tenant/releases.js";
import { lockWorkspace } from "./workspace-lock.js";

/**
 * isomorphic-git's HTTP client, through the egress guard: a repository is an
 * address a tenant gave, so the instance reaches it as it reaches any other.
 */
const http: HttpClient = {
  async request({ url, method = "GET", headers = {}, body }) {
    let payload: Buffer | undefined;
    if (body) {
      const parts: Uint8Array[] = [];
      for await (const part of body) parts.push(part);
      payload = Buffer.concat(parts);
    }
    const response = await guardedFetch(url, {
      method,
      headers,
      ...(payload ? { body: payload } : {}),
      timeoutMs: 60_000,
    });
    const reader = response.body;
    return {
      url: response.url,
      method,
      statusCode: response.status,
      statusMessage: response.statusText,
      headers: Object.fromEntries(response.headers),
      body: (async function* () {
        if (reader) for await (const chunk of reader) yield chunk as Uint8Array;
      })(),
    };
  },
};

/**
 * Keeping a dev workspace's console-managed resources in a git repository.
 *
 * The repository is the tenant's. The server writes its resource files, on one
 * branch per dev workspace, and never the default branch: changes reach that
 * by a pull request, like any other. A resource's file is wherever the
 * repository keeps it, and is written back there; one made in the console goes
 * in the console's folder. A push writes what the workspace has deployed. A
 * pull reads what developers changed in those files and deploys it. Nothing
 * that is not a resource's file is read or written.
 *
 * Nothing here keeps a clone. Each operation fetches the branch's tip into a
 * scratch directory, works on git's objects directly, and throws the
 * directory away, so any replica can serve any operation. No database
 * connection is held while the remote is being talked to.
 */

/** How long one operation may hold a workspace's lease. A crashed one frees it by this. */
const LEASE_SECONDS = 120;
const CREDENTIAL_NAME = "git:repository";

export interface RepositoryInput {
  url: string;
  defaultBranch?: string | undefined;
  folder?: string | undefined;
  username?: string | undefined;
  /** An access token. Leave it out to keep the stored one. */
  token?: string | undefined;
  /** Where promotions are mirrored, one branch per production workspace beneath it. Null turns it off. */
  releaseBranch?: string | null | undefined;
  /** The branch the tenant's access is committed to after each release. Null turns it off. */
  tenantBranch?: string | null | undefined;
}

/**
 * What kind of token this is, from its shape alone. The token is never shown;
 * this says whether it belongs to the repository or to a person, who may leave.
 */
export function credentialKind(token: string): string {
  if (token.startsWith("github_pat_")) return "github-fine-grained";
  if (token.startsWith("ghp_")) return "github-classic";
  if (token.startsWith("ghs_") || token.startsWith("ghu_")) return "github-app";
  if (token.startsWith("gldt-")) return "gitlab-deploy-token";
  if (token.startsWith("glpat-")) return "gitlab-access-token";
  if (token.startsWith("ATCTT") || token.startsWith("ATBB")) return "bitbucket-token";
  return "token";
}

const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const BRANCH = /^(?!\/|.*(?:\/\/|\.\.|@\{|\\))[A-Za-z0-9._/-]{1,200}(?<!\/|\.lock|\.)$/;

/** Git's own checksum of a file's content, which is how files are compared without a clone. */
async function checksum(content: string): Promise<string> {
  return (await git.hashBlob({ object: content })).oid;
}

async function checksums(files: readonly ResourceFile[]): Promise<Record<string, string>> {
  const entries = await Promise.all(
    files.map(async (file) => [file.path, await checksum(file.content)] as const),
  );
  return Object.fromEntries(entries);
}

interface Remote {
  url: string;
  folder: string;
  defaultBranch: string;
  onAuth: () => { username: string; password: string };
}

async function remoteOf(
  kernel: Kernel,
  db: Db,
  tenantId: string,
): Promise<Remote & { paused: boolean }> {
  const row = await db
    .selectFrom("git_repository")
    .selectAll()
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  if (!row) {
    throw new HttpError(409, "no_repository", "This tenant has no repository connected.");
  }
  const token = await decryptFor(kernel, db, tenantId, tenantId, CREDENTIAL_NAME, row.credential);
  return {
    url: row.url,
    folder: row.folder,
    defaultBranch: row.default_branch,
    paused: row.paused,
    onAuth: () => ({ username: row.username, password: token }),
  };
}

/** What went wrong with the remote, said for a person, with no token in it. */
function remoteProblem(error: unknown): string {
  const failure = error as { code?: string; data?: { statusCode?: number }; message?: string };
  if (failure.code === "HttpError" && failure.data?.statusCode === 401) {
    return "The repository refused the access token. Check that it is still valid.";
  }
  if (failure.code === "HttpError" && failure.data?.statusCode === 403) {
    return "The access token may not do that. It needs to read and write the repository's contents.";
  }
  if (failure.code === "HttpError" && failure.data?.statusCode === 404) {
    return "The repository was not found at that address, or the access token cannot see it.";
  }
  if (failure.code === "NoStartingBranch") {
    const { branch, branches } = (error as { data: { branch: string; branches: string[] } }).data;
    if (branches.length === 0) {
      return `The repository is empty. Make a first commit on ${branch} there (a README will do), then try again: each workspace's branch starts from it.`;
    }
    const some = branches.slice(0, 5).join(", ");
    return `The repository has no branch called ${branch}. It has ${some}${branches.length > 5 ? " and others" : ""}: give one of them as the default branch.`;
  }
  if (failure.code === "NotFoundError") return "The branch was not found in the repository.";
  if (failure.code === "PushRejectedError") {
    return "The repository refused the push. The branch may be protected, or it moved.";
  }
  return `The repository could not be reached: ${(failure.message ?? "unknown error").split("\n")[0]}`;
}

interface Tip {
  gitdir: string;
  /** The commit the branch is at, or the default branch's when the branch does not exist yet. */
  commit: string;
  /** Whether the workspace's branch exists in the repository. */
  exists: boolean;
}

/** Fetches the tip of a branch into a scratch directory, with no checkout and no history. */
async function fetchTip(remote: Remote, branch: string): Promise<Tip> {
  const gitdir = await mkdtemp(join(tmpdir(), "vx-git-"));
  try {
    await git.init({ fs, gitdir, bare: true });
    await git.addRemote({ fs, gitdir, remote: "origin", url: remote.url });
    const fetchRef = (ref: string) =>
      git.fetch({
        fs,
        http,
        gitdir,
        url: remote.url,
        ref,
        remoteRef: ref,
        depth: 1,
        singleBranch: true,
        tags: false,
        onAuth: remote.onAuth,
      });
    try {
      const fetched = await fetchRef(branch);
      if (fetched.fetchHead) return { gitdir, commit: fetched.fetchHead, exists: true };
    } catch (error) {
      if ((error as { code?: string }).code !== "NotFoundError") throw error;
    }
    try {
      const fallback = await fetchRef(remote.defaultBranch);
      if (fallback.fetchHead) return { gitdir, commit: fallback.fetchHead, exists: false };
    } catch (error) {
      if ((error as { code?: string }).code !== "NotFoundError") throw error;
    }
    // Neither is there. Say which of the two usual reasons it is: a repository that was
    // just made and holds nothing yet, or a default branch that goes by another name.
    const branches = (
      await git.listServerRefs({
        http,
        url: remote.url,
        prefix: "refs/heads/",
        onAuth: remote.onAuth,
      })
    ).map((ref) => ref.ref.replace(/^refs\/heads\//, ""));
    throw Object.assign(new Error("no branch to start from"), {
      code: "NoStartingBranch",
      data: { branch: remote.defaultBranch, branches },
    });
  } catch (error) {
    await rm(gitdir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * The most a pull takes in. A workspace's resources are small text files: far
 * more than this is a mistake, and reading it all would hold a request open
 * for nothing. Tests lower these.
 */
export const PULL_LIMITS = { bytes: 8 * 1024 * 1024, files: 2000 };

/** The branch holds more than a pull takes in. */
class TooLarge extends Error {}

/** The kinds a workspace's resources have. A file named for another kind is not one of them. */
const WORKSPACE_KINDS: ReadonlySet<string> = new Set(platformKinds.map((kind) => kind.kind));

/** A repository at a commit: its resource files, and what it says about where they are. */
interface Repository {
  /** Every file named for a kind, in any folder that is the repository's own, by its path from the root. */
  files: ResourceFile[];
  config: RepositoryConfig;
  /** What is wrong with `volvel.yaml`, if anything. */
  problems: string[];
  /** Where the console writes: `resources` of `volvel.yaml` when it names one, else the Repository page's folder (D65). */
  folder: string;
  folderFrom: "setting" | "volvel.yaml";
}

/**
 * Reads a repository's resource files at a commit, wherever it keeps them, as
 * the CLI's build finds them. With `limited`, up to the limits of a pull.
 */
async function readRepository(
  gitdir: string,
  commit: string,
  /** Where the console writes: its `docs` folder holds pages when the repository names no other. */
  folder: string,
  limited = false,
): Promise<Repository> {
  const files: ResourceFile[] = [];
  let bytes = 0;
  const text = async (oid: string) =>
    Buffer.from((await git.readBlob({ fs, gitdir, oid })).blob).toString("utf8");
  const { tree: root } = await git.readTree({ fs, gitdir, oid: commit });
  const said = root.find((entry) => entry.path === REPOSITORY_CONFIG && entry.type === "blob");
  const { config, problems } = parseRepositoryConfig(said ? await text(said.oid) : undefined);
  let inForce = folder;
  let folderFrom: Repository["folderFrom"] = "setting";
  if (config.resources !== undefined) {
    if (!FOLDER.test(config.resources) || config.resources.split("/").includes("..")) {
      problems.push(
        `${REPOSITORY_CONFIG}: resources is "${config.resources}", which is not a folder inside the repository. Name one, such as platform, or take resources out of the file to use the folder on the Repository page.`,
      );
    } else {
      inForce = config.resources;
      folderFrom = "volvel.yaml";
    }
  }
  const docs = docsRoots(config, inForce);
  const walk = async (tree: typeof root, prefix: string) => {
    for (const entry of tree) {
      const path = prefix ? `${prefix}/${entry.path}` : entry.path;
      if (entry.type === "tree") {
        if (ignoredFolder(path, config)) continue;
        await walk((await git.readTree({ fs, gitdir, oid: entry.oid })).tree, path);
      } else if (entry.type === "blob" && isResourceFile(path, WORKSPACE_KINDS, docs)) {
        const content = await text(entry.oid);
        bytes += Buffer.byteLength(content);
        if (limited && (bytes > PULL_LIMITS.bytes || files.length >= PULL_LIMITS.files)) {
          throw new TooLarge(
            `The branch holds more than a pull takes in: ${PULL_LIMITS.files} resource files, or ${Math.round(PULL_LIMITS.bytes / 1024 / 1024)} MB in all. Leave out what is not the workspace's with ignore: in ${REPOSITORY_CONFIG}.`,
          );
        }
        files.push({ path, content });
      }
    }
  };
  await walk(root, "");
  return {
    files: files.sort((a, b) => (a.path < b.path ? -1 : 1)),
    config,
    problems,
    folder: inForce,
    folderFrom,
  };
}

/** Whether a commit has a file, whatever `volvel.yaml` says of its folder. */
const hasFile = (tip: { gitdir: string; commit: string }, filepath: string) =>
  git.readBlob({ fs, gitdir: tip.gitdir, oid: tip.commit, filepath }).then(
    () => true,
    (error) => {
      const { NotFoundError, ObjectTypeError } = git.Errors;
      if (error instanceof NotFoundError || error instanceof ObjectTypeError) return false;
      throw error;
    },
  );

/** Keeps what `volvel.yaml` said about the folder, for the Repository page to show. */
async function rememberFolder(db: Db, tenantId: string, repository: Repository) {
  const named = repository.folderFrom === "volvel.yaml" ? repository.folder : null;
  await db
    .updateTable("git_repository")
    .set({ file_folder: named, file_read_at: new Date() })
    .where("tenant_id", "=", tenantId)
    .execute();
}

type Entry = { mode: string; path: string; oid: string; type: "blob" | "tree" | "commit" };

/** The names of a file's path, which is to be one inside the repository: anything else is refused. */
function segmentsOf(path: string): string[] {
  if (!isRepositoryPath(path)) {
    throw new Error(`"${path}" is not a path inside the repository, so nothing was written.`);
  }
  return path.split("/");
}

/** A tree of the given files, nested by their paths. Nothing for no files. */
async function writeFiles(gitdir: string, files: readonly ResourceFile[]): Promise<string | null> {
  if (files.length === 0) return null;
  for (const file of files) segmentsOf(file.path);
  const here: Entry[] = [];
  const below = new Map<string, ResourceFile[]>();
  for (const file of files) {
    const [first = "", ...rest] = file.path.split("/");
    if (rest.length === 0) {
      const oid = await git.writeBlob({ fs, gitdir, blob: Buffer.from(file.content, "utf8") });
      here.push({ mode: "100644", path: first, oid, type: "blob" });
    } else {
      below.set(first, [
        ...(below.get(first) ?? []),
        { path: rest.join("/"), content: file.content },
      ]);
    }
  }
  for (const [name, inner] of below) {
    const oid = (await writeFiles(gitdir, inner)) as string;
    here.push({ mode: "040000", path: name, oid, type: "tree" });
  }
  return git.writeTree({ fs, gitdir, tree: here });
}

/** The tree at `oid` with what is at `segments` replaced by `subtree`, or removed for null. */
async function replaceAt(
  gitdir: string,
  oid: string | undefined,
  segments: string[],
  subtree: string | null,
): Promise<string | null> {
  const tree: Entry[] = oid ? (await git.readTree({ fs, gitdir, oid })).tree : [];
  const [first = "", ...rest] = segments;
  const others = tree.filter((entry) => entry.path !== first);
  const inner =
    rest.length === 0
      ? subtree
      : await replaceAt(
          gitdir,
          tree.find((entry) => entry.path === first && entry.type === "tree")?.oid,
          rest,
          subtree,
        );
  const next = inner
    ? [...others, { mode: "040000", path: first, oid: inner, type: "tree" as const }]
    : others;
  if (next.length === 0) return null;
  return git.writeTree({ fs, gitdir, tree: next });
}

/** A file to write or remove in a tree, by the names of its path. */
interface TreeChange {
  segments: string[];
  content: string | null;
}

/** Whether an entry of a tree is a file. A symlink is a blob too, and is not one. */
const isFile = (entry: Entry) => entry.type === "blob" && entry.mode !== "120000";

/**
 * What the changes would write over that is not theirs to replace (#1209): a file or a symlink with
 * the name of a folder on the way, or anything but a file with the name of the file. What the same
 * changes remove is not in the way.
 */
async function inTheWay(
  gitdir: string,
  root: string,
  changes: readonly TreeChange[],
): Promise<string[]> {
  const trees = new Map<string, Map<string, Entry>>();
  const entries = async (oid: string) => {
    const read =
      trees.get(oid) ??
      new Map((await git.readTree({ fs, gitdir, oid })).tree.map((one) => [one.path, one]));
    trees.set(oid, read);
    return read;
  };
  const removed = new Set(
    changes.filter((one) => one.content === null).map((one) => one.segments.join("/")),
  );
  const found = new Set<string>();
  for (const { segments, content } of changes) {
    if (content === null) continue;
    let oid = root;
    for (const [at, name] of segments.entries()) {
      const entry = (await entries(oid)).get(name);
      const path = segments.slice(0, at + 1).join("/");
      if (entry === undefined || removed.has(path)) break;
      const last = at === segments.length - 1;
      if (last ? !isFile(entry) : entry.type !== "tree") {
        found.add(path);
        break;
      }
      oid = entry.oid;
    }
  }
  return [...found].sort();
}

/** The repository's settings, as somebody who reads a refusal in the console finds them. */
const ON_THE_BRANCH = `${REPOSITORY_CONFIG} on the branch`;

/** What is said when something on the branch has the name of what a push writes. */
const wayProblem = (paths: readonly string[]) =>
  `Nothing was written. The branch has something else at a path that this push writes to: ${firstOf(paths)}. Rename or remove it on the branch. Then try again.`;

/**
 * The tree at `oid` with some files written and some removed, each by its path
 * from the tree's root. Everything else is left exactly as it is: a folder is
 * rewritten only on the way down to a file that changed.
 */
async function patchTree(
  gitdir: string,
  oid: string | undefined,
  changes: readonly TreeChange[],
): Promise<string | null> {
  const tree: Entry[] = oid ? (await git.readTree({ fs, gitdir, oid })).tree : [];
  const next = new Map(tree.map((entry) => [entry.path, entry]));
  const below = new Map<string, TreeChange[]>();
  for (const change of changes) {
    const [first = "", ...rest] = change.segments;
    if (rest.length > 0) {
      below.set(first, [...(below.get(first) ?? []), { segments: rest, content: change.content }]);
    } else if (change.content === null) {
      next.delete(first);
    } else {
      const blob = await git.writeBlob({ fs, gitdir, blob: Buffer.from(change.content, "utf8") });
      const was = next.get(first);
      // A file keeps the mode it had.
      const mode = was?.type === "blob" ? was.mode : "100644";
      next.set(first, { mode, path: first, oid: blob, type: "blob" });
    }
  }
  for (const [name, inner] of below) {
    const was = next.get(name);
    // Nothing to remove under what is no folder, which stays.
    if (was && was.type !== "tree" && inner.every((one) => one.content === null)) continue;
    const subtree = await patchTree(gitdir, was?.type === "tree" ? was.oid : undefined, inner);
    if (subtree) next.set(name, { mode: "040000", path: name, oid: subtree, type: "tree" });
    else next.delete(name);
  }
  if (next.size === 0) return null;
  return git.writeTree({ fs, gitdir, tree: [...next.values()] });
}

/** Commits a tree on top of a branch's tip and pushes it. Throws what the remote said. */
async function commitAndPush(
  remote: Remote,
  tip: Tip,
  branch: string,
  tree: string | null,
  author: { name: string; email: string },
  message: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const commit = await git.writeCommit({
    fs,
    gitdir: tip.gitdir,
    commit: {
      tree: tree ?? (await git.writeTree({ fs, gitdir: tip.gitdir, tree: [] })),
      parent: [tip.commit],
      message,
      author: { ...author, timestamp: now, timezoneOffset: 0 },
      committer: {
        name: "Platform",
        email: "platform@localhost",
        timestamp: now,
        timezoneOffset: 0,
      },
    },
  });
  await git.writeRef({
    fs,
    gitdir: tip.gitdir,
    ref: `refs/heads/${branch}`,
    value: commit,
    force: true,
  });
  await git.push({
    fs,
    http,
    gitdir: tip.gitdir,
    url: remote.url,
    ref: branch,
    remoteRef: `refs/heads/${branch}`,
    onAuth: remote.onAuth,
  });
  return commit;
}

/** Takes the workspace's lease for one operation, and gives it back afterwards. */
async function withLease<T>(db: Db, workspaceId: string, work: () => Promise<T>): Promise<T> {
  const taken = await db
    .updateTable("workspace_git")
    .set({ lease_until: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
    .where("workspace_id", "=", workspaceId)
    .where((eb) => eb.or([eb("lease_until", "is", null), eb("lease_until", "<", sql<Date>`now()`)]))
    .returning("workspace_id")
    .executeTakeFirst();
  if (!taken) {
    throw new HttpError(
      409,
      "git_busy",
      "Another push or pull of this workspace is in progress. Try again in a moment.",
    );
  }
  try {
    return await work();
  } finally {
    await db
      .updateTable("workspace_git")
      .set({ lease_until: null })
      .where("workspace_id", "=", workspaceId)
      .execute();
  }
}

async function linkOf(db: Db, workspace: WorkspaceRef) {
  const row = await db
    .selectFrom("workspace_git")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .executeTakeFirst();
  if (!row) {
    throw new HttpError(
      409,
      "no_branch",
      "This workspace does not follow a branch yet. Choose one under Git sync.",
    );
  }
  return row;
}

async function record(
  db: Db,
  workspace: WorkspaceRef,
  actor: Actor,
  operation: {
    kind: "push" | "pull";
    status: "done" | "nothing" | "refused" | "failed";
    commit?: string | null;
    message?: string | null;
    detail?: Record<string, unknown>;
  },
) {
  // Every push and pull is in the audit log, whether or not it wrote anything.
  await mutate(db, actor, async (trx, audit) => {
    await trx
      .insertInto("git_operation")
      .values({
        id: newId(),
        tenant_id: workspace.tenantId,
        workspace_id: workspace.id,
        kind: operation.kind,
        status: operation.status,
        commit_id: operation.commit ?? null,
        message: operation.message ? storable(operation.message) : null,
        detail: storableJson(operation.detail ?? {}),
        created_by_type: actor.principal.type,
        created_by_id: actor.principal.id,
      })
      .execute();
    await audit({
      action: operation.kind === "push" ? "workspace_git.pushed" : "workspace_git.pulled",
      targetType: "workspace",
      targetId: workspace.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { status: operation.status, commit: operation.commit ?? null, ...operation.detail },
    });
  });
}

/** Connects, or changes, a tenant's repository after checking that it can be reached. */
export async function saveRepository(
  kernel: Kernel,
  actor: Actor,
  tenantId: string,
  input: RepositoryInput,
) {
  if (
    !/^https:\/\/[^\s/@]+\/\S+$/.test(input.url) &&
    !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(input.url)
  ) {
    throw new HttpError(
      400,
      "validation_failed",
      "The repository's address must start with https:// and carry no user name or token.",
    );
  }
  if (input.tenantBranch && !BRANCH.test(input.tenantBranch)) {
    throw new HttpError(
      400,
      "validation_failed",
      "The branch for the tenant's access is not a branch name git accepts.",
    );
  }
  if (input.releaseBranch && !BRANCH.test(input.releaseBranch)) {
    throw new HttpError(
      400,
      "validation_failed",
      "The release branch is not a branch name git accepts.",
    );
  }
  const folder = input.folder ?? "platform";
  if (!FOLDER.test(folder) || folder.split("/").includes("..")) {
    throw new HttpError(
      400,
      "validation_failed",
      "The folder is a path inside the repository, such as platform.",
    );
  }
  const existing = await kernel.db
    .selectFrom("git_repository")
    .selectAll()
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  if (!existing && !input.token) {
    throw new HttpError(
      400,
      "validation_failed",
      "An access token is needed to connect a repository.",
    );
  }
  // A token given for one repository is not sent to another place: pointing at another origin
  // asks for the token again (the rule for every stored credential that has an address).
  if (existing && !input.token && !sameOrigin(existing.url, input.url)) {
    throw new HttpError(
      400,
      "validation_failed",
      "The address is at another host than the one the stored token was given for. Enter the access token again.",
    );
  }
  const token =
    input.token ??
    (await decryptFor(
      kernel,
      kernel.db,
      tenantId,
      tenantId,
      CREDENTIAL_NAME,
      (existing as { credential: Buffer }).credential,
    ));
  const username = input.username ?? existing?.username ?? "x-access-token";
  const defaultBranch = input.defaultBranch ?? existing?.default_branch ?? "main";
  // Reach it before saving it: a wrong address or token is said now, not at the first push.
  const probe: Remote = {
    url: input.url,
    folder,
    defaultBranch,
    onAuth: () => ({ username, password: token }),
  };
  try {
    const tip = await fetchTip(probe, defaultBranch);
    await rm(tip.gitdir, { recursive: true, force: true });
  } catch (error) {
    throw new HttpError(409, "repository_unreachable", remoteProblem(error));
  }
  return mutate(kernel.db, actor, async (trx, audit) => {
    const credential = await encryptFor(kernel, trx, tenantId, tenantId, CREDENTIAL_NAME, token);
    const values = {
      url: input.url,
      default_branch: defaultBranch,
      folder,
      username,
      credential,
      credential_kind: credentialKind(token),
      verified_at: new Date(),
      // What the old repository's file said is not known of this one until it is read.
      ...(existing && (existing.url !== input.url || existing.default_branch !== defaultBranch)
        ? { file_folder: null, file_read_at: null }
        : {}),
      ...(input.releaseBranch !== undefined ? { release_branch: input.releaseBranch } : {}),
      ...(input.tenantBranch !== undefined ? { tenant_branch: input.tenantBranch } : {}),
      updated_at: new Date(),
    };
    const row = existing
      ? await trx
          .updateTable("git_repository")
          .set({ ...values, paused: false })
          .where("tenant_id", "=", tenantId)
          .returningAll()
          .executeTakeFirstOrThrow()
      : await trx
          .insertInto("git_repository")
          .values({ tenant_id: tenantId, ...values })
          .returningAll()
          .executeTakeFirstOrThrow();
    await audit({
      action: existing ? "git_repository.updated" : "git_repository.created",
      targetType: "git_repository",
      targetId: tenantId,
      tenantId,
      // Never the token.
      details: { url: input.url, defaultBranch, folder, tokenChanged: input.token !== undefined },
    });
    return row;
  });
}

/** Makes a dev workspace follow a branch. The branch is created by the first push. */
export async function followBranch(
  kernel: Kernel,
  actor: Actor,
  workspace: WorkspaceRef,
  branch: string,
) {
  if (!BRANCH.test(branch)) {
    throw new HttpError(400, "validation_failed", "That is not a branch name git accepts.");
  }
  const [type, repository] = await Promise.all([
    kernel.db
      .selectFrom("workspace")
      .select("type")
      .where("id", "=", workspace.id)
      .executeTakeFirstOrThrow(),
    kernel.db
      .selectFrom("git_repository")
      .select(["default_branch"])
      .where("tenant_id", "=", workspace.tenantId)
      .executeTakeFirst(),
  ]);
  if (!repository)
    throw new HttpError(409, "no_repository", "Connect the tenant's repository first.");
  if (type.type !== "dev") {
    throw new HttpError(
      409,
      "production_workspace",
      "Only a dev workspace follows a branch. Production changes by promotion, or by a deploy from the default branch.",
    );
  }
  if (branch === repository.default_branch) {
    throw conflict(
      "A workspace cannot follow the default branch. Changes reach it by a pull request.",
    );
  }
  return mutate(kernel.db, actor, async (trx, audit) => {
    const row = await trx
      .insertInto("workspace_git")
      .values({ workspace_id: workspace.id, tenant_id: workspace.tenantId, branch })
      .onConflict((oc) =>
        oc.column("workspace_id").doUpdateSet({
          branch,
          synced_commit: null,
          synced_files: JSON.stringify({}),
          state: "never",
          last_error: null,
          updated_at: new Date(),
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit({
      action: "workspace_git.set",
      targetType: "workspace",
      targetId: workspace.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { branch },
    });
    return row;
  });
}

/**
 * Makes a dev workspace follow no branch. The branch itself is left as it is, and so is
 * everything on it: the workspace only stops syncing with it.
 */
export async function unfollowBranch(kernel: Kernel, actor: Actor, workspace: WorkspaceRef) {
  const type = await kernel.db
    .selectFrom("workspace")
    .select("type")
    .where("id", "=", workspace.id)
    .executeTakeFirstOrThrow();
  if (type.type !== "dev") {
    throw new HttpError(
      409,
      "production_workspace",
      "Only a dev workspace follows a branch. Production commits to its release branch after a promotion.",
    );
  }
  const following = await kernel.db
    .selectFrom("workspace_git")
    .select("branch")
    .where("workspace_id", "=", workspace.id)
    .executeTakeFirst();
  if (!following) {
    throw new HttpError(409, "no_branch", "This workspace does not follow a branch.");
  }
  await mutate(kernel.db, actor, async (trx, audit) => {
    const removed = await trx
      .deleteFrom("workspace_git")
      .where("workspace_id", "=", workspace.id)
      .returning("branch")
      .executeTakeFirstOrThrow();
    await audit({
      action: "workspace_git.cleared",
      targetType: "workspace",
      targetId: workspace.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { branch: removed.branch },
    });
  });
}

/** The file's name without its last extension: a script is its YAML and its source together. */
const stemOf = (path: string) => path.replace(/\.(yaml|ts|md)$/, "");

/** The workspace beside its branch: both as files, compared resource by resource. */
interface Sides {
  remoteFiles: ResourceFile[];
  mineFiles: ResourceFile[];
  theirs: Record<string, string>;
  mine: Record<string, string>;
  /**
   * What the workspace's resources say, as checksums of the console's own rendering of
   * each file. `mine` is the bytes a push would write, which keep what the author of a
   * file wrote around a change; this is what tells whether the workspace changed anything.
   */
  said: Record<string, string>;
  /**
   * The resource a file belongs to, named by its file on the branch without the
   * extension, or by its file here when the branch has none. A resource renamed
   * on one side is still one resource: both its files belong to it.
   */
  resourceOf: (path: string) => string;
  /** The key of the workspace's resource each of its files is for. */
  keys: ReadonlyMap<string, string>;
  /**
   * What to say when `after`, the repository as it would then be read, does not read one of these
   * files of the workspace back as the resource it is for (#990, #1113). The resource would be
   * taken as removed, and a person's work with it. A pull that keeps a file nobody has pushed
   * leaves nothing out yet, so it asks without `ignore`.
   */
  unread: (
    files: readonly ResourceFile[],
    after: Pick<ReturnType<typeof parseRepositoryFiles>, "manifests" | "files">,
    ignore?: readonly string[],
  ) => string | undefined;
  /** The paths of the workspace's resources that a file here is written for. */
  heldIn: (path: string) => readonly string[];
  /** Two of the workspace's resources that would be written to one file. */
  problems: string[];
  /** What reading the branch's files says that stops nothing: an old folder file, for one. */
  warnings: string[];
}

/**
 * What reading a repository's files says that stops nothing, in the words `volvel deploy` says it:
 * a `pipeline.yaml` that is a `folder.yaml` now, a folder's own page that still says `pages:`
 * (decision 0031), and a folder's file that names an icon no site can draw.
 */
function readWarnings(parsed: {
  manifests: readonly BundleManifest[];
  warnings?: string[] | undefined;
}): string[] {
  return [
    ...new Set([
      ...(parsed.warnings ?? []),
      ...folderFileWarnings(parsed.manifests as unknown as ResourceLike[], {
        icons: DOCS_ICON_NAMES,
      }).map((warning) => warning.message),
    ]),
  ];
}

/**
 * Sets what the workspace has beside what the branch has.
 *
 * A file is the workspace's own writing only where it says something else than
 * the branch's: where both say the same, the branch's bytes are the
 * workspace's too. So a file a developer wrote by hand, with comments and in
 * their own order, is left as they wrote it until what it says is changed here.
 */
/**
 * Whether the workspace changed a file since it last agreed with its branch: whether it
 * says something else now. A workspace that has not synced since that was kept is
 * compared by its bytes, as it always was.
 */
const changedHere =
  (
    sides: Sides,
    link: { synced_files: Record<string, string>; synced_said: Record<string, string> | null },
  ) =>
  (path: string): boolean =>
    link.synced_said
      ? sides.said[path] !== link.synced_said[path]
      : sides.mine[path] !== link.synced_files[path];

/**
 * Whether a push writes a file: the workspace has it otherwise than the branch, and the branch
 * has not changed it since the last sync (`base`). On a branch that is not there yet, every file
 * the workspace has. The one rule for what a push writes and for what the comparison counts as
 * changed here: a file the console's deploy renamed, a `pipeline.yaml` that became a
 * `folder.yaml`, is written although it says what it said (#840).
 */
const pushWrites =
  (sides: Pick<Sides, "theirs" | "mine">, base: Record<string, string>, exists: boolean) =>
  (path: string): boolean =>
    sides.theirs[path] !== sides.mine[path] && (!exists || sides.theirs[path] === base[path]);

/**
 * The files of the last sync as they are named under the folder in force now. When the
 * repository's `volvel.yaml` moves the folder, a file that only moved with it is the same
 * file, and is not changed on the branch.
 */
function rebased<
  L extends {
    synced_files: Record<string, string>;
    synced_said: Record<string, string> | null;
    synced_folder: string | null;
  },
>(link: L, folder: string, theirs: Record<string, string>): L {
  const was = link.synced_folder;
  if (!was || was === folder) return link;
  // Only a file that is gone from the old folder and is in the new one has moved: a file the
  // branch still keeps where it was is not one. One that was on neither side of the last sync,
  // as a file that a draft removed, is named under the new folder from then on.
  const moved = (path: string) =>
    path.startsWith(`${was}/`) &&
    theirs[path] === undefined &&
    (theirs[`${folder}/${path.slice(was.length + 1)}`] !== undefined ||
      link.synced_files[path] === undefined);
  const move = <T>(files: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(files).map(([path, value]) => [
        moved(path) ? `${folder}/${path.slice(was.length + 1)}` : path,
        value,
      ]),
    );
  const drafted = draftedBy(link);
  const said = link.synced_said && move(link.synced_said);
  return {
    ...link,
    synced_files: move(link.synced_files),
    synced_said: said && drafted ? withDrafted(said, move(drafted)) : said,
  };
}

/**
 * What a push with drafts did to one file of the branch: whose draft wrote it or removed it, and
 * whose file it was in the workspace then. `draft` is empty for a file that no draft is of, as
 * a folder's file that moves because a page in it was drafted.
 */
interface DraftedFile {
  draft: string;
  was: string | null;
}

/**
 * Where a sync's record (`synced_said`) keeps what its drafts did, as JSON. It is no file's path,
 * and the record is read by path, so nothing else sees it.
 */
const DRAFTED = "~drafts";

/** What the drafts of the last push with drafts did, by path. Nothing for a sync from before this was kept. */
function draftedBy(link: {
  synced_said: Record<string, string> | null;
}): Record<string, DraftedFile> | undefined {
  const kept = link.synced_said?.[DRAFTED];
  return kept === undefined ? undefined : (JSON.parse(kept) as Record<string, DraftedFile>);
}

const withDrafted = (said: Record<string, string>, files: Record<string, DraftedFile>) => ({
  ...said,
  [DRAFTED]: JSON.stringify(files),
});

/** What pushing `sides`, which has the drafts, does to files beside pushing what is deployed. */
function draftedOver(
  deployed: Sides,
  sides: Sides,
  drafts: ReadonlySet<string>,
): Record<string, DraftedFile> {
  const files: Record<string, DraftedFile> = {};
  for (const path of Object.keys({ ...deployed.mine, ...sides.mine })) {
    if (deployed.mine[path] === sides.mine[path]) continue;
    const was = deployed.keys.get(path) ?? null;
    const key = [sides.keys.get(path), was].find((one) => one && drafts.has(one));
    files[path] = { draft: key ?? "", was };
  }
  return files;
}

/** The keys of the workspace's resources that have a saved draft. */
const draftKeys = async (db: Db, workspaceId: string) =>
  new Set(
    (
      await db
        .selectFrom("resource_draft")
        .select("key")
        .where("workspace_id", "=", workspaceId)
        .execute()
    ).map((draft) => draft.key),
  );

/** The files a plain push leaves as an earlier push with drafts left them. */
interface Kept {
  /** What each says, by path. One without a file is one the drafts removed. */
  files: Map<string, { file?: ResourceFile; said?: string | undefined }>;
  /** What the drafts did, for the next sync's record: of the files that are kept, and no others. */
  drafted: Record<string, DraftedFile>;
}

/**
 * A plain push leaves alone what an earlier push with drafts wrote on the branch and what it
 * removed there, while the draft that did it is saved: it is not a change, and not the workspace
 * changing it back. A draft's files are kept together or not at all, so a rename never leaves
 * the branch with both of its files, or with neither.
 */
async function draftedFiles(
  kernel: Kernel,
  db: Db,
  workspace: WorkspaceRef,
  repository: Repository,
  sides: Sides,
  synced: { synced_files: Record<string, string>; synced_said: Record<string, string> | null },
): Promise<Kept> {
  const kept: Kept = { files: new Map(), drafted: {} };
  const drafts = await draftKeys(db, workspace.id);
  if (drafts.size === 0) return kept;
  const onBranch = new Map(sides.remoteFiles.map((file) => [file.path, file]));
  const keep = (path: string, said: string | undefined) => {
    const file = onBranch.get(path);
    kept.files.set(path, { ...(file ? { file } : {}), said });
  };
  const recorded = draftedBy(synced);
  if (!recorded) {
    // The last sync did not say what its drafts did: a file that says what its draft says is one.
    const drafted = await sidesOf(await draftManifests(kernel, db, workspace), repository);
    for (const [path, hash] of Object.entries(drafted.mine)) {
      if (sides.theirs[path] === hash && sides.mine[path] !== hash) keep(path, drafted.said[path]);
    }
    return kept;
  }
  // A file changed on the branch since is pulled, as any other change there. Where another
  // resource has a path of the draft's now, that resource is pushed. The draft's files give way to both.
  const gone = new Set<string>();
  for (const [path, one] of Object.entries(recorded)) {
    const now = sides.keys.get(path);
    const another = now !== undefined && now !== one.was && now !== one.draft;
    if (another || sides.theirs[path] !== synced.synced_files[path]) gone.add(one.draft);
  }
  for (const [path, one] of Object.entries(recorded)) {
    if (gone.has(one.draft) || (one.draft !== "" && !drafts.has(one.draft))) continue;
    keep(path, synced.synced_said?.[path]);
    kept.drafted[path] = one;
  }
  // What no draft is of is kept only beside a draft's own files.
  if (Object.values(kept.drafted).every((one) => one.draft === "")) {
    return { files: new Map(), drafted: {} };
  }
  return kept;
}

/** The workspace's side with what saved drafts did to the branch counted as its own. */
function keepDrafted(sides: Sides, kept: Kept) {
  sides.mineFiles = sides.mineFiles.filter((file) => !kept.files.has(file.path));
  for (const [path, one] of kept.files) {
    if (one.file) {
      sides.mineFiles.push(one.file);
      sides.mine[path] = sides.theirs[path] as string;
      if (one.said !== undefined) sides.said[path] = one.said;
    } else {
      delete sides.mine[path];
      delete sides.said[path];
    }
  }
}

async function sidesOf(
  manifests: readonly BundleManifest[],
  repository: Repository,
): Promise<Sides> {
  const { folder } = repository;
  const docs = docsRoots(repository.config, folder);
  const options = {
    folder,
    roots: repository.config.roots,
    docs,
    ignore: repository.config.ignore,
  };
  const remote = new Map(repository.files.map((file) => [file.path, file.content]));
  const parsed = parseRepositoryFiles(repository.files, {
    ...options,
    kinds: WORKSPACE_KINDS,
  });
  const theirKey = new Map<string, string>();
  const named = new Map<string, string>();
  const there = new Map<string, BundleManifest>();
  for (const manifest of parsed.manifests) {
    const file = parsed.files.get(keyOf(manifest)) as string;
    there.set(keyOf(manifest), manifest);
    named.set(keyOf(manifest), stemOf(file));
    for (const path of [file, `${stemOf(file)}.ts`]) {
      if (remote.has(path)) theirKey.set(path, keyOf(manifest));
    }
  }
  // A folder of pages only keeps its file beside its pages: that is worked out from all of them (#846).
  const placed = { ...options, pagesOnly: pagesOnlyFolders(manifests) };
  const myKey = new Map<string, string>();
  // Every resource a file is written for, one more than the file can hold too: a pull says what it
  // would lose (#1113).
  const myPaths = new Map<string, string[]>();
  const mineFiles: ResourceFile[] = [];
  const saidFiles: ResourceFile[] = [];
  const problems: string[] = [];
  for (const manifest of manifests) {
    if (manifest.path.startsWith("core/")) continue;
    let files = renderRepositoryFiles([manifest], platformKinds, placed);
    saidFiles.push(...files);
    const theirs = there.get(keyOf(manifest));
    if (theirs) {
      const said = renderRepositoryFiles([theirs], platformKinds, placed);
      if (JSON.stringify(said) === JSON.stringify(files)) {
        // A file that moves as it is read, a pipeline.yaml that is a folder.yaml now (decision
        // 0031), keeps its author's text in its new place.
        const found = parsed.files.get(keyOf(manifest));
        files = files.map((file) => ({
          path: file.path,
          content: (remote.get(file.path) ??
            (found !== undefined ? remote.get(found) : undefined) ??
            file.content) as string,
        }));
      } else {
        // It says something else here. That is written into the file as its author wrote
        // it, wherever the file is now: their comments and their order stay.
        const written = remote.get(parsed.files.get(keyOf(manifest)) as string);
        files = files.map((file) =>
          file.path.endsWith(".yaml") && written !== undefined
            ? { path: file.path, content: ontoWritten(written, file.content) }
            : file,
        );
      }
    }
    for (const file of files) {
      myPaths.set(file.path, [...(myPaths.get(file.path) ?? []), manifest.path]);
      const other = myKey.get(file.path);
      if (other !== undefined) {
        problems.push(
          `${file.path} would be the file of two resources, ${other} and ${keyOf(manifest)}. Rename one of them, or move its file in the repository.`,
        );
        continue;
      }
      myKey.set(file.path, keyOf(manifest));
      mineFiles.push(file);
    }
    if (!named.has(keyOf(manifest))) named.set(keyOf(manifest), stemOf(fileOf(manifest, placed)));
  }
  mineFiles.sort((a, b) => (a.path < b.path ? -1 : 1));
  return {
    remoteFiles: repository.files,
    mineFiles,
    theirs: await checksums(repository.files),
    mine: await checksums(mineFiles),
    said: await checksums(saidFiles),
    resourceOf: (path) => {
      const key = theirKey.get(path) ?? myKey.get(path);
      return (key === undefined ? undefined : named.get(key)) ?? stemOf(path);
    },
    keys: myKey,
    unread: (files, after, ignore) => {
      // A file of a draft that an earlier push left on the branch is not one written here.
      const written = files.flatMap((file) =>
        (myPaths.get(file.path) ?? []).map((path) => ({ file: file.path, path })),
      );
      const lost = notReadBack(written, after, { ...options, ignore });
      if (lost.length === 0) return undefined;
      return `Volvel would not read these files back, and a later pull would delete what they hold: ${firstOf(lost)}. ${howToRead(lost, { ...options, ignore }, ON_THE_BRANCH)} Then try again.`;
    },
    heldIn: (path) => myPaths.get(path) ?? [],
    problems,
    warnings: readWarnings(parsed),
  };
}

/** What the repository says about itself that stops a sync, said once. */
const configProblem = (repository: Repository) =>
  repository.problems.length > 0 ? repository.problems.join(" ") : undefined;

/**
 * Commits what the workspace has deployed to its branch: each resource's file
 * where the repository keeps it, and nothing else. Refused, with nothing
 * written, when someone changed a resource's file on the branch since the last
 * sync: that is pulled first.
 */
export async function push(
  kernel: Kernel,
  actor: Actor,
  workspace: WorkspaceRef,
  options: { message?: string | undefined; drafts?: boolean | undefined } = {},
) {
  const db = kernel.db;
  const remote = await remoteOf(kernel, db, workspace.tenantId);
  if (remote.paused) {
    throw new HttpError(
      409,
      "git_paused",
      "Sync is paused for this tenant. It was imported from another instance: check the repository's settings, then turn sync on.",
    );
  }
  await linkOf(db, workspace);
  return withLease(db, workspace.id, async () => {
    const link = await linkOf(db, workspace);
    // With drafts, what is saved and not yet deployed goes too, for a developer to pick up.
    const manifests = options.drafts
      ? await draftManifests(kernel, db, workspace)
      : await activeConsoleManaged(kernel, db, workspace.id);
    let tip: Tip;
    try {
      tip = await fetchTip(remote, link.branch);
    } catch (error) {
      return failed(db, workspace, actor, "push", remoteProblem(error));
    }
    try {
      const repository = await readRepository(tip.gitdir, tip.commit, remote.folder);
      if (tip.exists) await rememberFolder(db, workspace.tenantId, repository);
      const sides = await sidesOf(manifests, repository);
      const problem = configProblem(repository) ?? sides.problems[0];
      if (problem) return failed(db, workspace, actor, "push", problem);
      const { theirs, mine: local } = sides;
      const synced = rebased(link, repository.folder, theirs);
      const base = synced.synced_files;
      let drafted: Record<string, DraftedFile>;
      if (options.drafts) {
        drafted = draftedOver(
          await sidesOf(await activeConsoleManaged(kernel, db, workspace.id), repository),
          sides,
          await draftKeys(db, workspace.id),
        );
      } else {
        // A branch that is gone, and that this push makes again, has nothing of the drafts' on it.
        const kept: Kept = tip.exists
          ? await draftedFiles(kernel, db, workspace, repository, sides, synced)
          : { files: new Map(), drafted: {} };
        keepDrafted(sides, kept);
        drafted = kept.drafted;
      }
      const moved = [...new Set([...Object.keys(theirs), ...Object.keys(base)])]
        .filter((path) => theirs[path] !== base[path] && theirs[path] !== local[path])
        .sort();
      if (tip.exists && moved.length > 0) {
        await db
          .updateTable("workspace_git")
          .set({ state: "behind", last_error: null, updated_at: new Date() })
          .where("workspace_id", "=", workspace.id)
          .execute();
        await record(db, workspace, actor, {
          kind: "push",
          status: "refused",
          detail: { changedOnBranch: moved },
        });
        return {
          status: "refused" as const,
          state: "behind" as const,
          commit: null,
          changedOnBranch: moved,
        };
      }
      // A branch made by this push starts as the default branch. The console's folder there
      // becomes what the workspace has. A resource file kept anywhere else that the workspace
      // does not have is somebody's work, and is left for a pull to bring in.
      const mayRemove = (path: string) => tip.exists || path.startsWith(`${repository.folder}/`);
      // What the comparison counts as changed here, by the same rule.
      const writes = pushWrites(sides, base, tip.exists);
      const changes = [
        ...sides.mineFiles
          .filter((file) => writes(file.path))
          .map((file) => ({ path: file.path, content: file.content as string | null })),
        ...Object.keys(theirs)
          .filter((path) => local[path] === undefined && writes(path) && mayRemove(path))
          .map((path) => ({ path, content: null })),
      ];
      const left = Object.keys(theirs).filter(
        (path) => local[path] === undefined && !mayRemove(path),
      );
      const state = left.length > 0 ? ("behind" as const) : ("synced" as const);
      if (changes.length === 0 && tip.exists) {
        await settle(
          db,
          workspace,
          tip.commit,
          local,
          withDrafted(sides.said, drafted),
          repository.folder,
        );
        if (!options.drafts) await setBasis(db, workspace.id);
        await record(db, workspace, actor, {
          kind: "push",
          status: "nothing",
          commit: tip.commit,
          ...(sides.warnings.length > 0 ? { detail: { warnings: sides.warnings } } : {}),
        });
        return {
          status: "nothing" as const,
          state: "synced" as const,
          commit: tip.commit,
          changedOnBranch: [],
          warnings: sides.warnings,
        };
      }
      // What the branch would then hold is read as a build would read it. A push never
      // leaves the repository in a state that does not build.
      const changed = new Set(changes.map((change) => change.path));
      const after = parseRepositoryFiles(
        [...sides.remoteFiles.filter((file) => !changed.has(file.path)), ...sides.mineFiles],
        {
          folder: repository.folder,
          roots: repository.config.roots,
          kinds: WORKSPACE_KINDS,
          docs: docsRoots(repository.config, repository.folder),
        },
      );
      if (after.problems.length > 0) {
        return failed(
          db,
          workspace,
          actor,
          "push",
          `Nothing was written: the branch would not build afterwards. ${after.problems.join(" ")} ` +
            "Change or rename one of these resources in the console and deploy it, or correct its file on the branch and pull. Then push again.",
        );
      }
      const unread = sides.unread(sides.mineFiles, after, repository.config.ignore);
      if (unread) {
        return failed(db, workspace, actor, "push", `Nothing was written. ${unread}`);
      }
      const { tree: rootTree } = await git
        .readCommit({ fs, gitdir: tip.gitdir, oid: tip.commit })
        .then((read) => read.commit);
      // A file the branch holds may be removed as git names it; one written is named as a path is.
      const patches = changes.map((change) => ({
        segments: change.content === null ? change.path.split("/") : segmentsOf(change.path),
        content: change.content,
      }));
      const blocked = await inTheWay(tip.gitdir, rootTree, patches);
      if (blocked.length > 0) {
        return failed(db, workspace, actor, "push", wayProblem(blocked));
      }
      const tree = await patchTree(tip.gitdir, rootTree, patches);
      const message = `${options.message ?? "Deploy from the console"}\n\nWorkspace: ${workspace.slug}\n`;
      let commit: string;
      try {
        commit = await commitAndPush(
          remote,
          tip,
          link.branch,
          tree,
          await authorOf(db, actor),
          message,
        );
      } catch (error) {
        return failed(db, workspace, actor, "push", remoteProblem(error));
      }
      await settle(
        db,
        workspace,
        commit,
        local,
        withDrafted(sides.said, drafted),
        repository.folder,
        state,
      );
      // What the branch now holds is what the workspace has deployed, saved drafts aside.
      if (!options.drafts) await setBasis(db, workspace.id);
      // An old file the push left on the branch, kept where the repository keeps it, is said as a pull says it.
      const warnings = readWarnings(after);
      await record(db, workspace, actor, {
        kind: "push",
        status: "done",
        commit,
        message: options.message ?? null,
        detail: {
          files: sides.mineFiles.length,
          written: changes.filter((change) => change.content !== null).length,
          removed: changes.filter((change) => change.content === null).length,
          ...(warnings.length > 0 ? { warnings } : {}),
        },
      });
      return { status: "done" as const, state, commit, changedOnBranch: left.sort(), warnings };
    } finally {
      await rm(tip.gitdir, { recursive: true, force: true });
    }
  });
}

async function settle(
  db: Db,
  workspace: WorkspaceRef,
  commit: string,
  files: Record<string, string>,
  said: Record<string, string>,
  folder: string,
  state: "synced" | "behind" = "synced",
) {
  await db
    .updateTable("workspace_git")
    .set({
      synced_commit: commit,
      synced_files: JSON.stringify(files),
      synced_said: JSON.stringify(said),
      synced_folder: folder,
      state,
      last_error: null,
      updated_at: new Date(),
    })
    .where("workspace_id", "=", workspace.id)
    .execute();
}

async function failed(
  db: Db,
  workspace: WorkspaceRef,
  actor: Actor,
  kind: "push" | "pull",
  problem: string,
) {
  await db
    .updateTable("workspace_git")
    .set({ state: "error", last_error: problem, updated_at: new Date() })
    .where("workspace_id", "=", workspace.id)
    .execute();
  await record(db, workspace, actor, { kind, status: "failed", detail: { problem } });
  return {
    status: "failed" as const,
    state: "error" as const,
    commit: null,
    changedOnBranch: [] as string[],
    problem,
  };
}

async function authorOf(db: Db, actor: Actor): Promise<{ name: string; email: string }> {
  if (actor.principal.type === "member" && actor.principal.id) {
    const member = await db
      .selectFrom("member")
      .select(["name", "email"])
      .where("id", "=", actor.principal.id)
      .executeTakeFirst();
    if (member) return { name: member.name, email: member.email };
  }
  return { name: "Platform", email: "platform@localhost" };
}

/**
 * Reads what changed in the repository's resource files on the branch and
 * deploys it. A resource changed on both sides is a conflict: nothing is
 * deployed until each one is given to "mine" (what the workspace has) or
 * "theirs" (what the branch has).
 */
export async function pull(
  kernel: Kernel,
  actor: Actor,
  workspace: WorkspaceRef,
  options: PullOptions = {},
) {
  for (let tried = 1; ; tried += 1) {
    try {
      return await pullOnce(kernel, actor, workspace, options);
    } catch (error) {
      // Someone deployed while the branch was read: what to deploy is worked out again from that.
      if (!(error instanceof RunsAnother)) throw error;
      if (tried === MOST_PULLS) {
        throw new HttpError(
          409,
          "conflict",
          "Other deploys changed this workspace while the pull ran. The pull changed nothing. Pull again.",
        );
      }
    }
  }
}

/** How often one pull is worked out, when other deploys go on changing the workspace. */
const MOST_PULLS = 5;

interface PullOptions {
  resolutions?: Record<string, "mine" | "theirs"> | undefined;
  /** Paths the pull may delete although it looks like a rename done as a delete and a create. */
  allowDelete?: readonly string[] | undefined;
  /**
   * Asked of what the pull would put on a page or in a query, before anything is deployed: it
   * throws when whoever pulls may not write it, as a save in the console would.
   */
  standing?:
    | ((changes: { kind: string; path: string; body: unknown }[]) => Promise<void>)
    | undefined;
}

async function pullOnce(
  kernel: Kernel,
  actor: Actor,
  workspace: WorkspaceRef,
  options: PullOptions,
) {
  const db = kernel.db;
  const remote = await remoteOf(kernel, db, workspace.tenantId);
  await linkOf(db, workspace);
  return withLease(db, workspace.id, async () => {
    const link = await linkOf(db, workspace);
    const stopped = async (problem: string, suspected: string[] = []) => ({
      ...(await failed(db, workspace, actor, "pull", problem)),
      conflicts: [] as string[],
      applied: [] as string[],
      suspected,
    });
    let tip: Tip;
    try {
      tip = await fetchTip(remote, link.branch);
    } catch (error) {
      return stopped(remoteProblem(error));
    }
    try {
      if (!tip.exists) {
        await record(db, workspace, actor, { kind: "pull", status: "nothing" });
        return {
          status: "nothing" as const,
          state: link.state,
          commit: null,
          conflicts: [],
          applied: [],
        };
      }
      let repository: Repository;
      try {
        repository = await readRepository(tip.gitdir, tip.commit, remote.folder, true);
      } catch (error) {
        if (!(error instanceof TooLarge)) throw error;
        return stopped(error.message);
      }
      await rememberFolder(db, workspace.tenantId, repository);
      const ran = await whatRuns(db, workspace.id);
      const active = await activeConsoleManaged(kernel, db, workspace.id);
      const sides = await sidesOf(active, repository);
      const wrong = configProblem(repository);
      if (wrong) return stopped(wrong);
      const { theirs, mine, remoteFiles, mineFiles, resourceOf } = sides;
      const synced = rebased(link, repository.folder, theirs);
      const base = synced.synced_files;

      // Compare resource by resource: a script is its YAML and its source together, and a
      // resource renamed on one side is its old file and its new one.
      const groups = new Map<string, string[]>();
      for (const path of new Set([
        ...Object.keys(theirs),
        ...Object.keys(mine),
        ...Object.keys(base),
      ])) {
        const resource = resourceOf(path);
        groups.set(resource, [...(groups.get(resource) ?? []), path]);
      }
      const differs = (a: Record<string, string>, b: Record<string, string>, resource: string) =>
        (groups.get(resource) ?? []).some((path) => a[path] !== b[path]);
      // Before files were kept anywhere, a resource was named without the console's folder.
      const chosen = (resource: string) =>
        options.resolutions?.[resource] ??
        (resource.startsWith(`${repository.folder}/`)
          ? options.resolutions?.[resource.slice(repository.folder.length + 1)]
          : undefined);
      const take: string[] = [];
      const conflicts: string[] = [];
      const keep: string[] = [];
      for (const resource of [...groups.keys()].sort()) {
        if (!differs(theirs, mine, resource)) continue;
        const theyChanged = differs(theirs, base, resource);
        const iChanged = (groups.get(resource) ?? []).some(changedHere(sides, synced));
        if (theyChanged && !iChanged) take.push(resource);
        else if (theyChanged && iChanged) {
          const resolution = chosen(resource);
          if (resolution === "theirs") take.push(resource);
          else if (resolution === "mine") keep.push(resource);
          else conflicts.push(resource);
        }
      }
      if (conflicts.length > 0) {
        await db
          .updateTable("workspace_git")
          .set({ state: "conflict", last_error: null, updated_at: new Date() })
          .where("workspace_id", "=", workspace.id)
          .execute();
        await record(db, workspace, actor, {
          kind: "pull",
          status: "refused",
          commit: tip.commit,
          detail: { conflicts, ...(sides.warnings.length > 0 ? { warnings: sides.warnings } : {}) },
        });
        return {
          status: "refused" as const,
          state: "conflict" as const,
          commit: tip.commit,
          conflicts,
          applied: [],
          warnings: sides.warnings,
        };
      }

      // What the workspace would then hold: its own files, with the taken resources as the branch has them.
      const taken = new Set(take);
      const kept = mineFiles.filter((file) => !taken.has(resourceOf(file.path)));
      const merged = [...kept, ...remoteFiles.filter((file) => taken.has(resourceOf(file.path)))];
      const parsed = parseRepositoryFiles(merged, {
        folder: repository.folder,
        roots: repository.config.roots,
        kinds: WORKSPACE_KINDS,
        docs: docsRoots(repository.config, repository.folder),
      });
      if (parsed.problems.length > 0) {
        return stopped(`The files on the branch are not valid: ${parsed.problems.join(" ")}`);
      }
      const unread = sides.unread(kept, parsed);
      if (unread) return stopped(`Nothing was changed. ${unread}`);
      // What a file does not say is kept as the resource has it: the name of its tool.
      const had = new Map(active.map((manifest) => [keyOf(manifest), manifest]));
      // A file that is still on the branch, in a folder `volvel.yaml` now leaves unread, was not
      // deleted by anyone: what it holds is deleted here only when whoever pulls says so (#1113).
      const stays = new Set(parsed.manifests.map(keyOf));
      const leaves = active.filter(
        (one) =>
          !stays.has(keyOf(one)) &&
          !stays.has(one.path) &&
          !options.allowDelete?.includes(one.path),
      );
      const leaving = new Set(leaves.map((one) => one.path));
      const leftThere: { file: string; path: string }[] = [];
      for (const file of Object.keys(mine).sort()) {
        const held = sides.heldIn(file).filter((path) => leaving.has(path));
        if (held.length === 0 || theirs[file] !== undefined || !(await hasFile(tip, file)))
          continue;
        leftThere.push(...held.map((path) => ({ file, path })));
      }
      if (leftThere.length > 0) {
        return {
          ...(await stopped(
            `Nothing was changed. The branch still has these files, but Volvel does not read them now, so this pull would delete what they hold: ${firstOf(leftThere.map((one) => one.file))}. ${howToRead(
              leftThere.map((one) => one.file),
              {
                ...repository.config,
                folder: repository.folder,
                docs: docsRoots(repository.config, repository.folder),
              },
              ON_THE_BRANCH,
            )} Then pull again.`,
            [...new Set(leftThere.map((one) => one.path))],
          )),
          unread: true,
        };
      }
      const docs = docsRoots(repository.config, repository.folder);
      const pagesOnly = pagesOnlyFolders(active);
      const manifests = parsed.manifests.map(({ source, ...manifest }) => {
        const was = had.get(keyOf(manifest));
        // A page the console made is still the console's when its file is where the console
        // writes it, in a folder that docs: names: a pull does not make it read-only here (#990).
        const consoles =
          was !== undefined &&
          was.source === undefined &&
          source?.file ===
            newFileOf(manifest, {
              ...repository.config,
              folder: repository.folder,
              docs,
              pagesOnly,
            });
        return {
          ...manifest,
          ...(source && !consoles ? { source } : {}),
          ...(was?.mcp ? { mcp: was.mcp } : {}),
        };
      });
      if (take.length > 0 && options.standing) {
        // What the branch changes of a page or a query is held to what a console save is.
        await options.standing(
          manifests
            .filter((manifest) => ["dashboard", "interface", "query"].includes(manifest.kind))
            .filter(
              (manifest) =>
                JSON.stringify(had.get(keyOf(manifest))?.body) !== JSON.stringify(manifest.body),
            )
            .map((manifest) => ({ kind: manifest.kind, path: manifest.path, body: manifest.body })),
        );
      }
      if (take.length > 0) {
        try {
          await mutate(db, actor, (trx, audit) =>
            deployConsoleManaged(
              kernel,
              trx,
              audit,
              workspace,
              actor.principal,
              manifests,
              `Pulled ${tip.commit.slice(0, 7)} from ${link.branch}`,
              options.allowDelete ?? [],
              ran,
            ),
          );
        } catch (error) {
          if (!(error instanceof HttpError) || error.statusCode >= 500) throw error;
          const detail = [
            error.message,
            ...(error.issues ?? []).map((issue) => `${issue.path} ${issue.message}`),
          ].join(" ");
          return stopped(
            `What is on the branch cannot be deployed. ${detail}`,
            // What the deploy took for a rename, to be allowed by name when it is not one.
            error.problemCode === "rename_suspected"
              ? (error.issues ?? []).map((issue) => issue.path)
              : [],
          );
        }
      }
      // What the workspace has now, read as the next comparison and push will read it. For a
      // resource kept as "mine", the branch's version is now the base, so the next push replaces
      // it. A file the deploy wrote elsewhere, a pipeline.yaml that is a folder.yaml now, is one
      // the next push writes too (#840).
      const stillActive = await activeConsoleManaged(kernel, db, workspace.id);
      const now = await sidesOf(stillActive, repository);
      // The files of saved drafts that an earlier push put on the branch are left there, as a push leaves them.
      const drafted = await draftedFiles(kernel, db, workspace, repository, now, synced);
      const writes = pushWrites(now, theirs, true);
      const apart = Object.keys({ ...now.mine, ...theirs }).filter(
        (path) => writes(path) && !drafted.files.has(path),
      );
      const ahead = apart.length > 0;
      // A file the workspace still has differently from the branch reads as changed here, which a pull must not hide.
      const said = now.said;
      const stillPagesOnly = pagesOnlyFolders(stillActive);
      for (const path of apart) said[path] = "";
      // Each resource whose files are the branch's is in step with the repository now.
      const apartFiles = new Set(apart);
      await setBasis(db, workspace.id, {
        except: new Set(
          stillActive
            .filter((manifest) =>
              renderRepositoryFiles([manifest], platformKinds, {
                folder: repository.folder,
                roots: repository.config.roots,
                pagesOnly: stillPagesOnly,
                docs,
                ignore: repository.config.ignore,
              }).some((file) => apartFiles.has(file.path)),
            )
            .map(keyOf),
        ),
      });
      await db
        .updateTable("workspace_git")
        .set({
          synced_commit: tip.commit,
          synced_files: JSON.stringify(theirs),
          synced_said: JSON.stringify(withDrafted(said, drafted.drafted)),
          synced_folder: repository.folder,
          state: ahead ? "ahead" : "synced",
          last_error: null,
          updated_at: new Date(),
        })
        .where("workspace_id", "=", workspace.id)
        .execute();
      await record(db, workspace, actor, {
        kind: "pull",
        status: take.length > 0 ? "done" : "nothing",
        commit: tip.commit,
        // The branch's old files, said in the words `volvel deploy` says them, until they are upgraded.
        detail: {
          applied: take,
          kept: keep,
          ...(sides.warnings.length > 0 ? { warnings: sides.warnings } : {}),
        },
      });
      return {
        status: take.length > 0 ? ("done" as const) : ("nothing" as const),
        state: ahead ? ("ahead" as const) : ("synced" as const),
        commit: tip.commit,
        conflicts: [],
        applied: take,
        warnings: sides.warnings,
      };
    } finally {
      await rm(tip.gitdir, { recursive: true, force: true });
    }
  });
}

/** Marks a workspace as holding something its branch does not, after a deploy. */
export async function markAhead(db: Db | Trx, workspaceId: string) {
  await db
    .updateTable("workspace_git")
    .set({ state: "ahead", updated_at: new Date() })
    .where("workspace_id", "=", workspaceId)
    .where("state", "in", ["synced", "never"])
    .execute();
}

export async function gitStatus(kernel: Kernel, workspace: WorkspaceRef) {
  const [repository, link] = await Promise.all([
    kernel.db
      .selectFrom("git_repository")
      .select([
        "url",
        "default_branch",
        "folder",
        "paused",
        "release_branch",
        "file_folder",
        "file_read_at",
      ])
      .where("tenant_id", "=", workspace.tenantId)
      .executeTakeFirst(),
    kernel.db
      .selectFrom("workspace_git")
      .selectAll()
      .where("workspace_id", "=", workspace.id)
      .executeTakeFirst(),
  ]);
  return { repository, link };
}

export async function removeRepository(kernel: Kernel, actor: Actor, tenantId: string) {
  return mutate(kernel.db, actor, async (trx, audit) => {
    await trx.deleteFrom("workspace_git").where("tenant_id", "=", tenantId).execute();
    const removed = await trx
      .deleteFrom("git_repository")
      .where("tenant_id", "=", tenantId)
      .returning("url")
      .executeTakeFirst();
    if (!removed) throw notFound("The repository");
    await audit({
      action: "git_repository.deleted",
      targetType: "git_repository",
      targetId: tenantId,
      tenantId,
      details: { url: removed.url },
    });
  });
}

/** Reaches the repository again with the stored token, and keeps when that worked. */
export async function checkRepository(kernel: Kernel, actor: Actor, tenantId: string) {
  const remote = await remoteOf(kernel, kernel.db, tenantId);
  let problem: string | null = null;
  try {
    const tip = await fetchTip(remote, remote.defaultBranch);
    try {
      if (tip.exists) {
        await rememberFolder(
          kernel.db,
          tenantId,
          await readRepository(tip.gitdir, tip.commit, remote.folder, true),
        );
      }
    } catch {
      // A branch too large to read, or with a file that cannot be read, is a pull's to say.
    } finally {
      await rm(tip.gitdir, { recursive: true, force: true });
    }
  } catch (error) {
    problem = remoteProblem(error);
  }
  return mutate(kernel.db, actor, async (trx, audit) => {
    const row = problem
      ? await trx
          .selectFrom("git_repository")
          .selectAll()
          .where("tenant_id", "=", tenantId)
          .executeTakeFirstOrThrow()
      : await trx
          .updateTable("git_repository")
          .set({ verified_at: new Date() })
          .where("tenant_id", "=", tenantId)
          .returningAll()
          .executeTakeFirstOrThrow();
    await audit({
      action: "git_repository.checked",
      targetType: "git_repository",
      targetId: tenantId,
      tenantId,
      details: { ok: problem === null, ...(problem ? { problem } : {}) },
    });
    return { ok: problem === null, problem, repository: row };
  });
}

/**
 * Carries out a deploy that is not a sync's, and marks the workspace ahead of its branch when what
 * the branch has a file for is different after it. A deploy of code alone changes no file.
 */
export async function markingAhead<T>(
  trx: Trx,
  workspaceId: string,
  deploy: () => Promise<T>,
): Promise<T> {
  const content = async () =>
    (
      await sql<{ hash: string | null }>`
        select md5(jsonb_agg(
          jsonb_build_array(key, kind, path, title, body) order by key
        )::text) as hash
        from resource
        where workspace_id = ${workspaceId} and ownership = 'ui' and path not like 'core/%'
      `.execute(trx)
    ).rows[0]?.hash;
  // Held as the deploy will hold it, so that no other deploy or pull comes between the two reads.
  await lockWorkspace(trx, workspaceId);
  const before = await content();
  const result = await deploy();
  if ((await content()) !== before) await markAhead(trx, workspaceId);
  return result;
}

export interface CompareFile {
  /** From the repository's root. */
  path: string;
  /** The resource the file belongs to, as a pull names it in `conflicts` and `resolutions`. */
  resource: string;
  /** Changed in the workspace since the last sync. */
  here: boolean;
  /** Changed on the branch since the last sync. */
  branch: boolean;
  /** Its resource was changed on both sides, differently: a pull would ask which to keep. */
  conflict: boolean;
  /**
   * What the difference is. A file only the workspace has is new here, unless the two last
   * agreed on it: then the branch removed it. The same the other way round. `new_here` is
   * what a resource made in the console, or taken over from the repository's code, looks like.
   */
  change: "new_here" | "removed_here" | "new_there" | "removed_there" | "changed";
  /** For a conflict, both versions, so they can be set side by side. */
  mine?: string | null;
  theirs?: string | null;
}

/**
 * The workspace beside its branch, file by file, without changing either:
 * what each side changed since they last agreed, and both versions of a file
 * changed on both. With `drafts`, the workspace's side includes its drafts.
 */
export async function compareWithBranch(
  kernel: Kernel,
  workspace: WorkspaceRef,
  options: { drafts?: boolean } = {},
) {
  const db = kernel.db;
  const remote = await remoteOf(kernel, db, workspace.tenantId);
  const link = await linkOf(db, workspace);
  const tip = await fetchTip(remote, link.branch).catch((error) => {
    throw new HttpError(409, "repository_unreachable", remoteProblem(error));
  });
  try {
    const repository = tip.exists
      ? await readRepository(tip.gitdir, tip.commit, remote.folder)
      : {
          files: [],
          config: { roots: [], ignore: [], docs: [] },
          problems: [],
          folder: remote.folder,
          folderFrom: "setting" as const,
        };
    const sides = await sidesOf(
      options.drafts
        ? await draftManifests(kernel, db, workspace)
        : await activeConsoleManaged(kernel, db, workspace.id),
      repository,
    );
    const synced = rebased(link, repository.folder, sides.theirs);
    if (!options.drafts && tip.exists) {
      keepDrafted(sides, await draftedFiles(kernel, db, workspace, repository, sides, synced));
    }
    const { theirs, mine, remoteFiles, mineFiles } = sides;
    const base = synced.synced_files;
    const paths = [
      ...new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(base)]),
    ].sort();
    // As a pull sees it: a resource changed on both sides is in conflict, whichever of its
    // files each side changed.
    const here = changedHere(sides, synced);
    // A file a push writes is changed here, so Push counts what Files that differ lists (#840).
    const writes = pushWrites(sides, base, tip.exists);
    const resources = (which: (path: string) => boolean) =>
      new Set(paths.filter(which).map((path) => sides.resourceOf(path)));
    const [touchedHere, changedThere] = [
      resources(here),
      tip.exists ? resources((path) => theirs[path] !== base[path]) : new Set(),
    ];
    const files: CompareFile[] = [];
    for (const path of paths) {
      if (theirs[path] === mine[path]) continue;
      const resource = sides.resourceOf(path);
      const conflict = touchedHere.has(resource) && changedThere.has(resource);
      files.push({
        path,
        resource,
        here: here(path) || writes(path),
        branch: tip.exists && theirs[path] !== base[path],
        conflict,
        change:
          theirs[path] === undefined
            ? base[path] === undefined
              ? "new_here"
              : "removed_there"
            : mine[path] === undefined
              ? base[path] === undefined
                ? "new_there"
                : "removed_here"
              : "changed",
        ...(conflict
          ? {
              mine: mineFiles.find((file) => file.path === path)?.content ?? null,
              theirs: remoteFiles.find((file) => file.path === path)?.content ?? null,
            }
          : {}),
      });
    }
    const head = tip.exists
      ? await git.readCommit({ fs, gitdir: tip.gitdir, oid: tip.commit }).then((read) => ({
          commit: tip.commit,
          message: read.commit.message.split("\n")[0] ?? "",
          author: read.commit.author.name,
          at: new Date(read.commit.author.timestamp * 1000).toISOString(),
        }))
      : null;
    return {
      branch: link.branch,
      exists: tip.exists,
      head,
      syncedCommit: link.synced_commit,
      ahead: files.filter((file) => file.here).length,
      behind: files.filter((file) => file.branch).length,
      conflicts: files.filter((file) => file.conflict).length,
      files,
      // What the branch holds now: an old file a developer upgraded since the last pull is not said.
      warnings: sides.warnings,
    };
  } finally {
    await rm(tip.gitdir, { recursive: true, force: true });
  }
}

/** The workspace's console-managed resources with its drafts laid over them. */
export async function draftManifests(
  kernel: Kernel,
  db: Db,
  workspace: WorkspaceRef,
): Promise<BundleManifest[]> {
  const deployed = await activeConsoleManaged(kernel, db, workspace.id);
  const drafts = await db
    .selectFrom("resource_draft")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .execute();
  // By key: a draft that renames a resource replaces its file with one at the new path.
  const byKey = new Map(deployed.map((manifest) => [keyOf(manifest), manifest]));
  for (const draft of drafts) {
    // A draft that keeps its resource the repository's is not the console's file: the repository
    // is changed by whoever writes it (`volvel pull` lists what to change).
    if (keepsRepository(draft.body)) continue;
    if (draft.deleted) byKey.delete(draft.key);
    else byKey.set(draft.key, draftManifest(draft, byKey.get(draft.key)));
  }
  return [...byKey.values()];
}

/**
 * A draft as a manifest, laid over the deployed resource it changes (`was`): what a pull writes
 * as its files, and what the assistant reads a draft as (#264).
 */
export function draftManifest(
  draft: {
    kind: string;
    schema_version: number;
    path: string;
    key: string;
    title: string | null;
    body: unknown;
  },
  was: BundleManifest | undefined,
): BundleManifest {
  const title = draft.title ?? was?.title;
  return {
    kind: draft.kind,
    schemaVersion: draft.schema_version,
    path: draft.path,
    ...(draft.key !== draft.path ? { key: draft.key } : {}),
    ...(title ? { title } : {}),
    ...(was?.mcp ? { mcp: was.mcp } : {}),
    ...(was?.source
      ? {
          source: {
            ...was.source,
            file: movedFile(was.source.file, draft.kind, was.path, draft.path),
          },
        }
      : {}),
    ownership: "ui",
    body: draft.body as Record<string, unknown>,
  };
}

/**
 * Commits what a production workspace now runs to its release branch, after a
 * promotion. Written, never read. A failure is recorded against the workspace
 * and never undoes the promotion: it is shown with a way to try again.
 */
export async function pushRelease(
  kernel: Kernel,
  actor: Actor,
  workspace: WorkspaceRef,
  options: { version: number },
): Promise<{
  status: "done" | "nothing" | "failed" | "off";
  branch: string | null;
  problem?: string;
}> {
  const db = kernel.db;
  const repository = await db
    .selectFrom("git_repository")
    .select(["release_branch", "paused"])
    .where("tenant_id", "=", workspace.tenantId)
    .executeTakeFirst();
  if (!repository?.release_branch || repository.paused) return { status: "off", branch: null };
  const branch = `${repository.release_branch}/${workspace.slug}`;
  const remote = await remoteOf(kernel, db, workspace.tenantId);
  let tip: Tip;
  try {
    tip = await fetchTip(remote, branch);
  } catch (error) {
    const problem = remoteProblem(error);
    await record(db, workspace, actor, {
      kind: "push",
      status: "failed",
      message: problem,
      detail: { release: branch, version: options.version },
    });
    return { status: "failed", branch, problem };
  }
  try {
    // The branch is what production runs, and no more: a resource file there that
    // production does not have is removed, wherever it is kept.
    const repository = await readRepository(tip.gitdir, tip.commit, remote.folder);
    const sides = await sidesOf(await activeConsoleManaged(kernel, db, workspace.id), repository);
    const files = sides.mineFiles;
    const changes = [
      ...files
        .filter((file) => sides.theirs[file.path] !== sides.mine[file.path])
        .map((file) => ({
          segments: segmentsOf(file.path),
          content: file.content as string | null,
        })),
      ...Object.keys(sides.theirs)
        .filter((path) => sides.mine[path] === undefined)
        .map((path) => ({ segments: path.split("/"), content: null })),
    ];
    if (tip.exists && changes.length === 0) {
      await record(db, workspace, actor, {
        kind: "push",
        status: "nothing",
        commit: tip.commit,
        detail: { release: branch, version: options.version },
      });
      return { status: "nothing", branch };
    }
    const { tree: rootTree } = await git
      .readCommit({ fs, gitdir: tip.gitdir, oid: tip.commit })
      .then((read) => read.commit);
    const fail = async (problem: string) => {
      await record(db, workspace, actor, {
        kind: "push",
        status: "failed",
        message: problem,
        detail: { release: branch, version: options.version },
      });
      return { status: "failed" as const, branch, problem };
    };
    const blocked = await inTheWay(tip.gitdir, rootTree, changes);
    if (blocked.length > 0) return fail(wayProblem(blocked));
    let commit: string;
    try {
      commit = await commitAndPush(
        remote,
        tip,
        branch,
        await patchTree(tip.gitdir, rootTree, changes),
        await authorOf(db, actor),
        `Promoted version ${options.version} to ${workspace.slug}\n\nWorkspace: ${workspace.slug}\n`,
      );
    } catch (error) {
      return fail(remoteProblem(error));
    }
    await record(db, workspace, actor, {
      kind: "push",
      status: "done",
      commit,
      detail: { release: branch, version: options.version, files: files.length },
    });
    return { status: "done", branch };
  } finally {
    await rm(tip.gitdir, { recursive: true, force: true });
  }
}

/**
 * Commits the tenant's access, as it now is, to the tenant's branch: one file
 * for each group, service account, role and binding, under `tenant/`. Like
 * every commit the platform makes, it is never to the default branch: a
 * developer merges it. A release has applied by the time this runs, and a
 * failure here leaves it applied: the next release commits the difference.
 */
export async function pushTenantAccess(
  kernel: Kernel,
  actor: Actor,
  tenantId: string,
  release: { number: number; message?: string | null },
): Promise<{
  status: "done" | "nothing" | "failed" | "off";
  branch: string | null;
  problem?: string;
}> {
  const db = kernel.db;
  const repository = await db
    .selectFrom("git_repository")
    .select(["tenant_branch", "paused"])
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  if (!repository?.tenant_branch || repository.paused) return { status: "off", branch: null };
  const branch = repository.tenant_branch;
  const remote = await remoteOf(kernel, db, tenantId);
  let tip: Tip;
  try {
    tip = await fetchTip(remote, branch);
  } catch (error) {
    return { status: "failed", branch, problem: remoteProblem(error) };
  }
  try {
    const files = renderTenantFiles(await currentAccess(db, tenantId));
    const { tree: rootTree } = await git
      .readCommit({ fs, gitdir: tip.gitdir, oid: tip.commit })
      .then((read) => read.commit);
    // The folder is replaced whole. A file or a symlink with its name is somebody else's.
    const blocked = await inTheWay(tip.gitdir, rootTree, [
      { segments: [TENANT_FOLDER, "any"], content: "" },
    ]);
    if (blocked.includes(TENANT_FOLDER)) {
      return { status: "failed", branch, problem: wayProblem([TENANT_FOLDER]) };
    }
    const tree = await replaceAt(
      tip.gitdir,
      rootTree,
      [TENANT_FOLDER],
      await writeFiles(tip.gitdir, files),
    );
    if (tip.exists && tree === rootTree) return { status: "nothing", branch };
    const author = await authorOf(db, actor);
    const now = Math.floor(Date.now() / 1000);
    const commit = await git.writeCommit({
      fs,
      gitdir: tip.gitdir,
      commit: {
        tree: tree ?? (await git.writeTree({ fs, gitdir: tip.gitdir, tree: [] })),
        parent: [tip.commit],
        message: `${release.message?.trim() || `Access change ${release.number}`}\n\nAccess change: ${release.number}\n`,
        author: { ...author, timestamp: now, timezoneOffset: 0 },
        committer: {
          name: "Platform",
          email: "platform@localhost",
          timestamp: now,
          timezoneOffset: 0,
        },
      },
    });
    await git.writeRef({
      fs,
      gitdir: tip.gitdir,
      ref: `refs/heads/${branch}`,
      value: commit,
      force: true,
    });
    try {
      await git.push({
        fs,
        http,
        gitdir: tip.gitdir,
        url: remote.url,
        ref: branch,
        remoteRef: `refs/heads/${branch}`,
        onAuth: remote.onAuth,
      });
    } catch (error) {
      return { status: "failed", branch, problem: remoteProblem(error) };
    }
    return { status: "done", branch };
  } finally {
    await rm(tip.gitdir, { recursive: true, force: true });
  }
}
