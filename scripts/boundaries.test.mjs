import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "rolldown/utils";
import { describe, expect, test } from "vitest";

/**
 * #439: the lines between the parts of the codebase, checked on every pull request. An import
 * across a line is the first step of most architecture drift, and the cheapest moment to stop it
 * is the pull request that adds it. CONTRIBUTING.md, "Boundaries", lists the rules in words.
 *
 * Every source file of `apps/`, `packages/`, `examples/`, `e2e/` and `scripts/` is read with
 * rolldown's parser (the one Vite and Vitest already use): its `import`, `export … from`,
 * `import()`, `typeof import()` and `require()`. A type-only import counts: it ties the two
 * parts together all the same. A specifier is placed by the workspace package it names, or by the
 * path a relative one leads to. Each rule below is checked against that, and `ALLOWED` lists each
 * place that may cross a line, with why. An entry that matches nothing any more fails too, so the
 * list only shrinks.
 */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Each rule says where it is written down and what to do instead. */
const RULES = [
  {
    id: 1,
    name: "only packages/db talks to Postgres",
    source: 'CONTRIBUTING.md, "Database"; decision 0001',
    from: (file) => !file.startsWith("packages/db/"),
    to: ["pg", "pg-pool", "pg-boss", "kysely"],
    instead:
      "go through the tenant router (`router.platform()`, `router.forTenant(id)`) or the queue in @volvel/db",
  },
  {
    id: 2,
    name: "the console calls only the public API",
    source: 'CONTRIBUTING.md, "Interface" and "API"; decision 0001',
    from: (file) => file.startsWith("apps/console/"),
    to: [
      "@volvel/control-plane",
      "@volvel/worker",
      "@volvel/db",
      "@volvel/compose",
      "@volvel/nodes",
      "@volvel/assistant",
      "dist",
    ],
    instead:
      "call the route over HTTP (`api.ts`), or move what both need into a package the console may use (@volvel/manifest, @volvel/ui)",
  },
  {
    id: 3,
    name: "the worker is a program of its own and never reaches into the control plane",
    source:
      'decision 0001, "The mechanism: the worker protocol carries tasks"; docs/contracts/worker-protocol.md',
    from: (file) => file.startsWith("packages/worker/"),
    to: [
      "@volvel/control-plane",
      "@volvel/db",
      "@volvel/compose",
      "@volvel/cli",
      "@volvel/ui",
      "@volvel/app",
    ],
    instead: "ask the control plane through the worker protocol, or add a task kind",
  },
  {
    id: 4,
    name: "packages/db depends on no other part of Volvel",
    source: 'CONTRIBUTING.md, "Database"',
    from: (file) => file.startsWith("packages/db/"),
    to: ["workspace"],
    instead: "pass what it needs in as a value, or move the shared piece into packages/db",
  },
  {
    id: 5,
    name: "what tenants install carries none of the instance with it",
    source: 'decision 0001, rule 1; CONTRIBUTING.md, "The two contracts"',
    from: (file) =>
      [
        "packages/sdk/",
        "packages/widget-sdk/",
        "packages/widget-frame/",
        "packages/app/",
        "packages/markup/",
      ].some((top) => file.startsWith(top)),
    to: [
      "@volvel/manifest",
      "@volvel/control-plane",
      "@volvel/worker",
      "@volvel/db",
      "@volvel/compose",
      "@volvel/cli",
      "@volvel/console",
    ],
    instead:
      "keep the type or helper in the package tenants install, and let the instance import it from there",
  },
  {
    id: 6,
    name: "the control plane runs no tenant code and builds no app",
    source:
      'decision 0001, rule 1, "Compiling is not executing"; CONTRIBUTING.md, "Apps, end users and addresses"',
    from: (file) => file.startsWith("apps/control-plane/"),
    to: [
      "examples/",
      "@volvel/app",
      "@volvel/screens",
      "@volvel/ui",
      "@volvel/widgets-core",
      "@volvel/widgets-labs",
      "@volvel/widget-frame",
      "@volvel/cli",
      "@volvel/console",
    ],
    instead:
      "treat what a tenant wrote as data (its manifest, its schemas), and leave building and running it to the CLI and the worker",
  },
  {
    id: 7,
    name: "the component kit and the screens know nothing of the server",
    source: 'CONTRIBUTING.md, "Interface"',
    from: (file) => file.startsWith("packages/ui/") || file.startsWith("packages/screens/"),
    to: ["@volvel/control-plane", "@volvel/db"],
    instead: "take what the server knows as props, read through the public API",
  },
  {
    id: 8,
    name: "the kernel does not depend on the routes",
    source: 'CONTRIBUTING.md, "API" (the routes are a layer over the kernel)',
    from: (file) => file.startsWith("apps/control-plane/src/kernel/"),
    to: ["apps/control-plane/src/routes/"],
    instead: "move the type or helper into the kernel, and let the route import it from there",
  },
];

