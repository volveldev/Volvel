/**
 * What the assistant masks, and by which workspace's values.
 *
 * - A tool's answer is masked by the values of the workspace it read, whenever the tool read it:
 *   its own permission check is what lets the person read that workspace's data at all.
 * - What the model writes, and what a conversation holds, are masked by the values of every
 *   workspace a tool read in it, whatever the person may read now: losing access to a workspace
 *   does not show what was masked. Each result keeps the ID of the workspace it read, so a
 *   renamed workspace, or another one open later, changes nothing.
 * - A result kept before results said which workspace they read is taken to have read every
 *   workspace of the tenant: the messages up to it (`keptBefore`) are masked by all of them. What
 *   is written after it, and a refusal, are masked only by the workspaces results name.
 * - What the person typed is theirs: it is kept, sent and shown as they typed it. A workspace a
 *   tool did not read in the conversation does not mask the model's echo of it, so a conversation
 *   shows what was typed as it was typed, whatever a workspace the person cannot read holds.
 */
import type { JSONValue, Part } from "@volvel/assistant";
import type { Db } from "../audit.js";
import { maskedParts } from "../conversations.js";
import { joinKnown, type Known } from "../execution/redact.js";
import { heldKnown } from "../execution/served.js";
import type { Kernel } from "../kernel.js";

/** A workspace a call or a message names: by slug, by ID, or the one open (neither). */
export interface WorkspaceKey {
  slug?: string | undefined;
  id?: string | undefined;
}

export interface Masking {
  /** The ID of the workspace a key names, when it is one of the tenant's. */
  idOf(workspace: WorkspaceKey): Promise<string | undefined>;
  /** The values of one workspace of the tenant; none where there is no such workspace. */
  of(workspace: WorkspaceKey): Promise<Known>;
  /** The values of the workspaces the results of a conversation name (`workspacesIn`). */
  ofRead(read: WorkspacesRead): Promise<Known>;
  /** The values of the workspaces the results of a kept conversation of the tenant name. */
  ofConversation(conversationId: string): Promise<Known>;
  /** The values of every workspace of the tenant: for the messages `keptBefore` counts. */
  ofTenant(): Promise<Known>;
}

/** The workspace a call's input names (`workspace`, by slug), or the one open. */
export function workspaceOfCall(
  input: JSONValue | Record<string, unknown> | undefined,
): WorkspaceKey {
  const named =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>).workspace
      : undefined;
  return typeof named === "string" ? { slug: named } : {};
}

/** The keys a tool's refusal holds (`refusalOf`): its words, and what it says to the model. */
const REFUSAL_KEYS = new Set(["error", "problems", "guidance"]);

/**
 * Whether a result is a tool's refusal (its permission check, a bad input, nothing found): the
 * tool read nothing. A tool that read and then failed (a run that failed) did read.
 */
export function isRefusal(result: { content: JSONValue; isError: boolean }): boolean {
  const { content } = result;
  return (
    result.isError &&
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    typeof (content as Record<string, unknown>).error === "string" &&
    Object.keys(content).every((key) => REFUSAL_KEYS.has(key))
  );
}

/** The workspaces a tool read in a conversation, by ID. */
export interface WorkspacesRead {
  ids: Set<string>;
}

/** The workspaces a tool read, as a conversation's results say (`ToolResultPart.workspaceId`). */
export function workspacesIn(parts: Iterable<Part>): WorkspacesRead {
  const read: WorkspacesRead = { ids: new Set() };
  addRead(read, parts);
  return read;
}

/** Adds to `read` the workspaces the results of `parts` read. */
export function addRead(read: WorkspacesRead, parts: Iterable<Part>) {
  for (const part of parts) {
    if (part.type === "tool_result" && typeof part.workspaceId === "string") {
      read.ids.add(part.workspaceId);
    }
  }
}

/**
 * The parts of a message `keptBefore` counts, masked: by `tenant`, every workspace of the tenant,
 * but a refusal, which read nothing and may repeat what the model typed, by `read` only.
 */
export function maskedBefore<T extends Part>(parts: T[], tenant: Known, read: Known): T[] {
  const masked = maskedParts(parts, tenant);
  return masked.map((part, index) => {
    const kept = parts[index] as T;
    return kept.type === "tool_result" && isRefusal(kept)
      ? (maskedParts([kept], read)[0] as T)
      : part;
  });
}

/**
 * How many of a conversation's messages, from the first, were kept before results said which
 * workspace they read: up to the last result that does not say. 0 when every result says.
 */
export function keptBefore(messages: readonly { parts: readonly Part[] }[]): number {
  let end = 0;
  for (const [index, message] of messages.entries()) {
    const before = message.parts.some(
      (part) => part.type === "tool_result" && part.workspaceId === undefined && !isRefusal(part),
    );
    if (before) end = index + 1;
  }
  return end;
}

/**
 * The masking of one tenant's assistant, with `current` the workspace open (by its ID and slug).
 * A workspace is looked up once, and only within the tenant.
 */
export function maskingFor(
  kernel: Kernel,
  db: Db,
  tenantId: string,
  current: { id: string; slug: string } | undefined,
): Masking {
  const places = new Map<string, Promise<string | undefined>>();
  /** The workspace's ID, when it is one of the tenant's. */
  const idOf = (key: WorkspaceKey): Promise<string | undefined> => {
    const name =
      key.id !== undefined ? `id:${key.id}` : key.slug !== undefined ? `slug:${key.slug}` : "";
    let found = places.get(name);
    if (!found) {
      found = (async () => {
        let query = db.selectFrom("workspace").select("id").where("tenant_id", "=", tenantId);
        if (key.id !== undefined) query = query.where("id", "=", key.id);
        else if (key.slug === undefined || key.slug === current?.slug) {
          if (!current) return undefined;
          query = query.where("id", "=", current.id);
        } else query = query.where("slug", "=", key.slug);
        return (await query.executeTakeFirst())?.id;
      })();
      places.set(name, found);
    }
    return found;
  };
  const ofIds = async (ids: Iterable<string>): Promise<Known> => {
    const held: Known[] = [];
    for (const id of new Set(ids)) {
      const workspaceId = await idOf({ id });
      if (workspaceId) held.push(await heldKnown(kernel, db, { tenantId, workspaceId }));
    }
    return joinKnown(...held);
  };
  const ofRead = (read: WorkspacesRead): Promise<Known> => ofIds(read.ids);
  return {
    idOf,
    ofRead,
    async ofTenant() {
      const all = await db
        .selectFrom("workspace")
        .select("id")
        .where("tenant_id", "=", tenantId)
        .execute();
      return ofIds(all.map((row) => row.id));
    },
    async ofConversation(conversationId) {
      const rows = await db
        .selectFrom("assistant_message")
        .select("parts")
        .where("conversation_id", "=", conversationId)
        .where("tenant_id", "=", tenantId)
        .execute();
      return ofRead(workspacesIn(rows.flatMap((row) => row.parts as Part[])));
    },
    async of(key) {
      const workspaceId = await idOf(key);
      return workspaceId ? heldKnown(kernel, db, { tenantId, workspaceId }) : [];
    },
  };
}
