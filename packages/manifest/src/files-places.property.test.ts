import { expect, test } from "vitest";
import { stringify } from "yaml";
import type { BundleManifest } from "./bundle.js";
import {
  docsRoots,
  folderPathProblem,
  ignoredFolder,
  isResourceFile,
  notReadBack,
  pagesOnlyFolders,
  parseRepositoryConfig,
  parseRepositoryFiles,
  type RepositoryConfig,
  renderRepositoryFiles,
} from "./files.js";
import { platformKinds } from "./kinds.js";
import { fc, PROPERTY_TIMEOUT, runs } from "./testing/properties.js";

const kinds = new Set(platformKinds.map((kind) => kind.kind));
const at = (kind: string, path: string): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "ui",
  body:
    kind === "doc"
      ? { source: `# ${path}\n` }
      : kind === "folder"
        ? {}
        : kind === "variable"
          ? { default: path }
          : { sql: "select 1" },
});
const byPath = (all: readonly BundleManifest[]) =>
  all.map(({ source: _, ...one }) => one).sort((a, b) => (a.path < b.path ? -1 : 1));

/** What a push does: the files, what a build then reads of them, and those it would refuse. */
function pushed(manifests: readonly BundleManifest[], config: RepositoryConfig) {
  const folder = config.resources ?? "platform";
  const places = { ...config, folder, docs: docsRoots(config, folder) };
  const pagesOnly = pagesOnlyFolders(manifests);
  const written = manifests.flatMap((manifest) =>
    renderRepositoryFiles([manifest], platformKinds, { ...places, pagesOnly }).map((file) => ({
      ...file,
      file: file.path,
      manifest,
    })),
  );
  // As the CLI and Git sync walk a repository: into no folder left unread, and only for resource files.
  const walked = written.filter(({ file }) => {
    const names = file.split("/").slice(0, -1);
    return (
      !names.some((_, index) => ignoredFolder(names.slice(0, index + 1).join("/"), config)) &&
      isResourceFile(file, kinds, places.docs)
    );
  });
  return {
    files: written.map(({ file }) => file),
    read: parseRepositoryFiles(walked, { ...places, kinds }),
    refused: notReadBack(
      written.map(({ file, manifest }) => ({ file, path: manifest.path })),
      parseRepositoryFiles(written, { ...places, kinds }),
      places,
    ),
    fileOf: (manifest: BundleManifest) =>
      written.find((one) => one.manifest === manifest)?.file as string,
  };
}

// Few names, so that a folder of the workspace, a root and a folder of pages often meet.
const name = fc.constantFrom("docs", "guide", "inventory", "platform", "a");
const path = fc.array(name, { minLength: 1, maxLength: 3 }).map((names) => names.join("/"));
const resource = fc
  .tuple(fc.constantFrom("doc", "folder", "variable", "model"), path)
  .map(([kind, one]) => at(kind, kind === "folder" ? `${one}/folder` : one));
const workspace = fc
  .uniqueArray(resource, { selector: (one) => one.path, maxLength: 6 })
  .filter((all) => all.every((one) => folderPathProblem(one.kind, one.path) === undefined));
/** A folder of the repository, or one nothing reads. */
const place = fc.oneof(
  { weight: 6, arbitrary: path },
  { weight: 1, arbitrary: fc.constantFrom("My Pages", "build/pages", ".hidden", "../out", "dist") },
);
const some = fc.uniqueArray(place, { maxLength: 3 });
const config = fc
  .record({
    roots: some,
    docs: some,
    ignore: fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: some }),
    resources: fc.constantFrom("platform", "docs", "a/platform", "inventory", "build"),
  })
  // Only what a build takes.
  .map((said) => parseRepositoryConfig(stringify(said)))
  .filter(({ problems }) => problems.length === 0)
  .map((one) => one.config);

