import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { expect, test } from "vitest";
import { BRITISH } from "../../../packages/docs/words.mjs";

/**
 * Every list in the console is drawn by `DataTable` (08 §3.6), so a list is learned
 * once. A screen that writes its own `<table>` or uses the kit's plain `Table` fails
 * here. A table that is not a list, such as a form laid out as a grid or a chart's
 * numbers for screen readers, says why on the line before it with `table-allowed:`.
 */
const here = new URL(".", import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });
}

test("no screen draws a list of its own", () => {
  const found: string[] = [];
  for (const path of [
    ...files(join(here, "screens")),
    ...files(join(here, "kit")),
    join(here, "ListScreen.tsx"),
  ]) {
    if (path.endsWith("DataTable.tsx")) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      const why = `${lines[index - 1] ?? ""}${lines[index - 2] ?? ""}`;
      if (/<table\b/.test(line) && !why.includes("table-allowed:")) {
        found.push(`${path.slice(here.length)}:${index + 1} draws a <table>`);
      }
      if (/import \{[^}]*\bTable\b[^}]*\} from "@volvel\/ui"/.test(line)) {
        found.push(`${path.slice(here.length)}:${index + 1} imports the kit's Table`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * Something loading is shown by `LoadState`, `Pending` or `Loading` (08 §3.24):
 * nothing for the first moments, then the shape of what comes, and what failed
 * when it fails. A paragraph that says "Loading…" never ends if the read fails.
 * The words may still stand inside a control, such as a button that loads more.
 */
test("nothing says Loading… in a paragraph of its own", () => {
  const found: string[] = [];
  for (const path of [
    ...files(join(here, "screens")),
    ...files(join(here, "kit")),
    ...files(here),
  ]) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/<(p|Panel|div)\b[^>]*>\s*Loading…\s*<\/(p|Panel|div)>/.test(line)) {
        found.push(`${path.slice(here.length)}:${index + 1}`);
      }
    });
  }
  expect([...new Set(found)]).toEqual([]);
});

/**
 * Every screen's heading is `PageHeader` (08 §3.1), so a title, its state and
 * its actions sit in the same place everywhere and focus lands on it when the
 * screen opens. Sign-in, the approval link and the password link stand outside the console's shell,
 * and so does what those two links say when they are refused.
 */
test("no screen writes its own h1", () => {
  const outside = [
    "PageHeader.tsx",
    "SignIn.tsx",
    "ApproveLink.tsx",
    "ResetPassword.tsx",
    "LinkRefused.tsx",
  ];
  const found: string[] = [];
  for (const path of [...files(join(here, "screens")), ...files(join(here, "kit"))]) {
    if (outside.some((name) => path.endsWith(name))) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/<h1\b/.test(line)) found.push(`${path.slice(here.length)}:${index + 1}`);
    });
  }
  expect(found).toEqual([]);
});

/** The console, the component kit and the page renderer: what draws the console and tenant apps. */
const drawn = () => [
  ...files(join(here, "screens")),
  ...files(join(here, "kit")),
  ...files(here),
  ...files(join(here, "../../../packages/ui/src")),
  ...files(join(here, "../../../packages/screens/src")),
];
const where = (path: string) => path.replace(/^.*\/(apps|packages)\//, "$1/");

/**
 * Sizes, corners, shadows and layers come from the tokens (07 §7.2–7.6): a
 * value written by hand is one a brand or a density cannot reach. A value that
 * must be its own says why on the line before it with `token-allowed:`.
 */
test("no type size, corner, shadow, layer or spacing step is written by hand", () => {
  const rules: [RegExp, string][] = [
    [/\btext-\[\d/, "a type size: use a type role"],
    [/\brounded(-[trbl]{1,2})?-\[\d/, "a corner: use rounded-inner, -control, -panel or -overlay"],
    [
      /\bshadow-(sm|md|lg|xl|2xl)\b|(?<![\w-])shadow(?![\w-])/,
      "a shadow: use shadow-overlay, -modal or -drag",
    ],
    [
      /\bz-(\[\d+\]|[2-9]\d)\b/,
      "a layer: use layer-sticky, -sheet, -dialog, -popover, -toast or -skip",
    ],
    [
      /(?<![\w-])(p[xytblr]?|m[xytblr]?|gap(-[xy])?)-(2\.5|3\.5|7|9)\b/,
      "a retired spacing step: use 2, 3, 4, 8",
    ],
  ];
  const found: string[] = [];
  for (const path of drawn()) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if ((lines[index - 1] ?? "").includes("token-allowed:")) return;
      for (const [pattern, what] of rules) {
        if (pattern.test(line)) found.push(`${where(path)}:${index + 1} writes ${what}`);
      }
    });
  }
  expect([...new Set(found)]).toEqual([]);
});

/**
 * A state is shown by `StatePill`, a kind or a source by `Tag`, and a number by
 * `Badge` (08 §3.11). A Badge that says a state word is a state drawn the old
 * way. The kit's own previews say why on the line before with `badge-allowed:`.
 */
test("no Badge says a state", () => {
  const states =
    /<Badge\b[^>]*>\s*(Active|Running|Failed|Succeeded|Paused|Revoked|Expired|Enabled|Disabled|Verified|Not verified|Draft|Deployed|On|Off|Ended|Waiting|Queued|Canceled|Reached|Not tested)\s*</;
  const found: string[] = [];
  for (const path of [
    ...files(join(here, "screens")),
    ...files(join(here, "kit")),
    ...files(here),
  ]) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if ((lines[index - 1] ?? "").includes("badge-allowed:")) return;
      if (states.test(line)) found.push(`${where(path)}:${index + 1}`);
    });
  }
  expect(found).toEqual([]);
});

/**
 * A draft of a thing is marked by `DraftMark`, and where a thing is kept by `OwnershipTag`
 * (#402): before, a draft was a pill in one row and a tag in the next, and the repository was
 * said four ways. A place that shows a count of drafts, or a draft's own notice, says why on
 * the line before with `draft-allowed:`.
 */
test("a draft and where a thing is kept are each drawn by one piece", () => {
  const found: string[] = [];
  for (const path of [
    ...files(join(here, "screens")),
    ...files(join(here, "kit")),
    ...files(join(here, "pipelines")),
    ...files(here),
  ]) {
    if (path.endsWith("kit/status.tsx")) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      const at = `${where(path)}:${index + 1}`;
      if (/<StatePill\b[^>]*state="draft"/.test(line)) {
        if (!(lines[index - 1] ?? "").includes("draft-allowed:")) found.push(`${at} a draft pill`);
      }
      if (/<Tag\b[^>]*tone="draft"[^>]*>\s*(Draft|Removing|Not published)\s*</.test(line)) {
        found.push(`${at} a draft tag`);
      }
      if (/<Tag\b[^>]*tone="repository"/.test(line)) found.push(`${at} a repository tag`);
      if (/>\s*(From (the )?repository|Repository|Console)\s*<\/Tag>/.test(line)) {
        found.push(`${at} where it is kept, in words of its own`);
      }
    });
  }
  expect(found).toEqual([]);
});

