/**
 * `volvel pull`: the workspace's console resources, drafts included, written
 * as the files `platform/` holds, so a change made in the console reaches the
 * repository. A resource whose file the repository keeps somewhere else is
 * written there. What was written is remembered, so a file changed here since
 * is never overwritten without `--force`.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  docsRoots,
  isFolderResourceFile,
  notReadBack,
  ontoWritten,
  parseRepositoryFiles,
  RESOURCE_FOLDER,
  type RepositoryConfig,
  resourceOfFile,
  sameResourceFile,
} from "@volvel/manifest";
import { readRepositoryConfig, WORKSPACE_KINDS } from "./build.js";
import { CliError, type Io, loadSettings, locate, refusal, request } from "./cli.js";
import { insideFolder, onDiskInside } from "./inside.js";
import { type ConsoleMovedResource, type MovedResource, movedReport } from "./moved.js";

/** What the last pull wrote, by path under `platform/`. */
export interface Pulled {
  workspace: string;
  at: string;
  files: Record<string, string>;
  /**
   * The console's drafts this folder now holds, at the revision taken: a
   * deploy of it says so, and the drafts are cleared.
   */
  drafts?: Record<string, number>;
  /** What it wrote outside `platform/`, by path from the repository's root. */
  elsewhere?: Record<string, string>;
}

/** Where a repository keeps what its last pull wrote. */
export const pulledFile = (directory: string): string =>
  join(directory, ".platform", "pulled.json");

export async function readPulled(directory: string): Promise<Pulled | undefined> {
  return readState(pulledFile(directory));
}

/** What the last pull wrote. A record that cannot be read is said so, with how to start it afresh. */
async function readState(file: string): Promise<Pulled | undefined> {
  const text = await readText(file);
  if (!text) return undefined;
  try {
    return JSON.parse(text) as Pulled;
  } catch {
    throw new CliError(
      `${file} is not valid JSON, so the files the last pull wrote are not known. Delete it and run pull again: files that differ will be kept, and pull --force takes the console's.`,
    );
  }
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function walk(root: string, dir = root): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(root, full)));
    else {
      const file = relative(root, full).split(sep).join("/");
      if (isFolderResourceFile(file)) found.push(file);
    }
  }
  return found;
}

const readText = (file: string) => readFile(file, "utf8").catch(() => undefined);

/** What to write over a file that is here: the change, put into the file as it was written. */
const asWritten = (path: string, here: string | undefined, content: string) =>
  here !== undefined && path.endsWith(".yaml") ? ontoWritten(here, content) : content;

export interface PullReport {
  written: { path: string; how: "new" | "updated" }[];
  removed: string[];
  unchanged: number;
  /**
   * Changed here and not overwritten. `force` says whether `--force` takes the console's: a file
   * no pull wrote, and the console has no resource for, is the repository's own, `--force` or not.
   */
  kept: { path: string; why: string; force: boolean }[];
}

/** Why a file is not written: a pull writes only inside the repository. */
const OUTSIDE = "is not a path inside the repository, so it was not written";