/**
 * The places that may cross a line, each with why. `file` is the importing file, `rule` the rule's
 * number, `to` the specifier as written.
 */
const ALLOWED = [
  {
    file: "e2e/scenes/instance.ts",
    rule: 1,
    to: "pg",
    why: "a browser test makes a second database on the test instance's server, as a person would with psql; it is not product code",
  },
  {
    file: "packages/worker/src/source.ts",
    rule: 1,
    to: "pg",
    why: "a worker reads a tenant's own Postgres data source, never the platform's database (decisions 0018, 0024)",
  },
  {
    file: "packages/worker/src/source.test.ts",
    rule: 1,
    to: "pg",
    why: "the test of the worker's Postgres data source",
  },
  {
    file: "packages/worker/src/source-sqlserver.test.ts",
    rule: 3,
    to: "@volvel/db/testing-sources",
    why: "a test starts a throwaway SQL Server with the shared test helper; the worker itself never imports @volvel/db",
  },
  {
    file: "packages/worker/src/sqlserver-sign-in.test.ts",
    rule: 3,
    to: "@volvel/db/testing-sources",
    why: "a test starts a throwaway SQL Server with the shared test helper; the worker itself never imports @volvel/db",
  },
  {
    file: "packages/worker/src/source-hosts.test.ts",
    rule: 3,
    to: "@volvel/db/testing-sources",
    why: "a test starts a SQL Server stand-in that sends the connection on, with the shared test helper; the worker itself never imports @volvel/db",
  },
  ...["context", "extensions", "http", "index", "oauth2", "smtp", "tables"].map((name) => ({
    file: "apps/console/src/editor/monaco.ts",
    rule: 2,
    to: `../../../../packages/sdk/dist/${name}.d.ts?raw`,
    why: "the code editor reads the SDK's built type declarations as text, so a script written in the console is checked against them; no code is imported",
  })),
];

/** Each tracked or new source file, from the repository's root, with `/`. */
function sourceFiles() {
  const listed = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps",
      "packages",
      "examples",
      "e2e",
      "scripts",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  return listed
    .split("\n")
    .filter((file) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !/\.d\.[cm]?ts$/.test(file))
    .filter((file) => !file.startsWith("scripts/opengrep/tests/"));
}

/** The workspace's packages: name to directory, and their declared workspace dependencies. */
function workspacePackages() {
  const listed = execFileSync(
    "git",
    ["ls-files", "--", "apps/*/package.json", "packages/*/package.json", "examples/*/package.json"],
    { cwd: ROOT, encoding: "utf8" },
  );
  const packages = new Map();
  for (const file of listed.split("\n").filter(Boolean)) {
    const manifest = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
    const declared = new Set(
      Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
        ...manifest.optionalDependencies,
      }),
    );
    packages.set(manifest.name, { dir: posix.dirname(file), declared });
  }
  return packages;
}

