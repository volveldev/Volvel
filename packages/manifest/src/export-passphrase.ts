/**
 * How the passphrase of a tenant's export travels to an import: in a header, because the body is
 * the file. A header holds only Latin-1 and loses the spaces at its ends, and an export takes any
 * text. So the passphrase is percent-encoded, in a header of its own.
 */
export const PASSPHRASE_HEADER = "x-export-passphrase-encoded";
/** What command lines before 0.15.0 send: the passphrase as it is. */
export const PLAIN_PASSPHRASE_HEADER = "x-export-passphrase";

/** The headers that carry a passphrase, none when there is none. */
export function passphraseHeaders(passphrase: string): Record<string, string> {
  if (passphrase === "") return {};
  return {
    // Half of a character pair cannot be encoded. The export reads it as U+FFFD, and so does this.
    [PASSPHRASE_HEADER]: encodeURIComponent(passphrase.toWellFormed()),
    // An instance before 0.15.0 reads only the plain header, which carries such text whole.
    ...(/^[!-~\u00a1-\u00ff]([ -~\u00a0-\u00ff]*[!-~\u00a1-\u00ff])?$/.test(passphrase)
      ? { [PLAIN_PASSPHRASE_HEADER]: passphrase }
      : {}),
  };
}

/** The passphrase that a request's headers carry, or undefined. Throws when it is not encoded well. */
export function passphraseOf(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): string | undefined {
  const encoded = headers[PASSPHRASE_HEADER];
  if (typeof encoded === "string" && encoded !== "") return decodeURIComponent(encoded);
  const plain = headers[PLAIN_PASSPHRASE_HEADER];
  return typeof plain === "string" && plain !== "" ? plain : undefined;
}
