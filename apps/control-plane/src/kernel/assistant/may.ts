/**
 * What the person may do, known before the assistant tries (#390): one reading of their roles in
 * the workspace they have open, from `authorize.ts`, that three things share (POLISH-013).
 *
 * - **The tool list.** A tool declares what it `needs`, and `assistantTools` leaves out a tool the
 *   person can never use here, as `decide_approval` has been left out for someone who may not
 *   decide. A new tool only declares its permission.
 * - **The summary in the instructions** (`permissionsText`): per area, yes, no, or only some paths,
 *   with the reason. It is made only of what the roles and the workspace say, so it is the same
 *   bytes for a whole conversation and keeps the provider's cache (#369), and changes only when the
 *   person's grants or the workspace change.
 * - **A path's answers** (`editAnswer`), for `describe` and `can_i`: may the person draft or
 *   delete it.
 *
 * None of it grants anything. Every tool still checks the person's permissions on every call, and
 * a refusal still returns the server's words; this only makes a refusal rare.
 */

import { isCodeKind } from "../authoring.js";
import { appFacing, explainAccess, grants } from "../authorize.js";
import { fitsHeld } from "../drafts.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { keptInOf } from "../resources.js";
import type { Caller } from "../tools/workspace-tools.js";

/**
 * What a tool needs of the person, in the workspace they have open. A tool that declares it is
 * left out of the list for someone who can never use it there. Nothing declared: always offered.
 */
export interface Needs {
  /** Each of these, held in the workspace. */
  all?: readonly string[];
  /** One of these is enough. */
  any?: readonly string[];
  /**
   * A grant on one script or flow is enough: the tool answers path by path, as `run`, `start` and
   * the cancels do. Otherwise the permission is needed across the workspace.
   */
  paths?: boolean;
  /** Only a development workspace takes it: drafts, and deleting (#381). */
  dev?: boolean;
  /** It writes code: the tenant's switch for code written in the console must be on too. */
  code?: boolean;
}

/**
 * One answer: yes, no with the reason, or only on some paths, named. A no for the want of a
 * permission names it in `lacks` too.
 */
export type Answer =
  | { may: "yes" }
  | { may: "no"; why: string; lacks?: string }
  | { may: "some"; paths: string[] };

/** A no for the want of one of `permissions`. */
const lacking = (permissions: readonly string[]): Answer => {
  const lacks = either(permissions) as string;
  return { may: "no", why: `it needs ${lacks}`, lacks };
};

/** The person's standing in one workspace, read once per reply. */
export interface Standing {
  workspace: WorkspaceRef;
  /** A development workspace: production takes no drafts. */
  dev: boolean;
  /** The tenant's switch for code written in the console. */
  consoleCode: boolean;
  /** Whether a permission is held across the workspace. */
  holds(permission: string): Promise<boolean>;
  /** The paths in the workspace where a grant on that path alone gives a permission, sorted. */
  pathsFor(permission: string): Promise<string[]>;
}

/** The workspace is production: what that refuses, in one set of words. */
const PRODUCTION = "this is a production workspace, which changes only by deploy and promotion";
const CODE_OFF = "the tenant turned off code written in the console";

/** `a`, `a` or `b`, `a`, `b` or `c`. */
const either = (names: readonly string[]) => {
  const coded = names.map((one) => `\`${one}\``);
  return coded.length > 1 ? `${coded.slice(0, -1).join(", ")} or ${coded.at(-1)}` : coded[0];
};

const read = new WeakMap<Caller, Map<string, Promise<Standing>>>();

/**
 * The person's standing in `workspace`, read once for each caller: the tool list, the summary
 * and every `describe` and `can_i` of a reply read the same answers.
 */
export function standingIn(kernel: Kernel, caller: Caller, workspace: WorkspaceRef) {
  let known = read.get(caller);
  if (!known) {
    known = new Map();
    read.set(caller, known);
  }
  let one = known.get(workspace.id);
  if (!one) {
    one = readStanding(kernel, caller, workspace);
    known.set(workspace.id, one);
    one.catch(() => known?.delete(workspace.id));
  }
  return one;
}

