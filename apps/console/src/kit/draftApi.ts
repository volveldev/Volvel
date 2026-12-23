import { ApiError, api } from "../api.ts";

/**
 * What every save of a draft says about the draft it is based on. The server holds each kind to
 * it: a save over a draft names the revision it saw, a first draft over a deployed resource
 * names none, a new resource says `create`, and anything else is refused as `draft_changed`
 * instead of replacing what someone else saved.
 */
export type DraftBase =
  /** The draft that was open, at this revision. */
  | { revision: number }
  /** Something new: refused when the path is held by a draft or a resource. */
  | { create: true }
  /** There was no draft: this makes the first one over what is deployed. */
  | { first: true };

/** A draft as the server holds it. */
export interface DraftRead<B = Record<string, unknown>> {
  path: string;
  kind: string;
  schemaVersion: number;
  revision: number;
  deleted: boolean;
  body: B;
  title?: string | null;
  /** The path the resource has now, when the draft renames it. */
  renamedFrom?: string;
  /** What deploying it does. A `create` or a `rename` has nothing deployed at its path yet. */
  change?: string;
  /** When it was last saved. */
  updatedAt?: string;
}

/** A draft as the list of drafts gives it. */
type DraftListed = Pick<DraftRead, "path" | "change"> & { kind?: string };

/** Whether the server refused a save because the draft is not the one the save was based on. */
export function isDraftClash(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === "draft_changed";
}

/** Nothing for an address that is not there; any other failure is thrown. */
function noneAt(error: unknown): undefined {
  if (error instanceof ApiError && error.status === 404) return undefined;
  throw error;
}

/**
 * The list's row of the draft at a path, or nothing when there is none. The list always answers,
 * so whether there is a draft is read from it: asking for a draft that is not there is a 404, which
 * the browser logs as an error on every load of an editor (#936). The path is looked for in the
 * answer too: a control plane from before 0.15.0 does not know `path` and lists every draft.
 */
export async function draftListed(root: string, path: string): Promise<DraftListed | undefined> {
  const list = await api
    .get<{ items?: DraftListed[] } | null>(`${root}/drafts?path=${encodeURIComponent(path)}`)
    .catch(noneAt);
  return list?.items?.find((one) => one.path === path);
}

/**
 * The draft at a path as it is now, or nothing when there is none. For an editor of one `kind`, the
 * draft of another kind is not there.
 */
export async function readDraft<B = Record<string, unknown>>(
  root: string,
  path: string,
  kind?: string,
): Promise<DraftRead<B> | undefined> {
  const listed = await draftListed(root, path);
  if (!listed || isOther(listed, kind)) return undefined;
  // Deployed or discarded since the list was read: there is none.
  return api.get<DraftRead<B>>(`${root}/drafts/${path}`).catch(noneAt);
}

/** Whether what is at a path is of another kind than the one asked for. */
const isOther = (found: { kind?: string }, kind: string | undefined) =>
  kind !== undefined && found.kind !== undefined && found.kind !== kind;

/**
 * What is deployed at a path, for an editor of one kind. A resource of another kind is not there
 * for that editor, and is refused in the server's words for a path that holds nothing.
 */
export async function readResource<T>(root: string, path: string, kind: string): Promise<T> {
  const found = await api.get<T & { kind?: string }>(`${root}/resources/${path}`);
  if (isOther(found, kind)) throw new ApiError(404, { detail: "The resource was not found." });
  return found;
}

/**
 * What is deployed at a path, or nothing. `draft` is the draft there, if any: one that is new, or
 * that moves a resource to this path, says that nothing is deployed here, so nothing is asked.
 */
export async function readDeployed<T>(
  root: string,
  path: string,
  draft: Pick<DraftRead, "change"> | undefined,
): Promise<T | undefined> {
  if (draft?.change === "create" || draft?.change === "rename") return undefined;
  return api.get<T>(`${root}/resources/${path}`).catch(noneAt);
}

/** What goes in a save's body to say which draft it is based on. */
export const baseOf = (base: DraftBase) =>
  "revision" in base ? { revision: base.revision } : "create" in base ? { create: true } : {};

/**
 * The one way the console saves a draft: the same body the server takes, with the draft it is
 * based on. A conflict is thrown as an `ApiError` that `isDraftClash` knows.
 */
export function putDraft<R = DraftRead>(
  root: string,
  path: string,
  payload: {
    kind: string;
    schemaVersion: number;
    body: Record<string, unknown>;
    deleted?: boolean;
    path?: string;
    title?: string | null;
    renameDashboards?: boolean;
  },
  base: DraftBase,
): Promise<R> {
  return api.put<R>(`${root}/drafts/${path}`, { ...payload, ...baseOf(base) });
}

/**
 * For a button that acts on a resource once, without an editor holding its draft: it reads the
 * draft there is at that moment and bases the save on it, or on none. A draft that someone saves
 * between the read and the save is still a conflict.
 */
export async function putOnDraftNow<R = DraftRead>(
  root: string,
  path: string,
  payload: Parameters<typeof putDraft>[2],
): Promise<R> {
  const now = await readDraft(root, path);
  return putDraft<R>(root, path, payload, now ? { revision: now.revision } : { first: true });
}
