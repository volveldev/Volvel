import { describe, expect, test } from "vitest";
import { stringify } from "yaml";
import type { BundleManifest } from "./bundle.js";
import {
  DOC_KIND,
  docsRoots,
  FOLDER_KIND,
  parseRepositoryConfig,
  parseRepositoryFiles,
  parseResourceFiles,
  renderRepositoryFiles,
  renderResourceFiles,
} from "./files.js";
import { platformKinds } from "./kinds.js";
import { anyManifest, anyManifests, consoleKinds } from "./testing/arbitraries.js";
import { KNOWN, sound } from "./testing/known.js";
import { fc, PROPERTY_TIMEOUT, runs } from "./testing/properties.js";

const byPath = (manifests: readonly BundleManifest[]) =>
  [...manifests].sort((a, b) => (a.path < b.path ? -1 : 1));

/** Resources written to files and read again are the same, and are written the same again. */
function comesBack(manifests: BundleManifest[]) {
  const files = renderResourceFiles(manifests, platformKinds);
  const read = parseResourceFiles(files);
  expect(read.problems).toEqual([]);
  expect(byPath(read.manifests)).toEqual(byPath(manifests));
  expect(renderResourceFiles(read.manifests, platformKinds)).toEqual(files);
}

describe("a resource written to its files and read again is the same", () => {
  test.each(consoleKinds)(
    "%s",
    (kind) =>
      fc.assert(
        fc.property(anyManifest(kind).filter(sound), (manifest) => comesBack([manifest])),
        runs(30),
      ),
    PROPERTY_TIMEOUT,
  );

  test(
    "several together",
    () =>
      fc.assert(
        fc.property(
          anyManifests.map((all) => all.filter(sound)),
          comesBack,
        ),
        runs(60),
      ),
    PROPERTY_TIMEOUT,
  );

  const showing = (issue: number, kind: string) => () =>
    fc.assert(
      fc.property(anyManifest(kind).filter(KNOWN[issue] as typeof sound), (manifest) =>
        comesBack([manifest]),
      ),
      runs(30),
    );
  test.skip(
    "a model whose SQL ends in a blank line, or has a control character (#987)",
    showing(987, "model"),
  );
  test.skip("a key named __proto__ (#994)", () =>
    comesBack([
      {
        kind: "event",
        schemaVersion: 1,
        path: "a",
        ownership: "ui",
        // As JSON, since an object written in code gives this name another meaning.
        body: JSON.parse(
          '{"payload":{"type":"object","properties":{"__proto__":{"type":"string"}}}}',
        ),
      },
    ]));
  test.skip("a folder named docs (#988)", showing(988, FOLDER_KIND));
  test.skip("text of only spaces and line breaks (#989)", showing(989, "model"));
});

const folder = fc.constantFrom(
  ...["platform", "src", "src/app", "handbook", "docs", "Apps/My App", "a.b", "résumé"],
);
/** What a `volvel.yaml` says of the folders of a repository. */
const config = fc.record({
  roots: fc.uniqueArray(folder, { maxLength: 3 }),
  docs: fc.uniqueArray(folder, { maxLength: 2 }),
  resources: folder,
});
/** Where a file is kept: where the console writes it, under a root, or anywhere, with its path said. */
const place = fc.record({
  at: fc.constantFrom("default", "root", "said"),
  root: fc.nat(9),
  file: fc.constantFrom("x", "deep/er/x", "My Folder/X", "src/x", "handbook/z", "platform/w/q"),
});
type Place = typeof place extends fc.Arbitrary<infer T> ? T : never;

describe("a repository read and written again is unchanged", () => {
  const repository = fc.record({
    said: config,
    kept: anyManifests.chain((all) =>
      fc.tuple(...all.filter(sound).map((one) => fc.tuple(fc.constant(one), place))),
    ),
  });
  type Repository = typeof repository extends fc.Arbitrary<infer T> ? T : never;

  /** The file of a resource in its place; nothing when the console says where it goes. */
  function fileAt(
    one: BundleManifest,
    { at, root, file }: Place,
    index: number,
    said: Repository["said"],
  ) {
    const folders = one.kind === DOC_KIND ? docsRoots(said, said.resources) : said.roots;
    const under = folders[root % Math.max(1, folders.length)];
    if (at === "default" || one.kind === FOLDER_KIND) return undefined;
    if (one.kind === DOC_KIND) return `${under}/${one.path}.md`;
    const name = at === "root" && under ? `${under}/${one.path}` : `${file}${index}`;
    return `${name}.${one.kind}.yaml`;
  }

  /** A page or a folder the console writes among the pages, in a repository whose pages are elsewhere (#990). */
  const strays = ({ said, kept }: Repository) =>
    said.docs.length > 0 &&
    !said.docs.includes(`${said.resources}/docs`) &&
    kept.some(
      ([one, at], index) =>
        [DOC_KIND, FOLDER_KIND].includes(one.kind) && fileAt(one, at, index, said) === undefined,
    );

  function unchanged({ said, kept }: Repository) {
    const { config, problems } = parseRepositoryConfig(stringify(said));
    expect(problems).toEqual([]);
    expect(config).toEqual({ ...said, ignore: [] });
    const options = { folder: said.resources, roots: config.roots };
    const manifests = kept.map(([one, at], index) => {
      const file = fileAt(one, at, index, said);
      return file === undefined ? one : { ...one, source: { file, generated: false } };
    });
    const files = renderRepositoryFiles(manifests, platformKinds, options);
    const read = parseRepositoryFiles(files, {
      ...options,
      kinds: new Set(platformKinds.map((one) => one.kind)),
      docs: docsRoots(config, said.resources),
    });
    expect(read.problems).toEqual([]);
    expect(byPath(read.manifests).map(({ source: _, ...one }) => one)).toEqual(
      byPath(kept.map(([one]) => one)),
    );
    expect(renderRepositoryFiles(read.manifests, platformKinds, options)).toEqual(files);
  }

  test(
    "its files, and what volvel.yaml says of them",
    () =>
      fc.assert(
        fc.property(
          repository.filter((one) => !strays(one)),
          unchanged,
        ),
        runs(60),
      ),
    PROPERTY_TIMEOUT,
  );
  test.skip("a page made in the console, where docs: names other folders (#990)", () =>
    fc.assert(fc.property(repository.filter(strays), unchanged), runs(60)));
});
