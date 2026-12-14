/**
 * The assistant proposes deleting a resource, and discarding a draft (#381, decision 0010, 3), in
 * the development workspace the person has open, as the person and through the code the editors
 * and the Deploy screen use.
 *
 * - `delete_resource` saves a draft that deletes a deployed resource (`saveDraftAs`, with every
 *   check the editors' save makes). Nothing is removed until a person deploys it: the assistant
 *   never deploys. The resource is found by its path, or a path it had (`resolveResource`).
 * - `discard_draft` discards a draft, as the Deploy screen's Delete draft does (`discardDraft`): the
 *   resource stays as it was last deployed, and the draft is kept in its earlier versions.
 *
 * Both have the effect `remove`: they wait on a card in both modes, Auto too (owner, 2026-12-03).
 * Both are offered only in a development workspace, to someone with `resource:write`. Neither
 * reaches a table's rows, a data source, a connection, a role or a binding.
 *
 * Before a card is drawn (`describe`), each checks what it can without writing, and the card
 * names what in the workspace names the resource, and how to bring it back. A refusal there is
 * the model's answer, and no card is drawn. At Do it, the draft must be the revision the card was
 * drawn over: someone who saved since is answered with the editor's `draft_changed` words.
 */
import type { JSONValue } from "@volvel/assistant";
import { namesPath } from "@volvel/manifest";
import { devWorkspace, discardDraft, isCodeKind } from "../authoring.js";
import { mayWriteCode, previewDrafts, saveDraftAs } from "../drafts.js";
import { conflict, forbiddenBecause, HttpError, notFound } from "../errors.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { requireStanding } from "../pages/standing.js";
import { resolveResource } from "../resolve.js";
import { deployScreen, refusalWords } from "./draft-tools.js";
import { inRepository, keptInRepository } from "./may.js";
import { kindWords } from "./screen.js";
import type { AssistantTool, Caller, Summary, ToolSource } from "./tools.js";

/**
 * The kinds the assistant may propose to delete. Not a connection, a data source, a role or a
 * binding (owner, #381): what reaches outside, or who may do what, is changed by a person.
 */
export const DELETABLE_KINDS = [
  "script",
  "flow",
  "table",
  "model",
  "query",
  "interface",
  "app",
  "dashboard",
  "doc",
  "schedule",
  "trigger",
  "event",
  "variable",
  "widget",
  "theme",
  "connector",
  "trigger_source",
] as const;

/** What every delete card says (POLISH-010): it waits for a deploy. */
export const UNTIL_DEPLOYED = "Nothing is removed until someone deploys it.";
/** How a deleted resource comes back, on every delete card. */
export const BRING_BACK =
  "To bring it back: delete this draft before it is deployed; once deployed, roll the workspace back to the version before.";
/** How a discarded draft comes back, on every discard card. */
export const KEPT_IN_HISTORY = "The draft stays in its history, and can be brought back.";

/** "`a`", "`a` and `b`", "`a`, `b` and 3 more". */
function named(names: string[], most = 5): string {
  const shown = names.slice(0, most).map((name) => `\`${name}\``);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length > 1
    ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`
    : (shown[0] ?? "");
}

const many = (word: string) => (word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`);

/** "the flows `a` and `b`, and the dashboard `c`": what names a path, kind by kind. */
export function namersWords(namers: { kind: string; path: string }[]): string {
  const byKind = new Map<string, string[]>();
  const sorted = [...namers].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path),
  );
  for (const one of sorted) byKind.set(one.kind, [...(byKind.get(one.kind) ?? []), one.path]);
  const groups = [...byKind].map(([kind, paths]) => {
    const word = kindWords(kind);
    return `the ${paths.length === 1 ? word : many(word)} ${named(paths)}`;
  });
  return groups.length > 1
    ? `${groups.slice(0, -1).join(", ")}, and ${groups.at(-1)}`
    : (groups[0] ?? "");
}

