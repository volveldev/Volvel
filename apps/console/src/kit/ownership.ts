/**
 * The words for who owns a resource, in one place. A resource is owned as **Files**, which the
 * console and the repository both edit (the YAML files of a repository, and what is made in the
 * console), or as **Code**, a TypeScript definition that is changed in the repository only. The
 * docs use the same two words.
 */

export type Ownership = "ui" | "code";

/** Where a thing is kept, as its badge says it (#402): the console, or the tenant's repository. */
export type OwnedIn = "console" | "repository";

/** "In the console", "In the repository": the one wording of where a thing is kept. */
export const ownedInWord = (place: OwnedIn): string =>
  place === "repository" ? "In the repository" : "In the console";

/**
 * Where a resource is kept, from its `ownership`: one defined in code is in the repository, and
 * one managed as files was made, or is changed, in the console. A model says where it was last
 * deployed from (#485): the server's `keptIn`, given here, is the answer when it is known.
 */
export const ownedIn = (ownership: string, keptIn?: OwnedIn | undefined): OwnedIn =>
  keptIn ?? (ownership === "code" ? "repository" : "console");

/** What a "Managed in" label says. */
export const ownershipWord = (ownership: string): "Files" | "Code" =>
  ownership === "code" ? "Code" : "Files";

/** A sentence that follows a label, or a heading, when there is room for it. */
export const ownershipSentence = (ownership: string, past = false): string =>
  `${past ? "Was managed" : "Managed"} as ${ownership === "code" ? "code" : "files"}.`;

/** What each word means, for a place that can explain it. */
export const ownershipMeaning = (ownership: string): string =>
  ownership === "code"
    ? "Defined in TypeScript in the repository. Change it there and deploy."
    : "Files, edited in the console and in the repository. A deploy of the repository is refused if the console changed it since the last volvel pull.";

// The words of taking a resource over are in kit/ReadOnlyBar.tsx: the thin bar and its confirm (#679).
