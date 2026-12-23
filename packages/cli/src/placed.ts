import {
  type BundleManifest,
  docsRoots,
  newFileOf,
  notReadBack,
  pagesOnlyFolders,
  parseRepositoryFiles,
  parseResourceFiles,
  platformKinds,
  type RepositoryConfig,
  renderRepositoryFiles,
  resourceOfFile,
} from "@volvel/manifest";
import { WORKSPACE_KINDS } from "./build.js";

interface File {
  path: string;
  content: string;
}
/** A file by its path from the repository's root, and the path of the resource it belongs to. */
interface Placed extends File {
  resource: string;
}

/** What a pull writes, and what it may not: then it writes nothing. */
export interface PlacedFiles {
  /** By their path in the console's folder, each named for its resource as an instance names it. */
  files: File[];
  /** The rest, by their path from the repository's root. */
  elsewhere: Placed[];
  /** The files that a build of this repository would not read as the resource they are for. */
  lost: string[];
  /** The files the instance gave twice, for two resources: which is which is not known. */
  twice: string[];
}

const FOLDER_END = "/folder.yaml";
/** The kind of the resource that a file is for, by the file's name. */
export const kindOf = (file: string) =>
  file.endsWith(".md")
    ? "doc"
    : file.endsWith(FOLDER_END)
      ? "folder"
      : (/\.([a-z][a-z0-9_]*)\.(?:yaml|ts)$/.exec(file)?.[1] ?? "");

/**
 * Puts the files an instance gave where this repository reads each one back as the same resource
 * (#1113), by the rule the console's push has (`newFileOf`). An instance names them as if there
 * were no `volvel.yaml`, so this works with one from before the rule too, and a long list of
 * folders never goes in an address.
 */
export function placeFiles(
  given: { files: readonly File[]; elsewhere: readonly (File & { resource?: string })[] },
  /** The paths of the workspace's resources, as the instance says them beside the files. */
  known: ReadonlySet<string>,
  config: RepositoryConfig,
  folder: string,
): PlacedFiles {
  // Before 0.15.0 the folder `docs/x` had the file of the folder of pages `x`.
  const resourceOf = (file: string) => {
    const usual = resourceOfFile(file);
    const other = `docs/${usual}`;
    return file === `${other}.yaml` &&
      kindOf(file) === "folder" &&
      !known.has(usual) &&
      known.has(other)
      ? other
      : usual;
  };
  const paths = given.files.map((file) => file.path);
  const twice = [...new Set(paths.filter((path, index) => paths.indexOf(path) !== index))];
  const kept = given.elsewhere.flatMap((file) =>
    file.resource === undefined ? [] : [{ ...file, resource: file.resource }],
  );
  const own = given.files.map((file) => ({
    ...file,
    kind: kindOf(file.path),
    resource: resourceOf(file.path),
  }));
  const places = {
    ...config,
    folder,
    docs: docsRoots(config, folder),
    pagesOnly: pagesOnlyFolders([
      ...own.map(({ kind, resource }) => ({ kind, path: resource })),
      ...kept.map((file) => ({ kind: kindOf(file.path), path: file.resource })),
    ]),
  };
  let placed: Placed[] = own.map(({ kind, resource, path, content }) => ({
    path:
      kind === "doc" || kind === "folder"
        ? newFileOf({ kind, path: resource }, places)
        : `${folder}/${path}`,
    content,
    resource,
  }));
  const lostOf = () => {
    const all = [...placed, ...kept];
    return notReadBack(
      all.map((file) => ({ file: file.path, path: file.resource })),
      parseRepositoryFiles(all, { ...places, kinds: WORKSPACE_KINDS }),
      places,
    );
  };
  let lost = lostOf();
  if (lost.length > 0) {
    // Under a root inside the console's folder, a file is to say its path.
    const unsaid = new Set(lost);
    const saying = parseResourceFiles(
      given.files.filter(
        (file) =>
          !["doc", "folder"].includes(kindOf(file.path)) && unsaid.has(`${folder}/${file.path}`),
      ),
    ).manifests.flatMap((manifest: BundleManifest) =>
      renderRepositoryFiles([manifest], platformKinds, places),
    );
    const said = new Map(saying.map((file) => [file.path, file.content]));
    placed = placed.map((file) => ({ ...file, content: said.get(file.path) ?? file.content }));
    lost = lostOf();
  }
  const inFolder = (file: Placed) =>
    file.path.startsWith(`${folder}/`) &&
    resourceOfFile(file.path.slice(folder.length + 1)) === file.resource &&
    (!file.path.endsWith(".md") || file.path.startsWith(`${folder}/docs/`));
  return {
    files: placed
      .filter(inFolder)
      .map(({ path, content }) => ({ path: path.slice(folder.length + 1), content })),
    elsewhere: [...placed.filter((file) => !inFolder(file)), ...kept],
    lost: [...new Set(lost)],
    twice,
  };
}