/** The specifiers a file imports, as written, with the line each is on. */
function importsOf(file, text) {
  const { module, program, errors } = parseSync(file, text);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const found = [];
  const add = (specifier, start) => {
    const line = text.slice(0, start).split("\n").length;
    found.push({ specifier, line });
  };
  for (const entry of module.staticImports) add(entry.moduleRequest.value, entry.start);
  for (const entry of module.staticExports) {
    for (const part of entry.entries) {
      if (part.moduleRequest) add(part.moduleRequest.value, entry.start);
    }
  }
  for (const entry of module.dynamicImports) {
    const literal = /^(["'`])([^"'`$]*)\1$/.exec(
      text.slice(entry.moduleRequest.start, entry.moduleRequest.end),
    );
    if (literal) add(literal[2], entry.start);
  }
  // `typeof import("…")` and `require("…")` are not in the module record: walk the tree, only of
  // the few files that could have one.
  if (/\brequire\b|import\s*\(/.test(text)) {
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (node.type === "TSImportType" && typeof node.source?.value === "string") {
        add(node.source.value, node.start);
      }
      if (
        node.type === "CallExpression" &&
        node.arguments?.[0]?.type === "Literal" &&
        typeof node.arguments[0].value === "string" &&
        ((node.callee.type === "Identifier" && node.callee.name === "require") ||
          (node.callee.type === "CallExpression" &&
            node.callee.callee.type === "Identifier" &&
            node.callee.callee.name === "createRequire"))
      ) {
        add(node.arguments[0].value, node.start);
      }
      for (const key in node) if (key !== "type") walk(node[key]);
    };
    walk(program);
  }
  // A file can name the same module twice (a value import and a type import): keep each once.
  const seen = new Set();
  return found.filter(({ specifier }) => !seen.has(specifier) && seen.add(specifier));
}

/** The workspace package a path of the repository belongs to, or undefined. */
function ownerOf(path, packages) {
  for (const [name, { dir }] of packages) {
    if (path === dir || path.startsWith(`${dir}/`)) return name;
  }
  return undefined;
}

/**
 * Where a specifier leads: the package it names (a workspace package or one from npm) and, for a
 * workspace package or a relative path, the path in the repository.
 */
function place(file, specifier, packages) {
  const bare = specifier.replace(/[?#].*$/, "");
  if (bare.startsWith(".")) {
    const path = posix.normalize(posix.join(posix.dirname(file), bare));
    return { name: ownerOf(path, packages), path, workspace: true };
  }
  if (bare.startsWith("node:") || bare.startsWith("/")) return { name: bare };
  const parts = bare.split("/");
  const name = bare.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const own = packages.get(name);
  if (!own) return { name };
  const sub = parts.slice(bare.startsWith("@") ? 2 : 1).join("/");
  return { name, path: sub ? `${own.dir}/${sub}` : own.dir, workspace: true };
}

/** Whether a placed specifier is one of a rule's targets. */
function hits(target, to, from) {
  return to.some((what) => {
    if (what === "workspace") return target.workspace && target.name && target.name !== from;
    if (what === "dist") return /^packages\/[^/]+\/dist(\/|$)/.test(target.path ?? "");
    if (what.endsWith("/")) return (target.path ?? "").startsWith(what);
    return target.name === what;
  });
}

/** Reads every file once: the edges between files, and between packages. */
function scan() {
  const packages = workspacePackages();
  const edges = [];
  for (const file of sourceFiles()) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const from = ownerOf(file, packages);
    for (const { specifier, line } of importsOf(file, text)) {
      edges.push({ file, line, from, specifier, target: place(file, specifier, packages) });
    }
  }
  return { packages, edges };
}

/** Each import that breaks a rule, as `{ file, line, rule, to }`. */
function crossings({ edges }) {
  const found = [];
  for (const edge of edges) {
    for (const rule of RULES) {
      if (rule.from(edge.file) && hits(edge.target, rule.to, edge.from)) {
        found.push({ file: edge.file, line: edge.line, rule, to: edge.specifier });
      }
    }
  }
  return found;
}

/** A test, which reads across packages to check them and ships in none. */
const isTest = (file) => /\.(?:test|spec|suite)\.[cm]?[jt]sx?$/.test(file ?? "");

/**
 * The cycles between packages: each strongly connected group of more than one, as names. Tests
 * are left out: a test may read another package's word list or fixture to check its own.
 */
function cycles({ edges }) {
  const graph = new Map();
  for (const { file, from, target } of edges) {
    if (!from || !target.workspace || !target.name || target.name === from || isTest(file))
      continue;
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(target.name);
  }
  // Tarjan's strongly connected components.
  let index = 0;
  const order = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const groups = [];
  const visit = (node) => {
    order.set(node, index);
    low.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!order.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node), low.get(next)));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node), order.get(next)));
      }
    }
    if (low.get(node) === order.get(node)) {
      const group = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        group.push(member);
      } while (member !== node);
      if (group.length > 1) groups.push(group.sort());
    }
  };
  for (const node of graph.keys()) if (!order.has(node)) visit(node);
  return groups;
}

