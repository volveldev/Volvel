/**
 * What changes when a logo does, from the key it is stored under (`…/logo-<id>`, new with each
 * upload). It goes into the logo's address (`?v=`), so that a browser that keeps the answer for
 * some minutes asks for the new image at once (#1051).
 */
export const logoVersion = (key: string | null | undefined): string | null =>
  key ? key.slice(key.lastIndexOf("logo-") + "logo-".length) : null;

/** The address of a logo with its version, or nothing when there is none. */
export const logoAddress = (path: string, key: string | null | undefined): string | undefined =>
  key ? `${path}?v=${logoVersion(key)}` : undefined;