/** Source files of any kind, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/**
 * Times, durations, counts and sizes are turned into text in one place,
 * `kit/format.ts` (07 §7.3), so that "1.2s" and "1.2 s" never stand in one
 * column. Names in the code face go through `Code`, not a helper of each screen's own.
 */
test("every time, duration and count is formatted by kit/format.ts", () => {
  const found: string[] = [];
  for (const path of sources(here)) {
    if (path.endsWith("kit/format.ts")) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      const where = `${path.slice(here.length)}:${index + 1}`;
      if (/\.toLocale(String|DateString|TimeString)\(/.test(line)) found.push(`${where} toLocale…`);
      if (/new Intl\.(DateTimeFormat|RelativeTimeFormat|NumberFormat)/.test(line)) {
        found.push(`${where} new Intl…`);
      }
      if (/const code = \(/.test(line)) found.push(`${where} a code helper of its own`);
      if (/\b(ms|seconds?) < (1000|60)\b.*`\$\{/.test(line))
        found.push(`${where} a duration by hand`);
    });
  }
  expect(found).toEqual([]);
});

/**
 * `Panel` is the one container (07 §7.5): a notice or a set of facts inside it
 * drops its own border, so no box is drawn inside another. A screen that
 * draws a panel by hand loses that, and fails here.
 */
test("no screen draws a panel by hand", () => {
  const found: string[] = [];
  for (const path of [
    ...files(join(here, "screens")),
    ...files(join(here, "kit")),
    ...files(here),
  ]) {
    // The kit's sheet shows boxes as boxes; branding previews a tenant's own theme.
    if (path.endsWith("KitSheet.tsx") || path.endsWith("Branding.tsx")) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      const why = `${lines[index - 1] ?? ""}${lines[index - 2] ?? ""}`;
      if (
        /rounded-panel border border-line bg-surface/.test(line) &&
        !why.includes("panel-allowed:")
      ) {
        found.push(`${path.slice(here.length)}:${index + 1}`);
      }
    });
  }
  expect([...new Set(found)]).toEqual([]);
});

/**
 * Icons come in three sizes, 14, 16 and 20 px, at one stroke (07, P4-3), and a
 * mark the kit draws is an icon, not a character that each font draws its own
 * way. The brand mark and the junction motif have sizes of their own.
 */
test("icons are 14, 16 or 20 px, and no character stands in for one", () => {
  const kit = join(here, "../../../packages/ui/src");
  const found: string[] = [];
  for (const path of [...files(here), ...files(kit)]) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      const where = `${path.includes("packages/ui") ? "kit:" : ""}${path.split("/src/")[1]}:${index + 1}`;
      const size = /\bsize=\{(\d+)\}/.exec(line)?.[1];
      const motif = /BrandMark|Junction/.test(
        `${lines[index - 3]}${lines[index - 2]}${lines[index - 1]}${line}`,
      );
      if (size && !["14", "16", "20"].includes(size) && !motif) {
        found.push(`${where} size ${size}`);
      }
      if (/>\s*[✓×▲▼▾▸‹›↑↓]\s*</.test(line) || /^\s*[✓×▲▼▾▸‹›↑↓]\s*$/.test(line)) {
        found.push(`${where} a character for an icon`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * Motion is named by a token (07 §7.10): a transition says how long with
 * `motion-instant`, `motion-fast`, `motion-base` or `motion-slow` (a folder's chevron
 * `motion-turn`, #858, and the
 * docked Help and Assistant panel `motion-dock` or `motion-dock-leave`, #386),
 * never a duration of its own, and the only things that loop or play are the running
 * icon, a spinner, a loading shape and a row arriving. Under reduced motion,
 * nothing moves at all.
 */
test("every transition is timed by a motion token, and reduced motion stops all of them", () => {
  const kit = join(here, "../../../packages/ui/src");
  const found: string[] = [];
  for (const path of [...files(here), ...files(kit)]) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      const where = `${path.split("/src/")[1]}:${index + 1}`;
      if (
        /\btransition(-[\w[\],-]+)?\b/.test(line) &&
        /className/.test(`${lines[index - 1]}${line}`)
      ) {
        const classes = line.match(/\btransition(-[\w[\],-]+)?/g) ?? [];
        if (
          classes.length > 0 &&
          !/\bmotion-(instant|fast|base|slow|turn|dock|dock-leave)\b/.test(line)
        ) {
          found.push(`${where} a transition without a motion token`);
        }
      }
      if (/\bduration-\d+\b/.test(line)) found.push(`${where} a duration of its own`);
      for (const kind of line.match(/\banimate-[\w-]+/g) ?? []) {
        if (
          ![
            "animate-spin",
            "animate-spin-slow",
            "animate-pulse",
            "animate-arrive",
            "animate-none",
          ].includes(kind)
        ) {
          found.push(`${where} ${kind}`);
        }
      }
    });
  }
  expect(found).toEqual([]);
  // The console and the served apps runtime import the one file, so the builder's canvas, an app's
  // preview and a dashboard are drawn at the size the published app is.
  for (const sheet of ["styles.css", "../../../packages/screens/runtime/styles.css"]) {
    expect(readFileSync(join(here, sheet), "utf8")).toContain(
      '@import "@volvel/ui/type-scale.css";',
    );
  }
  const tokens = readFileSync(join(kit, "tokens.css"), "utf8");
  expect(tokens).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{\s*\* \{\s*transition: none !important;\s*animation: none !important;/,
  );
});

/**
 * Every sheet and dialog arrives and leaves with motion (07 §7.10). One that
 * is drawn only while it is wanted, with `open` written bare, is on the page
 * for one frame less than its motion needs and goes in one: it is opened for
 * its subject with `Closing`, or stays on the page with `open={…}` and no
 * `key` that changes as it closes. The
 * inspector is the exception, because the list beside it keeps it while it
 * shuts. A panel that covers the page is made by the kit's `SideSheet`,
 * `Dialog` or `Appear`, which carry the motion, and never by hand.
 * `overlay-allowed:` on the line before says why one is not.
 */
test("every sheet and dialog can arrive and leave with motion", () => {
  const found: string[] = [];
  for (const path of new Set(drawn())) {
    const inKit = /packages\/ui\/src\//.test(path) || path.endsWith("kit/layout.tsx");
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/overlay-allowed:/.test(`${lines[index - 1]}${lines[index - 2]}`)) return;
      const bare = /^\s*open$/.test(line) || /<[A-Z]\w*\b[^=]*\sopen(\s+\w+=|\s*\/?>)/.test(line);
      if (bare) {
        // The tag it is written on: this line's, or the nearest one opened above.
        let at = index;
        while (at > 0 && !/<[A-Z]\w*/.test(lines[at] as string)) at--;
        const tag = (lines[at] as string).match(/<([A-Z]\w*)(?![\s\S]*<[A-Z])/)?.[1];
        if (tag !== "Inspector") found.push(`${where(path)}:${index + 1} <${tag} open>`);
      }
      // A key that changes as it closes makes a new one, shut, and the open one is gone at once.
      const keyed = line.match(/^\s*key=\{String\((\w+)\)\}/)?.[1];
      if (
        keyed &&
        lines.slice(index - 3, index + 6).some((near) => near.includes(`open={${keyed}}`))
      ) {
        found.push(`${where(path)}:${index + 1} keyed by whether it is open`);
      }
      // `open={true}` is a sheet put on the page already open: it has no starting style, and goes in one frame.
      if (/\bopen=\{true\}/.test(line)) {
        found.push(`${where(path)}:${index + 1} born open: use Closing and pass its open`);
      }
      if (!inKit && /(?<!\[)role="dialog"/.test(line)) {
        found.push(`${where(path)}:${index + 1} a dialog made by hand`);
      }
      if (!inKit && /className=.*\bfixed\b.*\binset-(y-)?0\b/.test(line)) {
        found.push(`${where(path)}:${index + 1} a panel over the page made by hand`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * A list that is put in order by dragging its handle is moved by `useSortable` (packages/ui): the
 * row follows the pointer, the others slide, it settles, Esc puts it back, and nothing moves under
 * reduced motion. No screen makes a drag of its own with the browser's `draggable` and drop events
 * (the row pops into place), except a tree that moves things between folders (`Tree`, which the
 * docs and the data screens use), and the Columns menu, which is dnd-kit's and slides.
 */
test("a list reordered by a handle uses the shared sortable", () => {
  const found: string[] = [];
  for (const path of new Set(drawn())) {
    if (/packages\/ui\/src\/(Tree|drawer\/useSortable)\.tsx?$/.test(path)) continue;
    if (/apps\/console\/src\/(kit\/views|screens\/docs\/Docs)\.tsx$/.test(path)) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/\bonDragStart=|\bdraggable(=|\s*$)/.test(line) && !/draggable=\{false\}/.test(line)) {
        found.push(`${where(path)}:${index + 1} a drag of its own: use useSortable`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * Whatever is moved a place by a button or a key is seen to move (phase 19,
 * M2). The buttons are the kit's `MoveButtons`, and what they move is held by
 * `useFlip`, which plays each thing from where it was. So no screen draws
 * move buttons of its own, and a file that moves things from the arrow keys
 * uses `useFlip`, `useSortable` or the shared placement. An arrow that moves nothing, such
 * as the next match in a log, says so with `move-allowed:` on the line before.
 */
test("every move by a button or a key is animated by the shared pieces", () => {
  const found: string[] = [];
  for (const path of new Set(drawn())) {
    if (/packages\/ui\/src\/(MoveButtons|useFlip)\.tsx?$/.test(path)) continue;
    const text = readFileSync(path, "utf8");
    const lines = text.split("\n");
    const flips = /\buseFlip\b|\busePlacement\b|\buseSortable\b/.test(text);
    lines.forEach((line, index) => {
      if (/move-allowed:/.test(`${lines[index - 1]}${lines[index - 2]}`)) return;
      if (/aria-label=\{?[`"']Move [^`"']*\b(up|down|earlier|later|left|right)[`"']/.test(line)) {
        found.push(`${where(path)}:${index + 1} move buttons of its own`);
      }
      if (
        />\s*(Move up|Move down|Up|Down)\s*</.test(line) ||
        /^\s*(Move up|Move down)$/.test(line)
      ) {
        found.push(`${where(path)}:${index + 1} move buttons of its own`);
      }
      if (/event\.key\s*[!=]==?\s*"Arrow(Up|Down|Left|Right)"/.test(line) && !flips) {
        if (
          /\b(onMove|move|moved|arrayMove|reorder)\(/.test(lines.slice(index, index + 6).join("\n"))
        ) {
          found.push(`${where(path)}:${index + 1} a move from the keyboard that is not animated`);
        }
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * A table to read is given room and its reader's tools (phase 19, M5). An
 * answer is drawn by `ReadTable`, which sorts, filters and orders columns, so
 * no screen draws one with the bare `Grid`; and a dialog that holds one is
 * the `table` size, since a table in a small dialog is always scrolled.
 * `grid-allowed:` on the line before says why a `Grid` is not an answer,
 * such as a table's rows that are edited in place.
 */
test("a table that is read has its tools, and a dialog that holds one is big enough", () => {
  const found: string[] = [];
  for (const path of new Set([...files(join(here, "screens")), ...files(join(here, "kit"))])) {
    if (/kit\/(ReadTable|DataTable)\.tsx$/.test(path)) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/<Grid\b/.test(line) && !/grid-allowed:/.test(`${lines[index - 1]}${lines[index - 2]}`)) {
        found.push(`${where(path)}:${index + 1} a Grid of its own`);
      }
      if (!/<Dialog\b/.test(line)) return;
      const end = lines.findIndex((later, at) => at > index && /<\/Dialog>/.test(later));
      const inside = lines.slice(index, end < 0 ? index + 1 : end).join("\n");
      // The tag itself: its first few lines, before what it holds.
      const opening = lines.slice(index, index + 8).join("\n");
      if (/<(ReadTable|ResultTable)\b/.test(inside) && !/size="table"/.test(opening)) {
        found.push(`${where(path)}:${index + 1} a table in a dialog that is not the table size`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * Every section in the navigation is measured by `e2e/polish-setup.ts` (shared by the `polish-*.spec.ts` files), or that module
 * lists it in `NOT_MEASURED` (the polish gate, step 6, `docs/engineering`). A section
 * added to `nav.ts` without either fails here, so its layout is not left unseen by
 * default, as the data screens once were.
 */
test("every section in the navigation is measured for polish, or says it is not", async () => {
  const { INSTANCE_SECTIONS, TENANT_SECTIONS, WORKSPACE_SECTIONS } = await import("./nav.ts");
  const sections = [
    ...Object.values(WORKSPACE_SECTIONS).flatMap((list) => list.map((s) => `workspace/${s.slug}`)),
    ...TENANT_SECTIONS.map((s) => `tenant/${s.slug}`),
    ...INSTANCE_SECTIONS.map((s) => `instance/${s.slug}`),
  ];
  const spec = readFileSync(join(here, "../../../e2e/polish-setup.ts"), "utf8");
  const start = spec.indexOf("export const workbenches = (");
  const listed = spec.slice(start, spec.indexOf("export const NOT_MEASURED", start));
  const measured = new Set<string>();
  for (const [, slug] of listed.matchAll(/\$\{ctx\.ws\}\/([\w-]+)/g))
    measured.add(`workspace/${slug}`);
  for (const [, slug] of listed.matchAll(/\/t\/\$\{ctx\.tenant\.id\}\/([\w-]+)/g)) {
    measured.add(`tenant/${slug}`);
  }
  if (/\/t\/\$\{ctx\.tenant\.id\}`/.test(listed)) measured.add("tenant/overview");
  for (const [, slug] of listed.matchAll(/"\/instance\/([\w-]+)"/g))
    measured.add(`instance/${slug}`);
  if (/\["tenants", "\/"\]/.test(listed)) measured.add("instance/");
  const block = spec.slice(spec.indexOf("export const NOT_MEASURED"));
  const skipped = new Set(
    [...block.slice(0, block.indexOf("];")).matchAll(/"([\w/-]+)"/g)].map(([, key]) => key ?? ""),
  );
  expect(start).toBeGreaterThan(0);
  expect(sections.filter((key) => !measured.has(key) && !skipped.has(key))).toEqual([]);
  // A section measured now comes off the list, and the list names only real sections.
  expect([...skipped].filter((key) => measured.has(key) || !sections.includes(key))).toEqual([]);
});

/**
 * The flow editor is a page under Flows, not a section of `nav.ts`, so the test above cannot see
 * it, and it went unmeasured for that reason (#159). Its route is read from where the console
 * draws it: each address it opens at (a new flow, a saved one) must be among `screens()`.
 */
test("the flow editor's every way in is measured for polish", () => {
  const tenant = readFileSync(join(here, "screens/Tenant.tsx"), "utf8");
  const at = tenant.indexOf("<FlowEditor");
  expect(at).toBeGreaterThan(0);
  // The condition the editor is drawn under, just before it: `tab === "flows" && (rest === "new" || rest.startsWith("edit/"))`.
  const guard = tenant.slice(tenant.lastIndexOf("{tab ===", at), at);
  const tab = /tab === "([\w-]+)"/.exec(guard)?.[1];
  const exact = [...guard.matchAll(/rest === "([\w/-]+)"/g)].map(([, one]) => one);
  const prefixes = [...guard.matchAll(/rest\.startsWith\("([\w/-]+)"\)/g)].map(([, one]) => one);
  expect(tab).toBe("flows");
  expect(exact.length + prefixes.length).toBeGreaterThan(0);
  const spec = readFileSync(join(here, "../../../e2e/polish-setup.ts"), "utf8");
  const listed = spec.slice(
    spec.indexOf("export const screens = ("),
    spec.indexOf("export const NOT_MEASURED"),
  );
  const addresses = [...listed.matchAll(/`\$\{ctx\.ws\}\/([^`?]+)/g)].map(([, one]) => one);
  const missing = [
    ...exact.filter((one) => !addresses.includes(`${tab}/${one}`)),
    ...prefixes.filter((one) => !addresses.some((address) => address?.startsWith(`${tab}/${one}`))),
  ];
  expect(missing, "ways into the flow editor not in screens()").toEqual([]);
});

/**
 * A list is a screen of its own (`ListScreen` draws a page header with an `h1`), so one
 * drawn inside another screen is `as="section"`, or the page has two `h1`s (R-01,
 * phase 22 M7). A component that renders a `ListScreen` and is drawn by a screen that has
 * its own `PageHeader` carries that choice: it passes `as` on, and the one who draws it says
 * which. `list-allowed:` on the line before says why a list stands alone on a page that
 * has a header.
 */
test("a list drawn inside another screen is a section, not a second page", () => {
  const found: string[] = [];
  const all = [...files(join(here, "screens")), ...files(join(here, "kit"))];
  const tagAt = (lines: string[], index: number, name: string) => {
    // The opening tag, up to where its props are done: a list's `path`, or the line that closes it.
    let end = index;
    const done =
      name === "ListScreen"
        ? (line: string) => /^\s*(path|columns)=/.test(line)
        : (line: string) => /\/?>\s*$/.test(line) && !/=>\s*$/.test(line);
    while (
      end < lines.length - 1 &&
      !done(lines[end + (name === "ListScreen" ? 1 : 0)] as string)
    ) {
      end++;
    }
    return lines.slice(index, end + 1).join("\n");
  };
  // Components that draw a list, and whether they let their caller say `as`.
  const lists = new Map<string, "page" | "passes">();
  for (const path of all) {
    const lines = readFileSync(path, "utf8").split("\n");
    let owner = "";
    lines.forEach((line, index) => {
      owner = /^(?:export )?function ([A-Z]\w*)\b/.exec(line)?.[1] ?? owner;
      if (!/<ListScreen\b/.test(line) || owner === "") return;
      const tag = tagAt(lines, index, "ListScreen");
      const as = /\bas=(\{[^}]*\}|"\w+")/.exec(tag)?.[1];
      if (as === undefined) lists.set(owner, "page");
      else if (as.startsWith("{") && !lists.has(owner)) lists.set(owner, "passes");
    });
  }
  for (const path of all) {
    const text = readFileSync(path, "utf8");
    if (!/<PageHeader\b/.test(text)) continue;
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      if (/list-allowed:/.test(`${lines[index - 1]}${lines[index - 2]}`)) return;
      const used = /<(ListScreen|[A-Z]\w*)\b/g;
      for (const [, name] of line.matchAll(used)) {
        if (name !== "ListScreen" && !lists.has(name as string)) continue;
        if (/^\s*(export )?function /.test(line)) continue;
        const tag = tagAt(lines, index, name as string);
        if (!/\bas="section"/.test(tag)) {
          found.push(`${where(path)}:${index + 1} draws <${name}> as a page inside a screen`);
        }
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * A key typed into a field is the field's only when it is one the field uses. A handler
 * that stops every key from going further (an unconditional `stopPropagation()` as its
 * first statement) takes F1 and ⌘K away as well (A3-08, phase 22 M7). It stops the keys
 * it handles, under an `if`, or says why with `keys-allowed:` on the line before.
 */
test("no key handler on a field stops every key", () => {
  const found: string[] = [];
  for (const path of new Set(drawn())) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/keys-allowed:/.test(`${lines[index - 1]}${lines[index - 2]}`)) return;
      // A handler's opening: `const keys = (event…) => {`, `onKeyDown={(event) => {`,
      // `function onKeys(event…) {`; its first statement is on the next line.
      const opens =
        /\b(onKeyDown|onKeyDownCapture|onKeyUp)=\{\s*\(?\w*\)?\s*(:[^=]*)?=>\s*\{\s*$/.test(line) ||
        /\b(const|function)\s+\w*[kK]ey\w*\b.*(=>\s*)?\{\s*$/.test(line);
      if (/\bonKey(Down|Up)=\{\s*\(\w*\)\s*=>\s*\w+\.stopPropagation\(\)\s*\}/.test(line)) {
        found.push(`${where(path)}:${index + 1} stops every key`);
      }
      if (!opens) return;
      let next = index + 1;
      while (/^\s*(\/\/.*)?$/.test(lines[next] ?? "")) next++;
      if (/^\s*\w+\.stopPropagation\(\);?\s*$/.test(lines[next] ?? "")) {
        found.push(`${where(path)}:${next + 1} stops every key`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * A widget's view is written against the contract and nothing else (decision 0005): a
 * pack's views import `react`, `@volvel/widgets`, `@volvel/ui` (and their subpaths) and
 * their own relative files. A view that reaches for the console, the renderer, the
 * manifest or a library of its own would work in one host and not in another, and could
 * not be shipped as a pack. Tests may import what they test with.
 */
test("a pack's views import only react, the widget contract, the kit and their own files", () => {
  // A pack is its package: its views may import its own definitions in `src/`.
  const roots = ["packages/widgets-core", "packages/widgets-labs"].map((path) =>
    resolve(here, "../../..", path),
  );
  const allowed = /^(react|react\/jsx-runtime|@volvel\/widgets|@volvel\/ui)(\/.*)?$/;
  const found: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules" || entry.name === "dist") return [];
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
      });
    for (const path of walk(root)) {
      const text = readFileSync(path, "utf8");
      for (const [, from] of text.matchAll(
        /(?:\bfrom\s+|\bimport\s+|\bimport\(\s*|\brequire\(\s*)["']([^"']+)["']/g,
      )) {
        const name = from as string;
        const own = name.startsWith(".")
          ? resolve(join(path, ".."), name).startsWith(root + sep) ||
            resolve(join(path, ".."), name) === root
          : false;
        if (!own && !allowed.test(name)) found.push(`${where(path)} imports "${name}"`);
      }
    }
  }
  expect(found).toEqual([]);
});

/**
 * A served app runs under a content security policy with no `eval`. The manifest's main
 * entry compiles validators, which `eval` code, so what draws pages takes only types from it,
 * and the action model's values from `@volvel/manifest/action`, which compiles nothing.
 * (Phase 26: a served page went blank when the renderer took `conditionsHold` from the main entry.)
 */
test("what draws a served page takes only types from the manifest's main entry", () => {
  const roots = [
    "packages/screens/src",
    "packages/screens/runtime",
    "packages/widgets-core",
    "packages/widgets-labs",
  ].map((path) => resolve(here, "../../..", path));
  const found: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules" || entry.name === "dist") return [];
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
      });
    for (const path of walk(root)) {
      const text = readFileSync(path, "utf8");
      for (const [statement] of text.matchAll(
        /import\s+(?!type\b)[^;]*?from\s+["']@volvel\/manifest["']/g,
      )) {
        // `import { type A, type B } from` is types only too.
        const names = statement.match(/\{([^}]*)\}/)?.[1] ?? "x";
        const values = names
          .split(",")
          .map((one) => one.trim())
          .filter((one) => one !== "" && !one.startsWith("type "));
        if (values.length > 0) found.push(`${where(path)} imports ${values.join(", ")}`);
      }
    }
  }
  expect(found).toEqual([]);
});

/**
 * Every string a person reads is in American spelling (phase 29, VOC-20..33): canceled,
 * color, gray. Stored values and code names (`cancelled` in the database and API fields,
 * `isColour`) stay, so a string with no space in it is a value, not prose, and is left alone.
 * A line that must keep a British spelling says why with `british-ok:` on it or the line before.
 * The documentation's own content (`packages/docs/content`) is not read here.
 */
test("no string a person reads is in British spelling", () => {
  const root = resolve(here, "../../..");
  const dirs = [
    "apps/console/src",
    "apps/control-plane/src",
    "packages/screens/src",
    "packages/ui/src",
    "packages/widgets-core",
    "packages/widgets-labs",
    "packages/widget-sdk/src",
    "packages/cli/src",
    "packages/app/src",
    "packages/sdk/src",
    "packages/worker/src",
    "packages/manifest/src",
    "examples/fernhill",
  ];
  const british = BRITISH;
  const found: string[] = [];
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (["node_modules", "dist", "content", ".next", "build"].includes(entry.name)) return [];
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return /\.(tsx?|mjs)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });
  for (const dir of dirs) {
    const full = join(root, dir);
    if (!existsSync(full)) continue;
    for (const path of walk(full)) {
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (/british-ok:/.test(line) || /british-ok:/.test(lines[index - 1] ?? "")) return;
        // Each quoted string, and what is inside a template's `${...}`, which is read on its own.
        const strings: string[] = [];
        const read = (code: string) => {
          for (const one of code.matchAll(
            /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g,
          )) {
            const text = one[1] ?? one[2] ?? one[3] ?? "";
            for (const inner of text.matchAll(/\$\{([^}]*)\}/g)) read(inner[1] ?? "");
            strings.push(text.replace(/\$\{[^}]*\}/g, " ").replace(/`[^`]*`/g, " "));
          }
        };
        read(line);
        // JSX text between tags.
        for (const one of line.matchAll(/>([^<>{}]+)</g)) strings.push(one[1] ?? "");
        for (const text of strings) {
          // A word alone is a stored value (`cancelled`) unless it is a label, which starts in capitals.
          if (!/\s/.test(text.trim()) && !/^[A-Z]/.test(text.trim())) continue;
          // A word inside a code name or attribute (aria-labelledby) is not prose.
          const hit = text.match(british);
          if (hit && !/^(?:aria-|[a-z]+[A-Z])/.test(text.trim())) {
            found.push(`${path.slice(root.length + 1)}:${index + 1} says "${hit[0]}"`);
          }
        }
      });
    }
  }
  expect(found).toEqual([]);
});

/**
 * The word is "flow", never "workflow", in anything a person sees (vocabulary, VOC-01..16).
 * Code names and stored values stay: the lucide `Workflow` icon is not text, and a search
 * alias that lets an old habit find a card says so with `search-alias:` on its line.
 */
test("no string of the console, screens, widgets or ui says workflow", () => {
  const root = join(here, "..", "..", "..");
  const all = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory())
        return entry.name === "node_modules" || entry.name === "dist" ? [] : all(path);
      return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
    });
  const found: string[] = [];
  for (const dir of [
    join(here),
    join(root, "packages", "screens", "src"),
    join(root, "packages", "widgets-core", "src"),
    join(root, "packages", "ui", "src"),
  ]) {
    for (const path of all(dir)) {
      if (path.endsWith("enforce.test.ts")) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (line.includes("search-alias:")) return;
          const text = line.replace(
            /<Workflow\b|\bicon: Workflow\b|\bWorkflow(?=[,}\s]*(,|\}|$|\s+from))|\bflow: Workflow\b|\? Workflow\b/g,
            "",
          );
          if (/workflow/i.test(text))
            found.push(`${path.slice(root.length + 1)}:${index + 1} says workflow`);
        });
    }
  }
  expect(found).toEqual([]);
});

/**
 * The console's type scale is set once, at the root (owner, 2026-11-24): body 16 px to 1920,
 * 18 from 2560, 20 from 3840. The kit's roles are all multiplied by `--vx-type-scale`, so a size
 * written in px beside them would not follow.
 */
test("the type scale is set at the root and every role follows it", () => {
  const styles = readFileSync(join(here, "../../../packages/ui/src/type-scale.css"), "utf8");
  const tokens = readFileSync(join(here, "../../../packages/ui/src/tokens.css"), "utf8");
  expect(styles).toMatch(/:root\s*\{\s*--vx-type-scale: calc\(16 \/ 14\);/);
  expect(styles).toMatch(
    /@media \(min-width: 2560px\)\s*\{\s*:root\s*\{\s*--vx-type-scale: calc\(18 \/ 14\);/,
  );
  expect(styles).toMatch(
    /@media \(min-width: 3840px\)\s*\{\s*:root\s*\{\s*--vx-type-scale: calc\(20 \/ 14\);/,
  );
  const bare = tokens
    .split("\n")
    .filter((line) => /^\s*--text-[a-z-]+(--line-height)?:\s*[\d.]+px;/.test(line));
  expect(bare).toEqual([]);
  expect(tokens).toMatch(/body \{[^}]*font-size: calc\(14px \* var\(--vx-type-scale, 1\)\)/);
});

/**
 * The top bar's right side never wraps (owner, 2026-11-24, after the type scale): the search
 * button's label truncates inside its pill, the pill's width follows the type scale, and the
 * whole cluster is `whitespace-nowrap`.
 */
test("the top bar's items do not wrap at a larger type scale", () => {
  const shell = readFileSync(join(here, "Shell.tsx"), "utf8");
  const cluster = shell.match(/<div className="([^"]*)">\s*\{tenantId \? <OperatorMark \/>/);
  expect(cluster?.[1]).toContain("whitespace-nowrap");
  const search = shell.match(
    /aria-label=\{`Search or jump to… [^`]*`\}\s*aria-keyshortcuts=\{[^}]*\}\s*className="([^"]*)"/,
  );
  expect(search?.[1]).toContain("whitespace-nowrap");
  expect(search?.[1]).toMatch(/md:w-\[calc\(14rem\*var\(--vx-type-scale,1\)\)\]/);
  expect(search?.[1]).not.toMatch(/md:w-56/);
  expect(shell).toMatch(/min-w-0 flex-1 truncate text-left md:inline[^"]*">\s*Search or jump to…/);
  // Beside a docked panel that takes half the window (#386), the bar folds by its own width.
  expect(search?.[1]).toContain("@max-2xl/top:w-auto");
});

test("the trail keeps room for the workspace and the page at 1280 px: the tenant name and promotes-to wait for 1440", () => {
  const shell = readFileSync(join(here, "Shell.tsx"), "utf8");
  const trail = shell.slice(
    shell.indexOf('aria-label="Where you are"'),
    shell.indexOf("{here ? <Crumbs section={here}"),
  );
  expect(trail).not.toMatch(/\bxl:(inline|flex)\b/);
  expect(trail.match(/min-\[1440px\]:(inline|flex)/g)?.length).toBe(2);
  expect(trail.match(/min-\[1536px\]:flex/g)?.length).toBe(1);
  // The workspace's name is whole before the page's name is cut.
  expect(trail).toMatch(/triggerClassName="flex max-w-\[12rem\] shrink-0/);
});

test("p34-w3: below 1280 the top bar gives the names the room: Live, Paused, drafts and failed runs shrink to a mark and a count", () => {
  const shell = readFileSync(join(here, "Shell.tsx"), "utf8");
  const live = readFileSync(join(here, "kit/LiveIndicator.tsx"), "utf8");
  expect(live).toMatch(/max-xl:sr-only/);
  expect(shell).toMatch(/max-xl:\[&_\[data-label\]\]:sr-only/);
  expect(shell.match(/max-xl:sr-only/g)?.length).toBeGreaterThanOrEqual(2);
});

test("p34-w3: a served app's content column grows with the type scale, as its text does", () => {
  const root = join(here, "../../..");
  const runtime = readFileSync(join(root, "packages/screens/runtime/main.tsx"), "utf8");
  expect(runtime).toContain("max-w-[calc(1400px*var(--vx-type-growth,1))]");
  expect(runtime).not.toContain("max-w-[1400px]");
  const shell = readFileSync(join(root, "packages/ui/src/PageShell.tsx"), "utf8");
  expect(shell).toContain("max-w-[calc(72rem*var(--vx-type-growth,1))]");
});

/**
 * A string with a name between backticks ("list them with `reads`") shows its backticks where it
 * is set as plain text. `TermText` and `CodeText` (and a dialog's or side sheet's description,
 * which uses `CodeText`) draw them as code. A string that is one of those, or is markdown, says
 * so on a line near it with `backticks-allowed:`, or has `TermText` or `CodeText` beside it.
 */
test("a string with a name between backticks is set by TermText or CodeText, not shown plain", () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sources(path);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });
  const found: string[] = [];
  for (const path of [
    ...sources(join(here, "screens")),
    ...sources(join(here, "kit")),
    ...sources(join(here, "../../../packages/screens/src")),
  ]) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (!/"[^"`\n]*`[A-Za-z/_.~-][^`\n$]*`[^"\n]*"/.test(line)) return;
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      const near = lines.slice(Math.max(0, index - 3), index + 3).join("\n");
      if (/TermText|CodeText|backticks-allowed:/.test(near)) return;
      found.push(`${where(path)}:${index + 1} shows its backticks`);
    });
  }
  expect(found).toEqual([]);
});

/**
 * The add-step picker's tiles are drawn from the console's tokens, so they read in light and dark
 * (the design's board 6 draws them white by mistake). Nothing under `screens/flow/` writes a
 * literal colour, `white` or `black`, an arbitrary colour value, or a hex or rgb colour.
 */
test("the flow picker's folder uses design tokens only, never a literal colour", () => {
  const found: string[] = [];
  for (const path of files(join(here, "screens", "flow"))) {
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (
        /\b(?:bg|text|border|ring|outline|fill|stroke|from|to|via|divide|shadow)-(?:white|black|\[#|\[rgb)/.test(
          line,
        ) ||
        /#[0-9a-fA-F]{3,8}\b/.test(line) ||
        /\b(?:rgba?|hsla?|oklch|color-mix)\(/.test(line) ||
        /\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|stone|red|green|blue|amber|yellow)-\d/.test(
          line,
        )
      ) {
        found.push(`${path.slice(here.length)}:${index + 1}`);
      }
    });
  }
  expect(found).toEqual([]);
});

/**
 * Every button in the console looks like a button (#736, owner 2026-12-11): at least a ghost, an
 * outline at rest, not words that light up only on hover. The kit's `Button` and `Menu` draw that;
 * a `<button>` written by hand outside `packages/ui` passes when its look says what it is:
 *
 * - an outline (`border`, or a side of it) in an edge of 3:1 (`line-control`, `line-button` or a
 *   tone; never `line` or `line-strong`), or a fill (`bg-action`, `bg-danger`, `bg-attention`);
 * - a link's look (`text-action` or `underline`): an action in a sentence, drawn as a link;
 * - what it is said by its role: a tab, an option, a menu item, a switch or a radio, a toggle
 *   (`aria-pressed`), one of a segmented set (`aria-selected`), or a drag handle (`cursor-grab`);
 * - an icon-only button's look (`iconClassesOf(…)`, #788): no outline at rest, by the owner's ask;
 * - or `button-look:` in a comment in its tag, or on a line just
 *   before it, saying why it is none of those: a row of a list, a part of a chip or a field that
 *   carries the outline, a column's heading.
 *
 * A class held in a constant, of the file or exported by another, is read through its name.
 */
test("every hand-made button looks like a button, or says what else it is (#736)", () => {
  const found: string[] = [];
  const outline = /(?<![\w:[\]-])border(?:-[xytrblse])?(?:-[1-8])?(?![\w-])/;
  const fill = /(?<![\w:[\]-])bg-(?:action|danger|attention|promote)(?![\w-])/;
  const link = /(?<![\w:[\]-])(?:text-action|underline)(?![\w-])/;
  // A button's edge stands out 3:1 against canvas, surface and raised (WCAG 1.4.11): `line-control`
  // for a ghost, `line-button` for a secondary, or a tone. `line` and `line-strong` do not.
  const weak = /(?<![\w:[\]-])border-line(?:-strong)?(?![\w-])/;
  // An icon-only button has no outline at rest (#788): the kit's look for it. A button's kit look
  // (`classesOf(…)`, `packages/ui/src/Button.tsx`) has a fill or an edge in every variant.
  const iconLook = /\b(?:iconClassesOf|classesOf)\(/;
  const said =
    /\brole=["{](?:"|\x60)?(?:tab|option|menuitem\w*|switch|radio|checkbox|treeitem|gridcell)\b|aria-pressed|aria-selected|aria-checked|cursor-grab/;
  // `const name = "…"` or `` const name = `…` ``, so a class held in a name is read through it:
  // the file's own first, then one exported by another (`TEXT_LINK`, `dashedFace`).
  // A name whose value is words, or a choice between words (`size === "regular" ? "…" : "…"`):
  // what runs from `=` to the end of the statement, when it calls nothing.
  const namesIn = (text: string, exported: boolean) => {
    const held = new Map<string, string>();
    for (const one of text.matchAll(exported ? /export const (\w+)\s*=/g : /const (\w+)\s*=/g)) {
      const from = (one.index as number) + one[0].length;
      const end = text.indexOf(";\n", from);
      const value = text.slice(from, end === -1 ? from : end);
      // Or the icon-only look, held in a name (`const button = iconClassesOf("quiet", "small")`).
      if (
        (/^\s*["\x60]|^\s*\w+\s*===/.test(value) && !/=>|\(/.test(value)) ||
        /^\s*iconClassesOf\(/.test(value)
      ) {
        held.set(one[1] as string, value);
      }
    }
    return held;
  };
  const everywhere = new Map(
    files(here).flatMap((path) => [...namesIn(readFileSync(path, "utf8"), true)]),
  );
  for (const path of files(here)) {
    const text = readFileSync(path, "utf8");
    const named = new Map([...everywhere, ...namesIn(text, false)]);
    for (const at of text.matchAll(/<button\b/g)) {
      // The tag runs to the first `>` outside braces.
      let depth = 0;
      let end = at.index as number;
      for (; end < text.length; end += 1) {
        const c = text[end];
        if (c === "{") depth += 1;
        else if (c === "}") depth -= 1;
        else if (c === ">" && depth === 0 && text[end - 1] !== "=") break;
      }
      let tag = text.slice(at.index, end + 1);
      if (tag.includes("button-look:")) continue;
      for (const [name, value] of named) {
        if (tag.includes(name)) tag = tag.replace(new RegExp(`\\b${name}\\b`, "g"), value);
      }
      const line = text.slice(0, at.index).split("\n").length;
      const before = text
        .split("\n")
        .slice(Math.max(0, line - 4), line - 1)
        .join("\n");
      if (before.includes("button-look:")) continue;
      if (weak.test(tag)) found.push(`${path.slice(here.length)}:${line} (an edge under 3:1)`);
      if (outline.test(tag) || fill.test(tag) || link.test(tag) || said.test(tag)) continue;
      if (iconLook.test(tag)) continue;
      found.push(`${path.slice(here.length)}:${line}`);
    }
    // A menu's trigger is a button too: its own look (`triggerClassName`) is held to the same.
    for (const at of text.matchAll(/triggerClassName=(?:"([^"]*)"|\{([^}]*)\})/g)) {
      let look = at[1] ?? at[2] ?? "";
      for (const [name, value] of named) {
        if (look.includes(name)) look = look.replace(new RegExp(`\\b${name}\\b`, "g"), value);
      }
      if (weak.test(look))
        found.push(
          `${path.slice(here.length)}:${text.slice(0, at.index).split("\n").length} (a menu, an edge under 3:1)`,
        );
      if (outline.test(look) || fill.test(look) || link.test(look) || iconLook.test(look)) continue;
      found.push(
        `${path.slice(here.length)}:${text.slice(0, at.index).split("\n").length} (a menu)`,
      );
    }
  }
  expect(found).toEqual([]);
});

/**
 * An icon-only button is drawn by the kit's `IconButton` (#788): square, with no outline at rest,
 * and with a name it cannot be drawn without (`label`, which is its `aria-label` and its tooltip).
 * So a `<Button>` whose only children are icons is refused, and so is a hand-made `<button>` whose
 * only children are icons and that has no name (`aria-label` or `aria-labelledby`), or that has an
 * outline at rest, but for the one the owner keeps (the flow canvas's + on an edge).
 */
test("an icon-only button is an IconButton, and has a name (#788)", () => {
  // What is left of a button's children when its icons are taken away: nothing, when it shows only
  // icons. An icon is a component of one tag (`<X aria-hidden … />`), or a choice of two.
  const onlyIcons = (body: string) =>
    body
      .replace(/<[A-Z]\w*(?:\s[^<>]*?)?\/>/g, "")
      .replace(/\{\s*[\w.!]+\s*\?\s*\(?\s*\)?\s*:\s*\(?\s*\)?\s*\}/g, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .trim() === "";
  const tagEnd = (text: string, from: number) => {
    let depth = 0;
    for (let end = from; end < text.length; end += 1) {
      const c = text[end];
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (c === ">" && depth === 0 && text[end - 1] !== "=") return end;
    }
    return text.length;
  };
  // An edge at rest: `border`, or a side of it, not `border-0` or `border-transparent`.
  const outlined = /(?<![\w:[\]-])border(?:-[xytrblse])?(?:-[1-8])?(?![\w-])/;
  // The one icon-only button the owner keeps outlined (2026-12-13, #788): the flow canvas's round
  // + on an edge ("Add a step between …"). It sits on a line, not a surface: its ring makes it
  // read as a control.
  const OUTLINED_BY_THE_OWNER = [{ file: "screens/FlowCanvasParts.tsx", mark: "vx-edge-add" }];
  const found: string[] = [];
  for (const path of files(here)) {
    const text = readFileSync(path, "utf8");
    for (const tag of ["Button", "button"]) {
      for (const at of text.matchAll(new RegExp(`<${tag}\\b`, "g"))) {
        const open = tagEnd(text, at.index as number);
        if (text[open - 1] === "/") continue;
        const close = text.indexOf(`</${tag}>`, open);
        if (close === -1 || !onlyIcons(text.slice(open + 1, close))) continue;
        const attributes = text.slice(at.index, open);
        const line = text.slice(0, at.index).split("\n").length;
        if (tag === "Button") found.push(`${path.slice(here.length)}:${line} (use IconButton)`);
        // A drag handle hidden from a screen reader (`aria-hidden`) is the pointer's: the row is the keyboard's.
        else if (!/aria-label(?:ledby)?=|aria-hidden="true"/.test(attributes))
          found.push(`${path.slice(here.length)}:${line} (an icon-only button with no name)`);
        // A hand-made icon-only button has no outline at rest either: it takes `iconClassesOf`.
        // An option of a set (`aria-pressed`, `role`) says it is chosen by its edge.
        else if (
          outlined.test(attributes) &&
          !/\biconClassesOf\(|aria-pressed|aria-selected|\brole=/.test(attributes) &&
          !OUTLINED_BY_THE_OWNER.some(
            (one) => path.endsWith(one.file) && attributes.includes(one.mark),
          )
        )
          found.push(`${path.slice(here.length)}:${line} (an icon-only button with an outline)`);
      }
    }
  }
  expect(found).toEqual([]);
});

/**
 * A button says what happens, with one verb for one act (#753, "Buttons and actions" in
 * `.claude/skills/simple-english/volvel.md`). The words that list replaced are refused in every
 * string of the console and of the packages' sources: a label, a title, an action, a toast. A
 * comment, a stored value and a test are not read. The API reason `set_aside` is a stored value.
 */
test("no button says a word the verb list replaced (#753)", () => {
  const root = resolve(here, "../../..");
  const replaced: [RegExp, string][] = [
    [/\bset(s|ting)? (it |them |this draft |that draft |the draft |drafts )?aside\b/i, "Delete"],
    [/\bBring(ing)? (it |one |them )?back\b/, "Restore"],
    [/\bTake out\b/, "Remove"],
    [/\bThrow away\b/i, "Delete"],
    [/\bLook again\b/, "Try again"],
    [/\bGo back to (this|access change)\b/, "Roll back"],
    [/^Discard( draft)?$|\bDiscard (this )?draft\b/, "Delete draft, or Discard changes"],
    // "Choose a new password" makes one up: it is not a pick from a list.
    [
      /^Choose\b(?! a new password)|\bChoose (?!a new password)(all|none|every|the|a|an|one|row)\b|\d chosen$|\} chosen\b/,
      "Select",
    ],
    [/^(Select|Choose) none$/, "Clear"],
    [/^Earlier( versions)?$/, "History"],
    [/\bCheck (every row|the row|row \$\{)|\bUncheck all\b|\brows? checked\b/, "Select"],
    [/^Pick$|\bPick (a|an|one of) /, "Select"],
    [/^Make (a|an|the|new|recovery|link)\b/, "Create"],
  ];
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (["node_modules", "dist", "build"].includes(entry.name)) return [];
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return /\.tsx?$/.test(entry.name) && !/\.(test|suite)\.tsx?$/.test(entry.name) ? [path] : [];
    });
  const dirs = [
    join(root, "apps/console/src"),
    ...readdirSync(join(root, "packages"))
      .map((name) => join(root, "packages", name, "src"))
      .filter((dir) => existsSync(dir)),
  ];
  const found: string[] = [];
  for (const dir of dirs) {
    for (const path of walk(dir)) {
      if (path.endsWith("enforce.test.ts")) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          const strings: string[] = [];
          for (const one of line.matchAll(/"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g))
            strings.push((one[1] ?? one[2] ?? "").trim());
          for (const one of line.matchAll(/>([^<>{}]+)</g)) strings.push((one[1] ?? "").trim());
          // JSX text that starts its line and ends at an icon: `Select a pipeline <ChevronDown />`.
          for (const one of line.matchAll(/^\s*([A-Z][^<>{}=;()]*?)\s*<[A-Z]/g))
            strings.push((one[1] ?? "").trim());
          // JSX text after an icon, to the end of its line: `<Search /> Select a document`.
          for (const one of line.matchAll(/\/>\s*([A-Z][^<>{}=;()]*)$/g))
            strings.push((one[1] ?? "").trim());
          // JSX text alone on its line, between a tag above and one below.
          if (/^\s*[A-Z][^<>{}=;()]*$/.test(line) && !/^\s*[A-Z]\w*(\.|,)/.test(line))
            strings.push(line.trim());
          for (const said of strings) {
            // `${…}` counts as one word, however long its code is.
            let text = said;
            while (/\$\{[^{}]+\}/.test(text)) text = text.replace(/\$\{[^{}]+\}/g, "$" + "{}");
            // A label: a few words, not a sentence. Paragraphs are left as they are (#753).
            if (text.split(/\s+/).length > 7 || /[.:;]$/.test(text)) continue;
            for (const [word, instead] of replaced) {
              if (word.test(text))
                found.push(`${where(path)}:${index + 1} says "${text}": use ${instead}`);
            }
          }
        });
    }
  }
  expect(found).toEqual([]);
});

/**
 * A page whose record is in the address starts afresh for another record: it has a `key`. Without
 * one, what was typed for a record stays in the form of the next one, and a slow read shows the
 * last one, whose Delete then deletes the next (#1195). A page that keeps something on purpose
 * says why on the line before it with `key-allowed:`. A key that is the same for each record, a
 * constant or the workspace's, is none.
 *
 * It sees only what these files pass on as the rest of the address, or the part of it that is
 * selected. It does not see a record that a page reads from the address itself, one that is passed
 * under another name or through a function, or a page drawn by another file: those need a test.
 */
test("a page of one record, opened by the address, has a key", () => {
  const found: string[] = [];
  let seen = 0;
  for (const name of ["App.tsx", "screens/Tenant.tsx", "screens/InstanceAccounts.tsx"]) {
    const text = readFileSync(join(here, name), "utf8");
    for (const start of text.matchAll(/<[A-Z]\w*(?=[\s])/g)) {
      // The tag ends at the first `>` that is outside its braces and is not an arrow's.
      let depth = 0;
      let end = start.index;
      for (; end < text.length; end++) {
        const char = text[end];
        if (char === "{") depth++;
        else if (char === "}") depth--;
        else if (char === ">" && depth === 0) break;
      }
      const tag = text.slice(start.index, end);
      if (
        !/\s\w+=\{\s*(?:rest\b|selected\b|match\(|\w+\s*===\s*"\w+"\s*\?\s*undefined\s*:\s*rest\b)/.test(
          tag,
        )
      )
        continue;
      seen++;
      const line = text.slice(0, start.index).split("\n").length;
      const before = text
        .split("\n")
        .slice(Math.max(0, line - 4), line - 1)
        .join("\n");
      const key = /\skey=(?!"|\{\s*(?:"[^"]*"|workspaceId)\s*\})/;
      if (!key.test(tag) && !before.includes("key-allowed:"))
        found.push(`${name}:${line} ${start[0]} has no key`);
    }
  }
  expect(found).toEqual([]);
  // It would find nothing at all if the address were passed on under other names.
  expect(seen).toBeGreaterThan(12);
});