/** A sentence, with its first letter in capitals. */
const sentence = (text: string) => `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;

export const deleteTools: ToolSource = async (kernel, caller, workspace) => {
  if (!workspace) return [];
  // Only in a development workspace, to someone with resource:write: production changes by deploy
  // and promotion (owner, #381). Each tool `needs` it, and is left out otherwise (#390).
  return makeDeleteTools(kernel, caller, workspace).map(
    (tool): AssistantTool => ({ ...tool, needs: { any: ["resource:write"], dev: true } }),
  );
};

/** What a delete or discard card carries, for the save at Do it: the draft's revision it read. */
interface Removal {
  removes: "resource" | "draft";
  kind: string;
  path: string;
  revision: number | null;
}

export function makeDeleteTools(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
): AssistantTool[] {
  const { db } = kernel;
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };

  /** The checks every card makes first: a development workspace, and `resource:write`. */
  async function mayRemove() {
    await devWorkspace(db, workspace);
    if (!(await caller.allowed("resource:write", at))) {
      throw forbiddenBecause(
        `You may not delete resources or drafts in \`${workspace.slug}\`: that needs \`resource:write\`.`,
      );
    }
  }

  /** The draft at exactly this path: a draft is saved at the path it is to have. */
  const draftAt = (path: string) =>
    db
      .selectFrom("resource_draft")
      .select(["key", "kind", "path", "body", "deleted", "revision", "updated_at"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst();

  /**
   * What in the workspace names `path` now: what is deployed, with the drafts laid over it, less
   * what a draft deletes and the one at `path` itself (`key`).
   */
  async function namersOf(path: string, kind: string, key: string) {
    const [deployed, drafts] = await Promise.all([
      db
        .selectFrom("resource")
        .select(["key", "kind", "path", "body"])
        .where("workspace_id", "=", workspace.id)
        .execute(),
      db
        .selectFrom("resource_draft")
        .select(["key", "kind", "path", "body", "deleted"])
        .where("workspace_id", "=", workspace.id)
        .execute(),
    ]);
    const now = new Map(deployed.map((one) => [one.key, one]));
    for (const draft of drafts) {
      if (draft.deleted) now.delete(draft.key);
      else now.set(draft.key, draft);
    }
    now.delete(key);
    return [...now.values()]
      .filter((one) => namesPath(one.body, path, { widget: kind === "widget" }))
      .map((one) => ({ kind: one.kind, path: one.path }));
  }

  /** What names it, in a sentence for the card. */
  async function namedByWords(path: string, kind: string, key: string, deploying: boolean) {
    const namers = await namersOf(path, kind, key);
    if (namers.length === 0) return "Nothing else in the workspace names it.";
    const said = sentence(namersWords(namers));
    const verb = namers.length === 1 ? "names" : "name";
    return deploying
      ? `${said} ${verb} it: change ${namers.length === 1 ? "it" : "them"} before it is deployed.`
      : `${said} ${verb} it.`;
  }

  /** An app's pages, which go with it. */
  const pagesWords = (body: Record<string, unknown>) => {
    const pages = Array.isArray(body.pages) ? (body.pages as Record<string, unknown>[]) : [];
    if (pages.length === 0) return "";
    const names = pages.map((one) => String(one.title ?? one.id ?? "?"));
    return ` Its ${pages.length === 1 ? "page goes" : `${pages.length} pages go`} with it: ${named(names)}.`;
  };

  /** Checks a delete before it is proposed, and writes its card. */
  async function prepareDelete(input: Record<string, unknown>) {
    const kind = String(input.kind);
    const asked = String(input.path);
    await mayRemove();
    const word = kindWords(kind);
    const found = await resolveResource(db, workspace.id, asked, { kind });
    if (!found) {
      const draft = await draftAt(asked);
      if (draft && !draft.deleted && draft.kind === kind) {
        // A draft that renames a deployed one is only a draft here too: the deployed one keeps
        // its path when the draft is deleted (#780).
        const was = await db
          .selectFrom("resource")
          .select("path")
          .where("workspace_id", "=", workspace.id)
          .where("key", "=", draft.key)
          .executeTakeFirst();
        throw conflict(
          was
            ? `The ${word} \`${asked}\` is only a draft: it renames \`${was.path}\`. Delete the draft, and \`${was.path}\` stays as it is deployed.`
            : `The ${word} \`${asked}\` was never deployed: it is only a draft. Delete the draft instead.`,
        );
      }
      throw notFound(`A ${word} \`${asked}\` deployed in \`${workspace.slug}\``);
    }
    const resource = found.resource;
    const path = resource.path;
    // In the words `describe` and `can_i` say it in, before the delete is tried (#462).
    const kept = inRepository(resource);
    if (kept) {
      throw conflict(
        `${keptInRepository("delete", kept, `The ${word} \`${path}\``)}, unless a person takes it over in its editor first.`,
      );
    }
    const draft = await draftAt(path);
    // A draft that renames it is at its new path. Deleting it here would make a second draft of
    // one resource, which the save refuses (#780): the rename draft is deleted first.
    if (!draft) {
      const moved = await db
        .selectFrom("resource_draft")
        .select("path")
        .where("workspace_id", "=", workspace.id)
        .where("key", "=", resource.key)
        .executeTakeFirst();
      if (moved) {
        throw conflict(
          `A draft renames the ${word} \`${path}\` to \`${moved.path}\`. Delete that draft first, then delete \`${path}\`.`,
        );
      }
    }
    if (draft?.deleted) {
      throw conflict(
        `A draft already deletes the ${word} \`${path}\`. It is removed when someone deploys it.`,
      );
    }
    if (isCodeKind(kind, resource.body)) await mayWriteCode(kernel, caller, workspace);
    const body = resource.body as Record<string, unknown>;
    await requireStanding(kernel, caller, workspace, [{ kind, path, body, deleted: true }]);
    const renamed =
      found.via === "alias" ? ` \`${asked}\` was its path before it was renamed.` : "";
    const replaced = draft
      ? ` Its draft, revision ${draft.revision}, is replaced, and kept in its earlier versions.`
      : "";
    const pages = kind === "interface" ? pagesWords(body) : "";
    const rows =
      kind === "table"
        ? " Its rows are kept, retired, and come back if the table is deployed again."
        : kind === "model"
          ? " Its derived table and its rows stay, as every table's do: nothing writes them again."
          : "";
    const namedBy = await namedByWords(path, kind, resource.key, true);
    const removal: Removal = { removes: "resource", kind, path, revision: draft?.revision ?? null };
    return {
      removal,
      body,
      schemaVersion: resource.schema_version,
      summary: `Delete the ${word} \`${path}\`: save a draft that removes it. ${UNTIL_DEPLOYED}${renamed}${replaced}${pages}${rows} ${namedBy} ${BRING_BACK}`,
    };
  }

  /** Checks a discard before it is proposed, and writes its card. */
  async function prepareDiscard(input: Record<string, unknown>) {
    const path = String(input.path);
    await mayRemove();
    const draft = await draftAt(path);
    if (!draft) throw notFound(`A draft at \`${path}\` in \`${workspace.slug}\``);
    const word = kindWords(draft.kind);
    // What is deployed of the same resource, wherever its path is now: a draft may rename it.
    const deployed = await db
      .selectFrom("resource")
      .select(["path"])
      .where("workspace_id", "=", workspace.id)
      .where("key", "=", draft.key)
      .executeTakeFirst();
    let what: string;
    if (draft.deleted) {
      what = `Delete the draft that removes the ${word} \`${path}\`: it stays as it is deployed.`;
    } else if (deployed) {
      const moved = deployed.path !== path ? `, and keeps its path \`${deployed.path}\`` : "";
      what = `Delete the draft of the ${word} \`${path}\`, revision ${draft.revision}: it goes back to how it was last deployed${moved}.`;
    } else {
      const namedBy = await namedByWords(path, draft.kind, draft.key, false);
      what = `Delete the draft of the ${word} \`${path}\`, which was never deployed: it is no longer in the workspace. ${namedBy}`;
    }
    const removal: Removal = {
      removes: "draft",
      kind: draft.kind,
      path,
      revision: draft.revision,
    };
    return { removal, deployed: deployed !== undefined, summary: `${what} ${KEPT_IN_HISTORY}` };
  }

  /** The revision the card was drawn over, or what is there now when nothing was proposed. */
  const revisionOf = (proposal: unknown, now: Removal) => {
    const one = proposal as Partial<Removal> | undefined;
    return one && one.path === now.path && "revision" in one
      ? (one.revision ?? null)
      : now.revision;
  };

  const changedSince = () =>
    new HttpError(
      409,
      "draft_changed",
      "Someone else saved this draft after the card was drawn. Read it again, then propose the change again.",
    );

  const deleteResource: AssistantTool = {
    name: "delete_resource",
    effect: "remove",
    permission: "resource:write",
    description:
      "Saves a draft that deletes a deployed resource, for a person to deploy. Always asks. Not for rows, connections, data sources, roles or bindings. A resource that is only a draft: discard_draft.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: [...DELETABLE_KINDS] },
        path: { type: "string", minLength: 1, maxLength: 255 },
      },
      required: ["kind", "path"],
      additionalProperties: false,
    },
    describe: async (input): Promise<Summary> => {
      const prepared = await prepareDelete(input);
      return { summary: prepared.summary, diff: prepared.removal as unknown as JSONValue };
    },
    call: async (input, options) => {
      const prepared = await prepareDelete(input);
      const { kind, path } = prepared.removal;
      const revision = revisionOf(options?.proposal, prepared.removal);
      if (revision === null && prepared.removal.revision !== null) throw changedSince();
      const saved = await saveDraftAs(kernel, caller, workspace, {
        kind,
        schemaVersion: prepared.schemaVersion,
        path,
        body: prepared.body,
        deleted: true,
        ...(revision !== null ? { revision } : {}),
      });
      const preview = (await caller.allowed("deployment:read", at))
        ? await previewDrafts(kernel, caller, workspace, [path])
        : undefined;
      return {
        deletes: { kind, path, revision: saved.draft.revision },
        deployed: false,
        said: "Saved a draft that deletes it. Nothing is removed until someone deploys it from the Deploy screen.",
        ...(preview
          ? {
              deploy: preview.possible
                ? { possible: true }
                : {
                    possible: false,
                    refusal: preview.refusal?.detail ?? "",
                    errors: (preview.refusal?.errors ?? []).map((one) => refusalWords(one)),
                  },
            }
          : {}),
        link: deployScreen(workspace),
      } as JSONValue;
    },
  };

  const discard: AssistantTool = {
    name: "discard_draft",
    effect: "remove",
    permission: "resource:write",
    description:
      "Deletes the draft at a path, as the Deploy screen does: what is deployed stays. Always asks.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", minLength: 1, maxLength: 255 } },
      required: ["path"],
      additionalProperties: false,
    },
    describe: async (input): Promise<Summary> => {
      const prepared = await prepareDiscard(input);
      return { summary: prepared.summary, diff: prepared.removal as unknown as JSONValue };
    },
    call: async (input, options) => {
      const prepared = await prepareDiscard(input);
      const { kind, path } = prepared.removal;
      const revision = revisionOf(options?.proposal, prepared.removal);
      if (revision === null) throw changedSince();
      // The revision is checked by discardDraft under the workspace's hold, in the order every
      // draft write takes its locks.
      await caller.mutate((trx, audit) =>
        discardDraft(trx, audit, workspace, path, {
          revision,
          changed: changedSince,
        }),
      );
      return {
        discarded: { kind, path },
        stillDeployed: prepared.deployed,
        said: prepared.deployed
          ? "Draft deleted. What is deployed stays as it was. The draft stays in its history."
          : "Draft deleted. The draft stays in its history.",
        link: deployScreen(workspace),
      } as JSONValue;
    },
  };

  return [deleteResource, discard];
}
