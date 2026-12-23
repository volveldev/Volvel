import { createHash } from "node:crypto";

/** A short hash, so that the address changes with the logo. */
export const logoVersion = (key: string | null | undefined): string | null =>
  key ? createHash("sha256").update(key).digest("hex").slice(0, 12) : null;

/** The address of a logo with its version, or nothing when there is none. */
export const logoAddress = (path: string, key: string | null | undefined): string | undefined =>
  key ? `${path}?v=${logoVersion(key)}` : undefined;
