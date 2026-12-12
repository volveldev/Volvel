#!/usr/bin/env node
/**
 * Which browser specs a pull request's change reaches (CONTRIBUTING.md, "How CI runs"). The fast
 * lane runs those, in the full lane's groups (`scripts/browser-groups.mjs`); `main`, the nightly
 * run and a pull request labeled `full-ci` run every spec, whatever this says.
 *
 * Every test's title carries the tags of its area (`@builder`, `@data`...). A changed path reaches
 * the specs that carry a tag it maps to (`TAGS`), and a few reach every spec (`EVERYTHING`): what
 * every screen is drawn with, the console's shell, the image and the browser tests' own helpers.
 * A changed spec reaches itself, and a unit test outside `e2e/` reaches none. A change to the
 * console that no area claims reaches every spec.
 * The control plane reaches only through the routes a screen calls: a change to it with no screen
 * of its own reaches none.
 *
 * `browser-groups.test.mjs` checks the map: every spec has a tag, and every tag a spec uses is
 * reached from at least one path.
 *
 *   git diff --name-only origin/main...HEAD | node scripts/browser-reach.mjs
 *     Prints, as JSON, whether every spec is reached (`all`), the specs reached (`specs`, by
 *     file name), and why (`why`, one line for each changed path that reaches any).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { E2E, specFiles } from "./browser-groups.mjs";

const CONSOLE = "^apps/console/src/";
const SCREEN = `${CONSOLE}screens/`;
const ROUTE = "^apps/control-plane/src/routes/";
const any = (...patterns) => patterns.map((one) => new RegExp(one));

/** Paths that reach every spec, and why. */
export const EVERYTHING = [
  [any("^packages/ui/"), "the component kit every screen is drawn with"],
  [any("^packages/widgets-core/", "^packages/widget-sdk/"), "the widgets every page draws"],
  [any("^packages/manifest/"), "the definitions every screen reads"],
  [
    any(
      "^apps/console/(index\\.html|vite\\.config\\.ts|compress\\.mjs|tsconfig\\.json|public/)",
      `${CONSOLE}(App|Shell|main|router|nav|styles|theme|session|api|prefs|early|clearSession|SessionSheet|ListScreen|InputDialog|ask|viewer|recent|tasks|stream|builtinRoles|audit-words|screens/OldPaths)\\.(ts|tsx|css)$`,
      `${CONSOLE}kit/`,
      // The shell asks these on every screen: whether the assistant's button is drawn, whether
      // the address opens its panel, and the replies that put a dot on it (#725).
      `${CONSOLE}assistant/(access|address|attention|chat|ReplyDot|ReplyWatch)\\.tsx?$`,
    ),
    "the console's shell",
  ],
  [any("^Dockerfile$", "^\\.dockerignore$", "^deploy/image/"), "the image the browser tests run"],
  [
    any("^deploy/compose/compose\\.dev\\.yaml$", "^deploy/compose/keycloak/"),
    "the stack beside it",
  ],
  [
    any("^scripts/browser-(groups|reach)\\.mjs$", "^scripts/browser-times\\.json$"),
    "how the browser tests are grouped",
  ],
];