async function readStanding(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
): Promise<Standing> {
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const [place, tenant] = await Promise.all([
    kernel.db
      .selectFrom("workspace")
      .select("type")
      .where("id", "=", workspace.id)
      .executeTakeFirstOrThrow(),
    kernel.db
      .selectFrom("tenant")
      .select("console_code")
      .where("id", "=", workspace.tenantId)
      .executeTakeFirstOrThrow(),
  ]);
  const held = new Map<string, Promise<boolean>>();
  let sources: ReturnType<typeof explainAccess> | undefined;
  const { principal } = caller;
  const appOnly = principal.type === "end_user" || principal.appTenantId !== undefined;
  return {
    workspace,
    dev: place.type === "dev",
    consoleCode: tenant.console_code,
    holds(permission) {
      let one = held.get(permission);
      if (!one) {
        one = caller.allowed(permission, at);
        held.set(permission, one);
      }
      return one;
    },
    async pathsFor(permission) {
      // The same rows `check()` reads, as `explainAccess` gives them: a binding on one resource.
      sources ??= explainAccess(kernel.db, principal, workspace.tenantId);
      const paths = (await sources).flatMap((source) =>
        source.counts &&
        source.scope.type === "resource" &&
        source.scope.workspaceId === workspace.id &&
        grants(source.role.permissions, permission) &&
        !(appOnly && !appFacing(permission))
          ? [source.scope.path]
          : [],
      );
      return [...new Set(paths)].sort();
    },
  };
}

/** Whether the person may do what `needs` says, here: yes, some paths, or no and why. */
export async function answer(standing: Standing, needs: Needs): Promise<Answer> {
  if (needs.dev && !standing.dev) return { may: "no", why: PRODUCTION };
  const state = async (permission: string): Promise<Answer> => {
    if (await standing.holds(permission)) return { may: "yes" };
    const paths = needs.paths ? await standing.pathsFor(permission) : [];
    return paths.length > 0 ? { may: "some", paths } : lacking([permission]);
  };
  const some = new Set<string>();
  for (const permission of needs.all ?? []) {
    const one = await state(permission);
    if (one.may === "no") return one;
    if (one.may === "some") for (const path of one.paths) some.add(path);
  }
  if (needs.any && needs.any.length > 0) {
    const answers = await Promise.all(needs.any.map(state));
    if (!answers.some((one) => one.may === "yes")) {
      const paths = answers.flatMap((one) => (one.may === "some" ? one.paths : []));
      if (paths.length === 0) return lacking(needs.any);
      for (const path of paths) some.add(path);
    }
  }
  if (needs.code && !standing.consoleCode) return { may: "no", why: CODE_OFF };
  return some.size > 0 ? { may: "some", paths: [...some].sort() } : { may: "yes" };
}

/** The tools the person can ever use here: what a tool `needs`, held. Read once per reply. */
export async function usableTools<T extends { needs?: Needs | undefined }>(
  standing: Standing | undefined,
  tools: readonly T[],
): Promise<T[]> {
  if (!standing) return [...tools];
  const kept = await Promise.all(
    tools.map(async (tool) => !tool.needs || (await answer(standing, tool.needs)).may !== "no"),
  );
  return tools.filter((_, index) => kept[index]);
}

/**
 * The areas the summary says, in its order (#390). Each is what the tools of this milestone need,
 * so the summary and the tool list cannot part ways.
 */
const AREAS: readonly [string, Needs, { saidOnlyIfYes?: true }?][] = [
  ["read", { any: ["resource:read"], paths: true }],
  ["draft flows, tables, models, schedules and triggers", { all: ["resource:write"], dev: true }],
  ["draft scripts", { all: ["resource:write", "code:write"], dev: true, code: true }],
  ["draft pages and docs", { any: ["resource:write", "interface:write", "doc:write"], dev: true }],
  ["queries in SQL", { any: ["sql:read"] }],
  ["run scripts", { any: ["run:write"], paths: true }],
  ["start flows", { any: ["flow_run:write"], paths: true }],
  // A model run is asked of the whole workspace, as its route asks it (#409). Said only when held:
  // without it, `run` takes no model, so there is nothing to propose, and the summary stays
  // within its ceiling for someone who lacks the most.
  ["run models", { any: ["model_run:write"] }, { saidOnlyIfYes: true }],
  ["cancel runs", { any: ["run:write", "flow_run:write"], paths: true }],
  ["pause triggers", { any: ["trigger:write"] }],
  ["decide approvals", { any: ["approval:write"] }],
  ["data sources", { any: ["data_source:read"] }],
  // Binding a data source or a connection: `set_up_binding` (#379), offered with either; each kind
  // is checked again at the call.
  ["set up data sources and connections", { any: ["data_source:write", "connection:write"] }],
  ["own dashboards", { any: ["dashboard:write"] }],
  ["delete", { all: ["resource:write"], dev: true }],
];

/** How the summary starts: what it is, and that it is the person's roles now. */
const HEADING = "What the person may do here, by their roles now:";

/** The most paths an answer names; past it, how many, and `can_i` says which. */
const PATHS_NAMED = 4;

/**
 * What the person may do in the workspace, in a few lines for the instructions (#390): about 150
 * tokens. Grouped by answer, and the refusals by reason, so it stays short.
 */
