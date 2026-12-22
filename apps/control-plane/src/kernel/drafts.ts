/**
 * Saving a draft as someone, with every check the editors' save makes, in one place (#266,
 * POLISH-013): `PUT …/drafts/*` and the assistant's draft tools both call `saveDraftAs`, so a
 * tool can never skip a check the editor's save makes. And what deploying would do, found by a
 * dry run that is always taken back (`previewDrafts`): the one way the assistant reaches the
 * deploy code.
 */
import { FOLDER_KIND, isFeedbackTable } from "@volvel/docs-engine";
import { type DashboardBody, type InterfaceBody, isCodeModel, MODEL_KIND } from "@volvel/manifest";
import { deployDrafts, deriveSchemas, isCodeKind, saveDraft } from "./authoring.js";
import { forbidden, HttpError } from "./errors.js";
import type { RequestContext, WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { requireStanding } from "./pages/standing.js";
import { dashboardProblems, interfaceProblems } from "./pages.js";

/** What saving a draft needs of whoever saves it: who they are, what they may do, the write path. */
export type DraftCaller = Pick<RequestContext, "principal" | "allowed" | "authorize" | "mutate">;

/**
 * The kinds someone may write and deploy who holds nothing wider: whoever
 * maintains interfaces, and whoever writes documentation. Each is held to
 * its own kind and to an app that serves it. Never code.
 */
export interface Held {
  interface: boolean;
  doc: boolean;
}

export const fitsHeld = (held: Held, kind: string, body: unknown, path: string): boolean => {
  const app = kind === "app" ? (body as { interface?: unknown; docs?: unknown } | null) : null;
  return (
    (held.interface && (kind === "interface" || typeof app?.interface === "string")) ||
    // The one table a writer of documentation drafts and deploys: the workspace's table of
    // its sites' answers, with exactly its columns. Drafting and deploying share this check.
    (held.doc &&
      (kind === "doc" || typeof app?.docs === "string" || isFeedbackTable(kind, path, body)))
  );
};

/** A text matched as itself in a LIKE pattern: `_` and `%` are not wildcards in it. */
const literal = (text: string) => text.replace(/[\\%_]/g, (one) => `\\${one}`);

/**
 * Whether a folder's file (`<folder>/folder`) is documentation's: its folder holds a page,
 * deployed or drafted, or one of `pages`, made in the same batch. A writer of documentation writes
 * the files of folders of pages and of no other folder (decision 0031).
 */
async function holdsPages(
  kernel: Kernel,
  workspace: WorkspaceRef,
  path: string,
  pages: readonly string[],
): Promise<boolean> {
  if (!path.endsWith("/folder")) return false;
  const folder = path.slice(0, -"/folder".length);
  if (pages.some((one) => one.startsWith(`${folder}/`))) return true;
  const under = `${literal(folder)}/%`;
  const [live, draft] = await Promise.all([
    kernel.db
      .selectFrom("resource")
      .select("id")
      .where("workspace_id", "=", workspace.id)
      .where("kind", "=", "doc")
      .where("path", "like", under)
      .executeTakeFirst(),
    kernel.db
      .selectFrom("resource_draft")
      .select("key")
      .where("workspace_id", "=", workspace.id)
      .where("kind", "=", "doc")
      .where("deleted", "=", false)
      .where("path", "like", under)
      .executeTakeFirst(),
  ]);
  return live !== undefined || draft !== undefined;
}

/**
 * `fitsHeld`, and a folder's file for a writer of documentation when the folder holds pages.
 * `pages` are pages saved in the same batch, which may be the folder's first.
 */
export async function fitsHeldAt(
  kernel: Kernel,
  workspace: WorkspaceRef,
  held: Held,
  input: { kind: string; body: unknown; path: string },
  pages: readonly string[] = [],
): Promise<boolean> {
  if (fitsHeld(held, input.kind, input.body, input.path)) return true;
  return (
    held.doc &&
    input.kind === FOLDER_KIND &&
    (await holdsPages(kernel, workspace, input.path, pages))
  );
}

/**
 * Whether someone holds `needs` in the workspace (`full`), or only one of the narrow
 * permissions, which holds them to the kinds in `held`. Refuses, in the words every other route
 * uses, someone who holds neither.
 */
export async function enterDrafts(
  caller: Pick<DraftCaller, "allowed" | "authorize">,
  workspace: WorkspaceRef,
  needs: "resource:read" | "resource:write" | "deployment:write",
): Promise<{ full: boolean; held: Held }> {
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const everything = { interface: true, doc: true };
  if (await caller.allowed(needs, at)) return { full: true, held: everything };
  const verb = needs.endsWith(":read") ? "read" : "write";
  const held = {
    interface: await caller.allowed(`interface:${verb}`, at),
    doc: await caller.allowed(`doc:${verb}`, at),
  };
  if (held.interface || held.doc) return { full: false, held };
  await caller.authorize(needs, at);
  return { full: true, held: everything };
}

/** Whether what is at a path now, deployed or drafted, is of a kind the caller is held to. */
export async function screenAt(
  kernel: Kernel,
  workspace: WorkspaceRef,
  path: string,
  held: Held,
): Promise<boolean | null> {
  const { db } = kernel;
  const [live, draft] = await Promise.all([
    db
      .selectFrom("resource")
      .select(["kind", "body"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst(),
    db
      .selectFrom("resource_draft")
      .select(["kind", "body", "deleted"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst(),
  ]);
  if (!live && !draft) return null;
  const liveOk = !live || (await fitsHeldAt(kernel, workspace, held, { ...live, path }));
  // A draft that removes something says nothing of what it is. What it removes does.
  const draftOk =
    !draft ||
    (draft.deleted ? liveOk : await fitsHeldAt(kernel, workspace, held, { ...draft, path }));
  return liveOk && draftOk;
}

/** Writing code needs its own permission, and the tenant's switch to be on. */
export async function mayWriteCode(
  kernel: Kernel,
  caller: Pick<DraftCaller, "authorize">,
  workspace: WorkspaceRef,
): Promise<void> {
  await caller.authorize("code:write", {
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
  });
  const tenant = await kernel.db
    .selectFrom("tenant")
    .select("console_code")
    .where("id", "=", workspace.tenantId)
    .executeTakeFirstOrThrow();
  if (!tenant.console_code) {
    throw new HttpError(
      403,
      "console_code_off",
      "Writing code in the console is turned off for this tenant. Code is deployed from its repository. Someone who may change the tenant can turn it on under Repository.",
    );
  }
}

/** A draft to save, as `PUT …/drafts/*` takes it once its address and body are read. */
export interface DraftSave {
  path: string;
  kind: string;
  schemaVersion: number;
  body: Record<string, unknown>;
  deleted?: boolean | undefined;
  revision?: number | undefined;
  create?: boolean | undefined;
  /** The path the resource is to have, when it is not `path`: a rename. */
  moveTo?: string | undefined;
  title?: string | null | undefined;
  /**
   * Whether a worker reads a script's or a code model's input and output from its code now
   * (step 5), which runs the code. The editor's save does; the assistant's does only once a person
   * confirmed it on its card. Left out, it does.
   */
  readCode?: boolean | undefined;
}

/**
 * Whether `caller` may write this draft: `resource:write`, or `interface:write` or `doc:write`
 * for the kinds they hold, both at the path and in the body (#376: the assistant's draft tool
 * asks this before it proposes, and the save asks it again). `full` is the wide permission.
 */
export async function mayDraft(
  kernel: Kernel,
  caller: Pick<DraftCaller, "allowed" | "authorize">,
  workspace: WorkspaceRef,
  input: Pick<DraftSave, "path" | "kind" | "body" | "deleted">,
): Promise<{ full: boolean }> {
  const { full, held } = await enterDrafts(caller, workspace, "resource:write");
  if (!full) {
    const there = await screenAt(kernel, workspace, input.path, held);
    const theirs = input.deleted
      ? there === true
      : await fitsHeldAt(kernel, workspace, held, input);
    if (!theirs || there === false) throw forbidden("resource:write");
  }
  return { full };
}

/**
 * Saves a draft as `caller`, with every check the editor's save makes, in its order:
 *
 * 1. `resource:write`, or `interface:write` or `doc:write` alone for those kinds;
 * 2. `code:write` and the tenant's switch for a script, connector, trigger source or code model;
 * 3. the standing check: no SQL, data source or access the caller does not hold;
 * 4. `saveDraft`, through the caller's write path: a dev workspace, not `core/`, `path_taken`,
 *    the kind's schema, and the revision;
 * 5. for a script, a worker reads its input and output, and for a code model its output
 *    (`schemaTaskId`), unless `readCode` is false; for an interface or a dashboard, what is wrong
 *    with it is returned.
 */
export async function saveDraftAs(
  kernel: Kernel,
  caller: DraftCaller,
  workspace: WorkspaceRef,
  input: DraftSave,
) {
  const { full } = await mayDraft(kernel, caller, workspace, input);
  if (isCodeKind(input.kind, input.body)) await mayWriteCode(kernel, caller, workspace);
  await requireStanding(kernel, caller, workspace, [
    { kind: input.kind, path: input.path, body: input.body, deleted: input.deleted },
  ]);
  const saved = await caller.mutate((trx, audit) =>
    saveDraft(kernel, trx, audit, workspace, caller.principal, {
      kind: input.kind,
      schemaVersion: input.schemaVersion,
      body: input.body,
      deleted: input.deleted,
      revision: input.revision,
      create: input.create,
      renameDashboards: full,
      alone: true,
      path: input.path,
      ...(input.moveTo !== undefined ? { moveTo: input.moveTo } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
    }),
  );
  const schemaTaskId =
    (input.kind === "script" || (input.kind === MODEL_KIND && isCodeModel(input.body))) &&
    !input.deleted &&
    input.readCode !== false
      ? await deriveSchemas(kernel, workspace, caller.principal, saved.draft)
      : undefined;
  const problems = input.deleted
    ? undefined
    : input.kind === "interface"
      ? await interfaceProblems(kernel, workspace, saved.draft.body as unknown as InterfaceBody)
      : input.kind === "dashboard"
        ? await dashboardProblems(kernel, workspace, saved.draft.body as unknown as DashboardBody)
        : undefined;
  return {
    ...saved,
    ...(schemaTaskId ? { schemaTaskId } : {}),
    ...(problems ? { problems } : {}),
  };
}

/** Thrown inside the dry run, so that nothing it did is kept. */
export class DryRun extends Error {}

/** What deploying the drafts would do: `possible`, the refusal, or the summary. */
export interface Preview {
  possible: boolean;
  refusal: { code: string; detail: string; errors: { path: string; message: string }[] } | null;
  summary: Awaited<ReturnType<typeof deployDrafts>>["summary"] | null;
}

/**
 * What deploying the drafts (`paths`, or every one) would do, found by deploying them in a
 * transaction that is always taken back: exactly what a deploy would refuse, without deploying.
 * The caller's standing is checked as a deploy checks it. Whether they may ask at all is the
 * caller's to check (`deployment:read`).
 */
export async function previewDrafts(
  kernel: Kernel,
  caller: Pick<DraftCaller, "principal" | "authorize" | "mutate">,
  workspace: WorkspaceRef,
  paths?: readonly string[],
): Promise<Preview> {
  let summary: Preview["summary"] | undefined;
  try {
    // What a deploy would refuse the caller for SQL or a data source's table, this says too.
    let pending = kernel.db
      .selectFrom("resource_draft")
      .select(["kind", "path", "body", "deleted"])
      .where("workspace_id", "=", workspace.id);
    if (paths) pending = pending.where("path", "in", paths);
    await requireStanding(kernel, caller, workspace, await pending.execute(), {
      deploying: true,
    });
    await caller.mutate(async (trx, audit) => {
      summary = (
        await deployDrafts(kernel, trx, audit, workspace, caller.principal, {
          paths: paths ? [...paths] : undefined,
        })
      ).summary;
      throw new DryRun();
    });
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      return {
        possible: false,
        refusal: { code: error.problemCode, detail: error.message, errors: error.issues ?? [] },
        summary: null,
      };
    }
    if (!(error instanceof DryRun)) throw error;
  }
  return { possible: true, refusal: null, summary: summary ?? null };
}
