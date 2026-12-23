import type { BundleManifest } from "../bundle.js";

/**
 * The bugs the property tests found that are not fixed yet, each by its issue, and what a resource
 * looks like that shows it. The properties run without those resources (`sound`), and once more
 * with only them in a test that is skipped until its issue is closed. To fix one: take its line
 * out, and the skipped test with it. None is open now.
 */
export const KNOWN: Record<number, (manifest: BundleManifest) => boolean> = {};

/** A resource that shows none of the bugs in `KNOWN`. */
export const sound = (manifest: BundleManifest): boolean =>
  !Object.values(KNOWN).some((shows) => shows(manifest));