/** Paths that reach the specs carrying a tag. */
export const TAGS = {
  "@builder": any(
    "^packages/(screens|widget-frame|widgets-labs|compose|sdk|nodes)/",
    // The CLI the specs deploy with: its source, not its recordings (such as
    // `assistant-request-size.json`).
    "^packages/cli/(src/|bundle\\.mjs$|package\\.json$)",
    `${SCREEN}(builder|flow)/`,
    `${SCREEN}(Apps|Interfaces|Dashboards|Authoring|ResourceEditor|ResourceIdentity|CodeSettings|Cel\\w*|CaseSentence\\w*|Flow\\w*|CanvasFrame|ScheduleForm|KitDrawer|KitSheet|VariableSheet|FieldBuilder|ObjectPages|starters|startSends|inputSchema|scheduleWords)\\.tsx?$`,
    `${CONSOLE}(editor|diagrams)/`,
    `${CONSOLE}flow\\w*\\.ts$`,
    `${ROUTE}(apps|interfaces|widgets|widget-choices|widget-data|dashboards|flows|flow-samples|authoring|page-actions|page-approvals|icons)\\.ts$`,
  ),
  "@data": any(
    `${SCREEN}(Data|Table\\w*|Queries|ColumnControls|RowRules|Figures|Files|ConnectionWizard|gridFilter)\\.tsx?$`,
    `${ROUTE}(data|queries|sources|figures|search)\\.ts$`,
  ),
  "@access": any(
    "^packages/app/",
    `${SCREEN}(Access\\w*|Members|Groups|Roles|GiveAccess|GroupMemberSheet|EndUsers|SingleSignOn|ApproveLink|AgentAccess|OfferToAgent|ResetPassword|Provisioning|TenantPowers|SignIn|FlowApproval)\\.tsx?$`,
    `${ROUTE}(access|access-releases|approval-links|endusers|identity|sso|permissions|member-resets|auth)\\.ts$`,
  ),
  "@operate": any(
    // The worker, but for its reads of a data source, which are `@sources`'.
    "^packages/worker/(?!src/(source[\\w-]*|read-source|extract|reach|sqlserver-sign-in)\\.ts$)",
    `${SCREEN}(Operate|Audit|Runs|RunPage|RunCompare|RunAlert|Execution|Alerts|Release|Environments|Promotion\\w*|Drift|Git|GitSync|CancelOlder|RetryOnVersion|PublishEvent|Retention|Overview|runAgain)\\.tsx?$`,
    `${ROUTE}(execution|operations|batch|compare|alerts|environments|promotion-requests|drift|git|locations|pools|worker)\\.ts$`,
  ),
  "@instance": any(
    `${SCREEN}(Instance\\w*|Tenants|Tenant|TenantOverview|Branding|Domains|Account|NotFound)\\.tsx?$`,
    `${ROUTE}(instance|instance-accounts|instance-control|instance-settings|tenants|branding|health|terms)\\.ts$`,
  ),
  "@docs": any(
    "^packages/(docs|docs-engine|docs-site|markup)/",
    `${CONSOLE}(help|screens/docs)/`,
    `${ROUTE}(docs|product-docs)\\.ts$`,
  ),
  // The assistant's panel, its settings screen, the routes and kernel it calls, and the scripts
  // the scripted provider answers from (the instance reads them when the assistant is asked, not
  // when Fernhill is seeded).
  "@assistant": any(
    `${CONSOLE}assistant/`,
    `${SCREEN}AssistantSettings\\.tsx$`,
    `${ROUTE}assistant[\\w-]*\\.ts$`,
    "^apps/control-plane/src/kernel/assistant(\\.ts$|/)",
    "^examples/fernhill/setup/assistant-scripts/",
  ),
  // Pipelines (0.10): the console's pipelines folder and screens (models, the pipelines list,
  // lineage, a pipeline's page, run pages, a derived table's page), and the routes and kernel that serve them. The shared pieces are in
  // `kit/pipelines.tsx`, which reaches every spec as the rest of the kit does. Work with no
  // screen of its own (the runner, the change log, the CLI's SQL parser) reaches only the
  // pipelines specs that exercise it, through these paths, never every spec (#452).
  "@pipelines": any(
    `${CONSOLE}pipelines/`,
    `${SCREEN}(Pipeline\\w*|Model\\w*|DerivedTable\\w*)\\.tsx?$`,
    // The canvas the pipeline graph is drawn on, with the flows' (decision 0015).
    `${SCREEN}(CanvasFrame|FlowCanvas|FlowCanvasParts|flow/FlowMiniMap)\\.tsx$`,
    `${CONSOLE}flowCanvas\\.ts$`,
    `${ROUTE}(models|pipelines|pipeline-runs|model-runs|model-previews)\\.ts$`,
    // An extract's editor (#527): a source's tables and a preview, read by a worker, and the
    // table picker it shares with a data source's page.
    `${ROUTE}source-reads\\.ts$`,
    // A whole schema read in parts (#607), and kept as versions with what a change breaks (#597).
    `${ROUTE}source-schemas\\.ts$`,
    "^apps/control-plane/src/kernel/data/(source-descriptions|schema-reads|source-versions)\\.ts$",
    `${CONSOLE}kit/SourceTableList\\.tsx$`,
    // Queries' Save as a model (#678), on the SQL workbench it shares with the model editor
    // (`kit/SqlWorkbench.tsx`, in the kit, which reaches every spec): `model-editor.spec.ts`.
    `${SCREEN}Queries\\.tsx$`,
    // The SQL editor's completion keys (#633), checked in a model's SQL.
    `${CONSOLE}editor/completionKeys\\.ts$`,
    "^apps/control-plane/src/kernel/(models|pipelines|code-models)(\\.ts$|/)",
    // A backfill's range and slices (decision 0019 §6), and a model's partitions (decision 0021).
    "^apps/control-plane/src/kernel/(backfill|partitions)\\.ts$",
    // A derived table's build at deploy, and a model's run.
    "^apps/control-plane/src/kernel/data/(derived|model-run|landing|extract-run)\\.ts$",
    // Rows a worker lands for a model run, and the routes that take them (decision 0016).
    `${ROUTE}landing\\.ts$`,
  ),
  // Data sources (0.12, #602): what reads a source, by the instance or through a worker of its
  // pool, wherever it is shown. The source's screens (in `Data.tsx`, and its page under
  // `pipelines/`), the routes that bind, test, list, read and describe a source, the kernel that
  // reaches one and keeps its schema's versions, the connectors' readers (MySQL's and SQL Server's
  // dialects and sign-ins), and the worker's side of a source read. Before #602 the same code was
  // split over `@data`, `@pipelines` and `@operate`, so a change to a reader ran specs that never
  // touch a source and missed the ones that do. `routes/sources.ts` also serves files, so it stays
  // in `@data` too; the source table list and the source form are in `kit/`, which reaches every
  // spec, and the definitions in `packages/manifest/`, which does too.
  "@sources": any(
    `${SCREEN}Data\\.tsx$`,
    `${CONSOLE}pipelines/Source\\w*\\.tsx$`,
    `${ROUTE}(sources|source-reads|source-schemas)\\.ts$`,
    "^apps/control-plane/src/kernel/data/(sources(-[\\w-]+)?|source-[\\w-]+|schema-reads|health|entra|dialect|dialects/[\\w-]+)\\.ts$",
    "^packages/worker/src/(source[\\w-]*|read-source|extract|reach|sqlserver-sign-in)\\.ts$",
    // The databases the source specs make in MySQL and SQL Server.
    "^packages/db/src/testing-sources\\.ts$",
  ),
  // The polish specs measure every screen of the console, the assistant's dock among them with a
  // reply from the scripts.
  "@polish": any("^apps/console/", "^examples/fernhill/setup/assistant-scripts/"),
  // The specs that walk the seeded example.
  "@fernhill": any("^examples/fernhill/(?!setup/assistant-scripts/)"),
};