test(
  "each file the writer places is read back as the same resource, or the push refuses it by name (#1113)",
  () => {
    let kept = 0;
    let refusals = 0;
    fc.assert(
      fc.property(workspace, config, (manifests, said) => {
        const { files, read, refused, fileOf } = pushed(manifests, said);
        // Two resources get one file only where a push refuses it.
        const shared = new Set(files.filter((file, index) => files.indexOf(file) !== index));
        for (const file of shared) expect(refused).toContain(file);
        // What a refused file would say of itself does not matter: it is not written.
        expect(
          read.problems.filter((one) => !refused.some((file) => one.startsWith(`${file}:`))),
        ).toEqual([]);
        const lost = manifests.filter((one) => refused.includes(fileOf(one)));
        kept += manifests.length - lost.length;
        refusals += lost.length;
        const from = (one: BundleManifest) => one.source?.file as string;
        // What is not refused is read back, each from its file, and as nothing else.
        expect(byPath(read.manifests.filter((one) => !refused.includes(from(one))))).toEqual(
          byPath(manifests.filter((one) => !lost.includes(one))),
        );
        // What is refused would not have been.
        for (const one of lost.filter((one) => !shared.has(fileOf(one)))) {
          const back = read.manifests.find((other) => from(other) === fileOf(one));
          expect(back && byPath([back])).not.toEqual(byPath([one]));
        }
      }),
      runs(3000),
    );
    // Both sides of the rule were met.
    expect(kept).toBeGreaterThan(1000);
    expect(refusals).toBeGreaterThan(50);
  },
  PROPERTY_TIMEOUT,
);

test(
  "with roots and folders of pages a build can read, and nothing ignored, nothing is refused (#1113)",
  () => {
    fc.assert(
      fc.property(
        workspace,
        fc.record({
          roots: fc.uniqueArray(path, { maxLength: 3 }),
          docs: fc.constant<string[]>([]),
        }),
        (manifests, said) => {
          expect(pushed(manifests, { ...said, ignore: [] }).refused).toEqual([]);
        },
      ),
      runs(1000),
    );
  },
  PROPERTY_TIMEOUT,
);

test("the file of a folder that is also a root goes where it is read as that folder (#1113)", () => {
  const folder = at("folder", "inventory/folder");
  const { files, read, refused } = pushed([folder, at("variable", "inventory/limit")], {
    roots: ["platform/inventory"],
    docs: [],
    ignore: [],
  });
  expect(files).toEqual([
    "platform/docs/inventory/folder.yaml",
    "platform/inventory/limit.variable.yaml",
  ]);
  expect(read.problems).toEqual([]);
  expect(byPath(read.manifests)).toContainEqual(folder);
  expect(refused).toEqual([]);
});

test("a page that would be read as another page is refused by name (#1113)", () => {
  // The folder of pages is the console's own folder, and the page's place in it is left unread.
  const { refused, read } = pushed([at("doc", "guide/docs")], {
    roots: [],
    docs: ["platform"],
    ignore: ["platform/guide"],
  });
  expect(read.manifests.map((one) => one.path)).toEqual(["docs/guide/docs"]);
  expect(refused).toEqual(["platform/docs/guide/docs.md"]);
});

test("a file the build refuses to read is refused by name, not only said to be wrong", () => {
  const { refused, read, files } = pushed([at("folder", "docs/docs/folder")], {
    roots: [],
    docs: [],
    ignore: ["inventory/docs/docs"],
    resources: "inventory",
  });
  expect(read.manifests).toEqual([]);
  expect(refused).toEqual(files);
});

test("a thousand pages are placed in a moment, however long the lists of volvel.yaml are", () => {
  const list = (name: string) => Array.from({ length: 1000 }, (_, one) => `${name}/folder-${one}`);
  const manifests = Array.from({ length: 1000 }, (_, one) => at("doc", `guide/page-${one}`));
  const docs = list("handbook");
  const started = performance.now();
  // Each folder of pages but the last is left unread, so that every one of them is tried.
  const { refused, files } = pushed(manifests, {
    roots: list("src"),
    docs,
    ignore: docs.slice(0, -1),
  });
  expect(refused).toEqual([]);
  expect(files[0]).toBe("handbook/folder-999/guide/page-0.md");
  // It takes about a second.
  expect(performance.now() - started).toBeLessThan(20_000);
}, 60_000);