/** Works out and does what a pull changes in `folder`. Exported for its tests. */
export async function pullInto(
  folder: string,
  stateFile: string,
  workspace: string,
  files: { path: string; content: string }[],
  force: boolean,
  drafts: { path: string; revision: number }[] = [],
  /**
   * The files of resources the repository keeps outside `platform/`, by path from
   * `directory`. Each is written where it is. One that already says the same thing is
   * left as its author wrote it.
   */
  elsewhere?: {
    directory: string;
    files: { path: string; content: string; resource?: string }[];
  },
  /**
   * The resources the console moved or renamed: each path they had, and the path they have now.
   * A file here at an old path is the resource before its move, not one a deploy would add.
   */
  moved: ReadonlyMap<string, string> = new Map(),
): Promise<PullReport> {
  // The repository's root: a folder or a record kept through a link to somewhere else is not in it.
  const repository = elsewhere?.directory ?? dirname(folder);
  if (!(await onDiskInside(stateFile, repository))) {
    throw new CliError(
      `${stateFile} leads outside the repository, through a link. Remove the link and run pull again.`,
    );
  }
  const before = await readState(stateFile);
  // What another workspace's pull wrote says nothing about this one's files.
  const last = before?.workspace === workspace ? before.files : {};
  const report: PullReport = { written: [], removed: [], unchanged: 0, kept: [] };
  const next: Record<string, string> = {};
  const wanted = new Map(files.map((file) => [file.path, file.content]));

  for (const [path, content] of wanted) {
    const target = await insideFolder(folder, path, repository);
    if (target === undefined) {
      report.kept.push({ path, why: OUTSIDE, force: false });
      continue;
    }
    const here = await readText(target);
    // A file that says the same is left as it is written here, comments and all.
    if (here !== undefined && sameResourceFile(path, here, content)) {
      report.unchanged += 1;
      next[path] = sha(here);
      continue;
    }
    const untouched = here === undefined || last[path] === sha(here);
    if (!untouched && !force) {
      report.kept.push({
        path,
        why: last[path]
          ? "changed here since it was pulled"
          : "changed in the console, and not the same here",
        force: true,
      });
      if (last[path]) next[path] = last[path];
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    const writing = asWritten(path, here, content);
    await writeFile(target, writing);
    next[path] = sha(writing);
    report.written.push({ path, how: here === undefined ? "new" : "updated" });
  }
  // A file the repository keeps in this folder for a resource kept elsewhere (a docs folder's
  // file, say) is written below with the others kept there: it is not one the console lacks.
  const keptElsewhere = new Set(
    (elsewhere?.files ?? []).map((file) => resolve(elsewhere?.directory ?? "", file.path)),
  );
  // Where the console has each resource now, by the file it has here: a file at the old path of a
  // moved resource whose new file this pull holds is the resource before its move.
  const wantedResources = new Set([...wanted.keys()].map(resourceOfFile));
  const movedTo = (path: string) => {
    const now = moved.get(resourceOfFile(path));
    return now !== undefined && wantedResources.has(now) ? now : undefined;
  };
  // What the console no longer has goes, unless it was changed here.
  for (const path of await walk(folder)) {
    if (wanted.has(path) || keptElsewhere.has(resolve(folder, path))) continue;
    const here = (await readText(join(folder, ...path.split("/")))) ?? "";
    const now = movedTo(path);
    // Only a file a pull wrote is the pull's to remove, `--force` or not, but for a resource the
    // console moved: its file at the old path is the console's, and `--force` takes the move.
    if (last[path] === sha(here) || (force && (path in last || now !== undefined))) {
      const target = await insideFolder(folder, path, repository);
      if (target === undefined) {
        // Said once: no pull writes or removes it, so the record forgets it.
        report.kept.push({ path, why: OUTSIDE, force: false });
        continue;
      }
      await rm(target);
      report.removed.push(path);
    } else if (now !== undefined) {
      report.kept.push({
        path,
        why: `moved in the console to ${now}. Delete this file`,
        force: true,
      });
    } else {
      report.kept.push(
        last[path]
          ? {
              path,
              why: "removed in the console, and changed here since it was pulled",
              force: true,
            }
          : { path, why: "not in the console: a deploy of this folder would add it", force: false },
      );
    }
  }
  const lastElsewhere = before?.workspace === workspace ? (before.elsewhere ?? {}) : {};
  const nextElsewhere: Record<string, string> = {};
  const keptResources = new Set<string>();
  for (const { path, content, resource } of elsewhere?.files ?? []) {
    const target = await insideFolder(repository, path);
    if (target === undefined) {
      report.kept.push({ path: `/${path}`, why: OUTSIDE, force: false });
      if (resource) keptResources.add(resource);
      continue;
    }
    const here = await readText(target);
    if (here !== undefined && sameResourceFile(path, here, content)) {
      report.unchanged += 1;
      nextElsewhere[path] = sha(here);
      continue;
    }
    const untouched = here === undefined || lastElsewhere[path] === sha(here);
    if (!untouched && !force) {
      report.kept.push({
        path: `/${path}`,
        why: lastElsewhere[path]
          ? "changed here since it was pulled"
          : "changed in the console, and not the same here",
        force: true,
      });
      if (resource) keptResources.add(resource);
      if (lastElsewhere[path]) nextElsewhere[path] = lastElsewhere[path];
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    const writing = asWritten(path, here, content);
    await writeFile(target, writing);
    nextElsewhere[path] = sha(writing);
    report.written.push({ path: `/${path}`, how: here === undefined ? "new" : "updated" });
  }
  // Only what a pull wrote is ever removed out there: the rest is the repository's own.
  for (const path of Object.keys(lastElsewhere)) {
    if (path in nextElsewhere || (elsewhere?.files ?? []).some((file) => file.path === path)) {
      continue;
    }
    const target = await insideFolder(repository, path);
    if (target === undefined) {
      // Said once: no pull writes or removes it, so the record forgets it.
      report.kept.push({ path: `/${path}`, why: OUTSIDE, force: false });
      continue;
    }
    const here = await readText(target);
    if (here === undefined) continue;
    if (lastElsewhere[path] === sha(here) || force) {
      await rm(target);
      report.removed.push(`/${path}`);
    } else {
      report.kept.push({
        path: `/${path}`,
        why: "removed or moved in the console, and changed here since it was pulled",
        force: true,
      });
      nextElsewhere[path] = lastElsewhere[path] as string;
    }
  }
  // A draft whose file was kept as it is here was not taken, and a deploy must not clear it.
  const keptStems = new Set([
    ...report.kept.map((one) => resourceOfFile(one.path)),
    ...keptResources,
  ]);
  const taken = Object.fromEntries(
    drafts
      .filter((draft) => !keptStems.has(draft.path))
      .map((draft) => [draft.path, draft.revision]),
  );
  await mkdir(dirname(stateFile), { recursive: true });
  const state: Pulled = {
    workspace,
    at: new Date().toISOString(),
    files: next,
    drafts: taken,
    ...(Object.keys(nextElsewhere).length > 0 ? { elsewhere: nextElsewhere } : {}),
  };
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  return report;
}

/**
 * The files a pull was given that a build of this repository would not read as the resource they
 * are for (#1113): an instance from before it was told of `docs` gives a page in the console's folder.
 */
function unreadHere(
  files: readonly { path: string; content: string; resource?: string }[],
  config: RepositoryConfig,
  folder: string,
): string[] {
  const places = { ...config, folder, docs: docsRoots(config, folder) };
  return notReadBack(
    files.flatMap((file) => (file.resource ? [{ file: file.path, path: file.resource }] : [])),
    parseRepositoryFiles(files, { ...places, kinds: WORKSPACE_KINDS }),
    places,
  );
}

export async function pull(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      resources: { type: "string" },
      tenant: { type: "string" },
      workspace: { type: "string" },
      deployed: { type: "boolean" },
      force: { type: "boolean" },
    },
  });
  const directory = resolve(values.dir ?? ".");
  // A file under one of the repository's roots is named for its path, and is not made to say it.
  const config = await readRepositoryConfig(directory);
  const resources = values.resources ?? config.resources ?? RESOURCE_FOLDER;
  const settings = await loadSettings(io.env);
  const { base, workspace } = await locate(settings, values.tenant, values.workspace);
  const query = new URLSearchParams({
    ...(values.deployed ? { drafts: "false" } : {}),
    ...(config.roots.length > 0 ? { roots: config.roots.join(",") } : {}),
    // Where the file of a page or a folder made in the console goes, by what volvel.yaml says (#990).
    ...(config.docs.length > 0 ? { docs: config.docs.join(",") } : {}),
    ...(config.ignore.length > 0 ? { ignore: config.ignore.join(",") } : {}),
    ...(resources !== RESOURCE_FOLDER || config.docs.length > 0 ? { folder: resources } : {}),
  }).toString();
  const reply = await request(
    settings.url,
    `${base}/resource-files${query ? `?${query}` : ""}`,
    settings.token,
  );
  if (reply.status !== 200) throw refusal(reply, "read the workspace's console resources");
  const { files, elsewhere, drafts, bundleVersion, basis, inCode, moved, consoleMoved } =
    reply.body as {
      files: { path: string; content: string }[];
      /** Not sent by a server from before files were kept anywhere. */
      elsewhere?: { path: string; content: string; resource?: string }[];
      drafts: { path: string; revision: number; deleted: boolean }[];
      bundleVersion: number | null;
      /** What each deployed resource is. Not sent by a server from before a deploy checked it. */
      basis?: { path: string; hash: string }[];
      /** Taken over from code in the console and possibly still defined there. Not sent by an older server. */
      inCode?: { path: string; kind: string; file?: string }[];
      /** The repository's resources the console moved with their folder. Not sent by an older server. */
      moved?: MovedResource[];
      /** The console's own resources with a new path. Not sent by an older server. */
      consoleMoved?: ConsoleMovedResource[];
    };
  const folder = join(directory, resources);
  // From the repository's root: a file in the folder, or one kept anywhere, written `/so`.
  const shown = (path: string) => (path.startsWith("/") ? path.slice(1) : `${resources}/${path}`);
  const report = await pullInto(
    folder,
    pulledFile(directory),
    workspace.id,
    files,
    values.force === true,
    drafts,
    { directory, files: elsewhere ?? [] },
    new Map([...(consoleMoved ?? []), ...(moved ?? [])].map((one) => [one.from, one.to])),
  );
  // What this pull took is what the repository has now: a deploy of it is not refused for the
  // console's changes that it brought in. A file kept as it is here took nothing.
  const left = new Set(
    report.kept.map((one) =>
      one.path.startsWith("/")
        ? ((elsewhere ?? []).find((file) => `/${file.path}` === one.path)?.resource ?? one.path)
        : resourceOfFile(one.path),
    ),
  );
  // Only a resource whose file this pull wrote, or holds already, is in step: never one it did not bring.
  const brought = new Set([
    ...files.map((file) => resourceOfFile(file.path)),
    ...(elsewhere ?? []).flatMap((file) => (file.resource ? [file.resource] : [])),
  ]);
  const taken = (basis ?? []).filter((one) => brought.has(one.path) && !left.has(one.path));
  if (taken.length > 0) {
    const told = await request(settings.url, `${base}/resource-basis`, settings.token, {
      method: "POST",
      body: { resources: taken },
    });
    // Someone who may pull and may not deploy has no deploy to hold back; an older instance has no check.
    if (told.status >= 500) {
      io.err(
        "Warning: the instance did not take what this pull brought in, so the next deploy may be refused as console_changed. Run pull again.",
      );
    }
  }
  const lost = unreadHere(
    [
      ...files.map((file) => ({
        ...file,
        path: `${resources}/${file.path}`,
        resource: resourceOfFile(file.path),
      })),
      ...(elsewhere ?? []),
    ],
    config,
    resources,
  );
  if (lost.length > 0) {
    io.err(
      `Warning: Volvel does not read these files back, so a deploy of this repository would leave out what they hold: ${lost.join(", ")}. If the instance is older than this CLI, upgrade it. If not, change roots, docs, ignore or resources in volvel.yaml, so that Volvel reads the folder of each file. Then run pull again.`,
    );
  }
  for (const file of report.written) io.out(`  ${file.how.padEnd(8)} ${shown(file.path)}`);
  for (const path of report.removed) io.out(`  removed  ${shown(path)}`);
  const from = [
    bundleVersion !== null ? `version ${bundleVersion}` : "nothing deployed",
    values.deployed ? "" : `${drafts.length} ${drafts.length === 1 ? "draft" : "drafts"}`,
  ]
    .filter(Boolean)
    .join(" and ");
  io.out(
    `Pulled ${files.length + (elsewhere?.length ?? 0)} ${files.length + (elsewhere?.length ?? 0) === 1 ? "file" : "files"} from ${values.workspace} (${from}): ` +
      `${report.written.filter((one) => one.how === "new").length} new, ` +
      `${report.written.filter((one) => one.how === "updated").length} updated, ` +
      `${report.removed.length} removed, ${report.unchanged} unchanged.`,
  );
  // What to change in the repository is said whatever was kept: it is what to do next.
  for (const one of (inCode ?? []).filter((one) => !left.has(one.path))) {
    io.err(
      `${one.path} (${one.kind}) was taken over in the console, and is still defined in code${
        one.file ? ` at ${one.file}` : `, by the name ${one.path}`
      }. Remove it from the TypeScript: until you do, a deploy is refused as defined twice, in the code and in ${resources}/.`,
    );
  }
  for (const line of await movedReport(directory, moved ?? [], consoleMoved ?? [])) io.err(line);
  if (report.kept.length > 0) {
    io.err(
      [
        `${report.kept.length} ${report.kept.length === 1 ? "file was" : "files were"} not overwritten:`,
        ...report.kept.map((one) => `  ${shown(one.path)}: ${one.why}`),
        // `--force` is offered only when it changes one of them.
        report.kept.some((one) => one.force)
          ? "Keep your change, or run pull again with --force to take the console's."
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    return 1;
  }
  if (files.length > 0) {
    io.out(
      `${resources}/ holds the workspace's whole set of console resources: a deploy of this repository replaces the set with it.`,
    );
  }
  return 0;
}
