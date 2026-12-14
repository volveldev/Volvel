import { describe, expect, test } from "vitest";
import {
  buildApp,
  checkPageAmong,
  checkWorkspaceDocs,
  FOLDER_IN_INDEX,
  folderFileWarnings,
  foldersOf,
  ICON_UNKNOWN,
  moveFolderFrontmatter,
  nearestName,
  planFolderIcon,
  readFolderFile,
  workspaceDocsWarnings,
  writeFolderFile,
} from "./index.js";

/** A docs folder's file, folder.yaml, and what moves into it from its index.md (decision 0031). */

describe("a folder's file", () => {
  test("is read for its title, description, icon and order, and nothing else", () => {
    expect(
      readFolderFile(
        "title: Front desk\nschemaVersion: 1\nbody:\n  description: Checking in.\n  icon: book-open\n  order: [a, b]\n  other: 1\n",
      ),
    ).toEqual({
      title: "Front desk",
      description: "Checking in.",
      icon: "book-open",
      order: ["a", "b"],
    });
    expect(readFolderFile("")).toEqual({});
    expect(readFolderFile("- a list\n")).toBeUndefined();
    expect(readFolderFile("title: [unclosed\n")).toBeUndefined();
  });

  test("is written new with its title first, and written again keeping its comments and keys", () => {
    expect(writeFolderFile({ title: "Desk", order: ["a"] })).toBe(
      "title: Desk\nschemaVersion: 1\nbody:\n  order:\n    - a\n",
    );
    const before =
      "# Kept\ntitle: Desk\nschemaVersion: 1\nbody:\n  icon: book # its icon\n  extra: yes\n";
    expect(writeFolderFile({ title: "Front desk", icon: "book", order: ["b", "a"] }, before)).toBe(
      "# Kept\ntitle: Front desk\nschemaVersion: 1\nbody:\n  icon: book # its icon\n  extra: yes\n  order:\n    - b\n    - a\n",
    );
  });
});

describe("an index.md's frontmatter moved into its folder's file", () => {
  test("pages: becomes order, and the icon, the title and the description move", () => {
    const moved = moveFolderFrontmatter(
      "---\ntitle: Desk\ndescription: Front.\nicon: book\ntype: how-to\npages: [a, b]\n---\n\nWords.\n",
    );
    expect(moved).toEqual({
      index: "---\ntype: how-to\n---\n\nWords.\n",
      folder: { title: "Desk", description: "Front.", icon: "book", order: ["a", "b"] },
      moved: true,
    });
  });

  test("a page with nothing left at its top is its Markdown alone", () => {
    expect(moveFolderFrontmatter("---\ntitle: Desk\npages: [a]\n---\n\nWords.\n")?.index).toBe(
      "Words.\n",
    );
  });

  test("a title the folder's file already gives otherwise stays on the page, and the file keeps its own", () => {
    const moved = moveFolderFrontmatter(
      "---\ntitle: Welcome\nicon: star\npages: [a]\n---\n\nHi.\n",
      {
        title: "Desk",
        icon: "book",
      },
    );
    expect(moved).toEqual({
      index: "---\ntitle: Welcome\n---\n\nHi.\n",
      folder: { title: "Desk", icon: "book", order: ["a"] },
      moved: true,
    });
  });

  test("a page that says nothing of its folder is left as it is, and one that cannot be read is said", () => {
    expect(moveFolderFrontmatter("---\ntype: how-to\n---\n\nHi.\n")?.moved).toBe(false);
    expect(moveFolderFrontmatter("---\ntitle: [unclosed\n---\n")).toBeUndefined();
  });
});

describe("a docs app's folders", () => {
  const doc = (path: string, source: string) => ({ kind: "doc", path, body: { source } });
  const app = { path: "help", title: "Help", docs: "handbook" };

  test("are its folder files, by their path under the app's folder", () => {
    const folders = foldersOf(app, [
      { kind: "folder", path: "handbook/folder", title: "Handbook", body: {} },
      { kind: "folder", path: "handbook/desk/folder", title: "Desk", body: { order: ["b"] } },
      { kind: "folder", path: "other/folder", title: "Other", body: {} },
    ]);
    expect([...folders]).toEqual([
      ["", { title: "Handbook" }],
      ["desk", { title: "Desk", order: ["b"] }],
    ]);
  });

  test("name, describe and order the site's navigation, and an index with no title takes the folder's", () => {
    const { set, issues } = buildApp(app, [
      doc("handbook/index", "---\ntitle: Handbook\n---\n\nHi.\n"),
      doc("handbook/desk/index", "Words.\n"),
      doc("handbook/desk/a", "---\ntitle: Alpha\n---\n\nA.\n"),
      doc("handbook/desk/b", "---\ntitle: Beta\n---\n\nB.\n"),
      {
        kind: "folder",
        path: "handbook/desk/folder",
        title: "Front desk",
        body: { description: "At the desk.", icon: "book", order: ["b", "a"] },
      },
    ]);
    expect(issues).toEqual([]);
    const desk = set.nav.collections.find((one) => one.id === "desk");
    expect(desk).toMatchObject({ title: "Front desk", icon: "book" });
    expect(desk?.items.map((one) => one.title)).toEqual(["Beta", "Alpha"]);
    expect(set.pages.get("desk/index")?.frontmatter).toMatchObject({
      title: "Front desk",
      description: "At the desk.",
    });
  });
});