/** Workspace packages a package imports by name without declaring them in its package.json. */
function undeclared({ packages, edges }) {
  const found = new Set();
  for (const { file, from, specifier, target } of edges) {
    if (!from || specifier.startsWith(".") || !target.workspace || target.name === from) continue;
    if (!packages.get(from).declared.has(target.name)) {
      found.add(`${from} imports ${target.name} (${file}) but its package.json does not list it`);
    }
  }
  return [...found].sort();
}

const isAllowed = (crossing, entry) =>
  entry.file === crossing.file && entry.rule === crossing.rule.id && entry.to === crossing.to;

const message = ({ file, line, rule, to }) =>
  `${file}:${line} imports "${to}". Rule ${rule.id}, ${rule.name} (${rule.source}): ${rule.instead}.`;

describe("the package boundaries (CONTRIBUTING.md, Boundaries)", () => {
  const result = scan();
  const found = crossings(result);

  test("no import crosses a line that ALLOWED does not list", () => {
    const broken = found.filter((crossing) => !ALLOWED.some((e) => isAllowed(crossing, e)));
    expect(broken.map(message)).toEqual([]);
  });

  test("every entry of ALLOWED still matches an import, so the list only shrinks", () => {
    const unused = ALLOWED.filter((entry) => !found.some((crossing) => isAllowed(crossing, entry)));
    expect(
      unused.map(
        (e) => `${e.file} no longer imports "${e.to}" (rule ${e.rule}): take it off ALLOWED`,
      ),
    ).toEqual([]);
  });

  test("every entry of ALLOWED says why", () => {
    for (const entry of ALLOWED) expect(entry.why.length, entry.file).toBeGreaterThan(20);
  });

  test("rule 9: no cycle between packages", () => {
    expect(
      cycles(result).map(
        (group) =>
          `${group.join(", ")} import each other. Rule 9, no cycle between packages (CONTRIBUTING.md, "Boundaries"): move what they share into one of them, or into a package both may import.`,
      ),
    ).toEqual([]);
  });

  test("a package declares each workspace package it imports", () => {
    expect(
      undeclared(result).map(
        (line) => `${line}: add it to "dependencies", or to "devDependencies" for a test`,
      ),
    ).toEqual([]);
  });
});

describe("the reader", () => {
  const packages = new Map([
    ["@volvel/db", { dir: "packages/db", declared: new Set() }],
    ["@volvel/console", { dir: "apps/console", declared: new Set() }],
  ]);

  test("sees every form of import, type-only ones too", () => {
    const text = [
      'import a from "a";',
      'import type { B } from "b";',
      'export { c } from "c";',
      'export * from "d";',
      'const e = await import("e");',
      'type F = typeof import("f");',
      'const g = require("g");',
      'const h = createRequire(import.meta.url)("h");',
      'const i = <p title="x">it\'s not an import</p>;',
    ].join("\n");
    expect(importsOf("x.tsx", text).map((i) => i.specifier)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "h",
    ]);
  });

  test("places a relative path in the package it leads to", () => {
    expect(place("apps/console/src/x.ts", "../../../packages/db/src/y.js", packages)).toEqual({
      name: "@volvel/db",
      path: "packages/db/src/y.js",
      workspace: true,
    });
    expect(place("apps/console/src/x.ts", "@volvel/db/testing", packages)).toEqual({
      name: "@volvel/db",
      path: "packages/db/testing",
      workspace: true,
    });
    expect(place("apps/console/src/x.ts", "pg-boss", packages)).toEqual({ name: "pg-boss" });
  });

  test("finds a cycle", () => {
    const edges = [
      { file: "a/x.test.ts", from: "d", target: { workspace: true, name: "a" } },
      { from: "a", target: { workspace: true, name: "b" } },
      { from: "b", target: { workspace: true, name: "c" } },
      { from: "c", target: { workspace: true, name: "a" } },
      { from: "c", target: { workspace: true, name: "d" } },
    ];
    expect(cycles({ edges })).toEqual([["a", "b", "c"]]);
  });

  test("a message names the rule, where it is written and what to do", () => {
    const rule = RULES.find((r) => r.id === 1);
    expect(message({ file: "x.ts", line: 3, rule, to: "kysely" })).toBe(
      `x.ts:3 imports "kysely". Rule 1, only packages/db talks to Postgres (CONTRIBUTING.md, "Database"; decision 0001): ${rule.instead}.`,
    );
  });
});