export async function permissionsText(standing: Standing): Promise<string> {
  const answers = await Promise.all(AREAS.map(([, needs]) => answer(standing, needs)));
  const yes: string[] = [];
  const some: string[] = [];
  const lacks = new Map<string, string[]>();
  const no = new Map<string, string[]>();
  for (const [index, one] of answers.entries()) {
    const area = AREAS[index]?.[0] as string;
    if (one.may === "no" && AREAS[index]?.[2]?.saidOnlyIfYes) continue;
    if (one.may === "yes") yes.push(area);
    else if (one.may === "some") {
      const named =
        one.paths.length <= PATHS_NAMED
          ? one.paths.map((path) => `\`${path}\``).join(", ")
          : `${one.paths.length} paths`;
      some.push(`${area} (${named})`);
    } else if (one.lacks) lacks.set(one.lacks, [...(lacks.get(one.lacks) ?? []), area]);
    else no.set(one.why, [...(no.get(one.why) ?? []), area]);
  }
  if (yes.length === 0 && some.length === 0) {
    return `${HEADING} nothing. They hold no permission in this workspace.`;
  }
  const lines = [
    HEADING,
    yes.length > 0 ? `Yes: ${yes.join("; ")}.` : undefined,
    some.length > 0 ? `Only some paths: ${some.join("; ")}.` : undefined,
    lacks.size > 0
      ? `No, for want of: ${[...lacks].map(([permission, areas]) => `${permission} (${areas.join(", ")})`).join("; ")}.`
      : undefined,
    ...[...no].map(([why, areas]) => `No, as ${why}: ${areas.join("; ")}.`),
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

/** What is at a path, deployed or drafted, as `editAnswer` reads it. */
export interface AtPath {
  kind: string;
  body: unknown;
  path: string;
  /**
   * What is deployed there is kept in the repository, owned as code (#462): it is changed and
   * removed there. `file` is the file that defines it, when the bundle said.
   */
  inRepository?: { file?: string | undefined } | undefined;
  /**
   * A draft waits over it. Over one kept in the repository, that is a take-over a person began in
   * its editor: it is drafted like any other, and removed only once the take-over is deployed.
   */
  drafted?: boolean | undefined;
}

/** Whether what is deployed is kept in the repository (#462), and the file that defines it. */
export const inRepository = (
  live:
    | { ownership: string; meta?: { source?: { file?: string }; keptIn?: string } | null }
    | undefined,
): AtPath["inRepository"] =>
  live && keptInOf(live) === "repository" ? { file: live.meta?.source?.file } : undefined;

/**
 * Why a resource kept in the repository is not drafted or deleted here, in one set of words that
 * `describe`, `can_i` and the draft tool share (#462). The console's script editor says it as
 * "defined by the code in the tenant's repository, and is changed there".
 */
export function keptInRepository(
  action: "draft" | "delete",
  where: NonNullable<AtPath["inRepository"]>,
  subject = "it",
): string {
  const kept = where.file ? `the repository, in \`${where.file}\`` : "the repository";
  return action === "draft"
    ? `${subject} is kept in ${kept}, and is changed there and deployed`
    : `${subject} is kept in ${kept}, and is removed there`;
}

/**
 * Whether the person may draft, or delete, what is at a path (or make it, when nothing is there),
 * with the checks the editor's save makes, in its order (`saveDraftAs`): a development workspace,
 * a resource kept in the repository (#462), `resource:write` or the narrow `interface:write` or `doc:write` for their kinds, and code's own
 * permission and switch. What the draft holds, its SQL or data sources, is checked when it is
 * saved.
 */
export async function editAnswer(
  standing: Standing,
  action: "draft" | "delete",
  there: AtPath | undefined,
): Promise<Answer> {
  if (!standing.dev) return { may: "no", why: PRODUCTION };
  if (action === "delete" && !there) return { may: "no", why: "there is nothing at that path" };
  // No permission changes this answer: nobody drafts or deletes it here (#462).
  if (there?.inRepository && (action === "delete" || !there.drafted)) {
    return { may: "no", why: keptInRepository(action, there.inRepository) };
  }
  if (!(await standing.holds("resource:write"))) {
    const held = {
      interface: await standing.holds("interface:write"),
      doc: await standing.holds("doc:write"),
    };
    const fits = there
      ? fitsHeld(held, there.kind, there.body, there.path)
      : held.interface || held.doc;
    if (!fits) {
      return {
        may: "no",
        why:
          held.interface || held.doc
            ? `it needs \`resource:write\`: ${held.interface ? "`interface:write`" : "`doc:write`"} is held, which is for ${held.interface ? "interfaces and their apps" : "documentation"} only`
            : "it needs `resource:write`",
      };
    }
  }
  if (there && isCodeKind(there.kind, there.body)) {
    if (!(await standing.holds("code:write"))) return { may: "no", why: "it needs `code:write`" };
    if (!standing.consoleCode) return { may: "no", why: CODE_OFF };
  }
  return { may: "yes" };
}