/** A spec's tags: those in its tests' titles, and in the titles of a suite it imports. */
export function specTags(file, dir = E2E) {
  const text = readFileSync(join(dir, file), "utf8");
  const suites = [...text.matchAll(/from "\.\/([\w.-]+\.suite\.ts)"/g)].map((m) => m[1]);
  const all = [text, ...suites.map((suite) => readFileSync(join(dir, suite), "utf8"))].join("\n");
  return new Set([...all.matchAll(/\s(@[a-z][a-z-]*)(?=["'`\s,)])/g)].map((m) => m[1]));
}

/** The specs that import a suite (`e2e/<name>.suite.ts`). */
function importers(suite, dir, specs) {
  return specs.filter((file) =>
    readFileSync(join(dir, file), "utf8").includes(`from "./${suite}"`),
  );
}

/**
 * What `changed` (paths from the repository's root) reaches: `all` when it reaches every spec,
 * else `specs`, and `why` for each path that reaches any.
 */
export function reach(changed, dir = E2E) {
  const specs = specFiles(dir);
  const tags = new Map(specs.map((file) => [file, specTags(file, dir)]));
  const reached = new Set();
  const why = [];
  let all = false;
  const take = (path, files, because) => {
    for (const file of files) reached.add(file);
    why.push(`${path}: ${because}`);
  };
  for (const path of changed.map((one) => one.trim()).filter(Boolean)) {
    // A unit test, outside the browser tests: the fast lane runs it as a unit test.
    if (!path.startsWith("e2e/") && /\.(test|suite)\.(ts|tsx|mjs)$|vitest\.setup\.ts$/.test(path)) {
      continue;
    }
    const everything = EVERYTHING.find(([patterns]) => patterns.some((one) => one.test(path)));
    if (everything) {
      all = true;
      why.push(`${path}: every spec, ${everything[1]}`);
      continue;
    }
    const e2e = path.match(/^e2e\/(.+)$/)?.[1];
    if (e2e !== undefined) {
      const own = e2e.match(/^(?:snapshots\/)?([\w.-]+\.spec\.ts)(?:\/|$)/)?.[1];
      if (own) {
        if (specs.includes(own)) take(path, [own], own);
      } else if (/^[\w.-]+\.suite\.ts$/.test(e2e)) {
        const files = importers(e2e, dir, specs);
        take(path, files, files.join(", "));
      } else if (e2e.startsWith("widget-frame-fixture/")) {
        take(path, ["widget-frame.spec.ts"], "widget-frame.spec.ts");
      } else if (e2e.startsWith("scenes/")) {
        take(path, ["screenshots.spec.ts"], "screenshots.spec.ts");
      } else if (e2e.endsWith(".md")) {
        // The README.
      } else {
        all = true;
        why.push(`${path}: every spec, a helper of the browser tests`);
      }
      continue;
    }
    const hit = Object.entries(TAGS)
      .filter(([, patterns]) => patterns.some((one) => one.test(path)))
      .map(([tag]) => tag);
    if (path.startsWith("apps/console/") && hit.every((tag) => tag === "@polish")) {
      all = true;
      why.push(`${path}: every spec, a part of the console that no area claims`);
      continue;
    }
    if (hit.length === 0) continue;
    const files = specs.filter((file) => hit.some((tag) => tags.get(file)?.has(tag)));
    take(path, files, `${hit.join(" ")} (${files.length} specs)`);
  }
  return { all, specs: all ? specs : [...reached].sort(), why };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const changed = readFileSync(0, "utf8").split("\n");
  console.log(JSON.stringify(reach(changed)));
}