describe("a page checked in the editor", () => {
  test("an index that still says pages: or icon: is warned, and a name its pages: lists that is not there is said", () => {
    const { issues } = checkPageAmong(
      "desk/index",
      "---\ntitle: Desk\nicon: book\npages: [a, gone]\n---\n\nHi.\n",
      [{ path: "desk/a", terms: [], headings: [] }],
      { root: "handbook" },
    );
    expect(issues.map((one) => [one.code, one.severity])).toEqual([
      [FOLDER_IN_INDEX, "warning"],
      [FOLDER_IN_INDEX, "warning"],
      ["order_unknown", "warning"],
    ]);
  });
});

describe("a folder's icon, set from the console", () => {
  const pages = [
    { path: "handbook/index", source: "---\ntitle: Handbook\n---\n" },
    { path: "handbook/desk/index", source: "Words.\n" },
    { path: "handbook/desk/a", source: "---\ntitle: A\n---\n" },
  ];

  test("is written in its file, which keeps what else it says", () => {
    const plan = planFolderIcon(
      { pages, folders: new Map([["handbook/desk", { title: "Desk", order: ["a"] }]]) },
      "handbook/desk",
      "life-buoy",
    );
    expect(plan).toEqual({
      changes: [
        {
          path: "handbook/desk/folder",
          kind: "folder",
          folder: { title: "Desk", order: ["a"], icon: "life-buoy" },
        },
      ],
    });
  });

  test("cleared, is taken out; one not written as a name is refused, as a folder that is not there", () => {
    const cleared = planFolderIcon(
      { pages, folders: new Map([["handbook/desk", { title: "Desk", icon: "book" }]]) },
      "handbook/desk",
      "",
    );
    expect(cleared).toMatchObject({ changes: [{ folder: { title: "Desk" } }] });
    expect(planFolderIcon(pages, "handbook/desk", "Not A Name")).toHaveProperty("problem");
    expect(planFolderIcon(pages, "handbook/nowhere", "book")).toHaveProperty("problem");
  });
});

describe("a folder's icon that a site cannot draw", () => {
  const icons = ["book", "book-open", "refresh-cw", "life-buoy"];
  const doc = (path: string, source: string) => ({ kind: "doc", path, body: { source } });
  const app = { path: "help", title: "Help", docs: "handbook" };
  const resources = (icon: string) => [
    { kind: "app", path: "help", body: { title: "Help", docs: "handbook" } },
    doc("handbook/index", "---\ntitle: Handbook\n---\n\nHi.\n"),
    doc("handbook/desk/index", "Words.\n"),
    doc("handbook/desk/a", "---\ntitle: Alpha\n---\n\nA.\n"),
    { kind: "folder", path: "handbook/desk/folder", title: "Front desk", body: { icon } },
  ];

  test("is warned of where it is written, with the nearest name, and the site still builds without it", () => {
    const { set, issues } = buildApp(app, resources("boook"), { icons });
    expect(issues).toEqual([
      {
        path: "handbook/desk/folder",
        line: 1,
        column: 1,
        code: ICON_UNKNOWN,
        message:
          "handbook/desk/folder.yaml says icon: boook. A docs site has no icon of that name, so it does not draw it. The nearest name is book.",
        severity: "warning",
        kind: "folder",
      },
    ]);
    // A warning stops nothing: the folder is there, and draws whatever its name is.
    expect(set.nav.collections.find((one) => one.id === "desk")?.title).toBe("Front desk");
    expect(
      workspaceDocsWarnings(resources("boook"), { icons }).some((one) =>
        one.startsWith(
          "handbook/desk/folder (folder): handbook/desk/folder.yaml says icon: boook.",
        ),
      ),
    ).toBe(true);
    expect(checkWorkspaceDocs(resources("boook"), { icons })).toEqual([]);
    // Said by a deploy and by a pull of git sync in these words, with no line of the CLI's (#836).
    expect(folderFileWarnings(resources("boook"), { icons })).toEqual([
      {
        path: "handbook/desk/folder",
        message:
          "handbook/desk/folder.yaml says icon: boook. A docs site has no icon of that name, so it does not draw it. The nearest name is book.",
      },
    ]);
    expect(folderFileWarnings(resources("book"), { icons })).toEqual([]);
  });

  test("an icon in the list, or no list, says nothing", () => {
    expect(buildApp(app, resources("book-open"), { icons }).issues).toEqual([]);
    expect(buildApp(app, resources("boook")).issues).toEqual([]);
  });

  test("the editor's check of the folder's own page says it too", () => {
    const { issues } = checkPageAmong("desk/index", "Words.\n", [], {
      root: "handbook",
      folder: { title: "Front desk", icon: "repeat" },
      icons,
    });
    expect(issues).toEqual([
      expect.objectContaining({
        code: ICON_UNKNOWN,
        severity: "warning",
        message: expect.stringContaining(
          "handbook/desk/folder.yaml says icon: repeat. A docs site has no icon of that name",
        ),
      }),
    ]);
  });

  test("the nearest name is the closest spelling", () => {
    expect(nearestName("lifebuoy", icons)).toBe("life-buoy");
    expect(nearestName("Book", icons)).toBe("book");
    expect(nearestName("x", [])).toBeUndefined();
  });
});
