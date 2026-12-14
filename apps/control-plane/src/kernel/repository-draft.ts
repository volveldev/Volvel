/**
 * A draft that moves a resource from the repository and keeps it the repository's (decision 0031,
 * section 9). The console cannot change the repository's files or its TypeScript, so a folder's
 * move saves, for a resource the repository defines, a draft that changes its path, and the
 * references in it that name a moved path, and nothing else. Deployed, the repository's manifest
 * is carried at the new path with its key, its code and its export as they were, and it stays
 * `ownership: code`. Its body says so with one field that no kind's schema has.
 */
export const REPOSITORY_MARK = "~repository";

/** What the mark says: the path the resource had when its move was drafted. */
export interface RepositoryMark {
  from: string;
}

/** Whether a draft's body keeps its resource the repository's. */
export const keepsRepository = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  typeof (body as Record<string, unknown>)[REPOSITORY_MARK] === "object";

/** The mark of a draft that keeps its resource the repository's. */
export const repositoryMarkOf = (body: unknown): RepositoryMark | undefined =>
  keepsRepository(body)
    ? ((body as Record<string, unknown>)[REPOSITORY_MARK] as RepositoryMark)
    : undefined;

/** A draft's body without the mark: the body the resource has once it is deployed. */
export function withoutMark<T>(body: T): T {
  if (!keepsRepository(body)) return body;
  const { [REPOSITORY_MARK]: _mark, ...rest } = body as Record<string, unknown>;
  return rest as T;
}

/** A body with the mark. */
export const marked = (
  body: Record<string, unknown>,
  mark: RepositoryMark,
): Record<string, unknown> => ({ ...withoutMark(body), [REPOSITORY_MARK]: mark });
