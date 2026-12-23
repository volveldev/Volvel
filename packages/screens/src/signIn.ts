/** What the server answers a person it does not know: sign in, you may not, or there is no such thing. */
const UNKNOWN = new Set([401, 403, 404]);

/** How long an answer that someone is signed in serves the widgets of a page. */
const ONE_ANSWER_MS = 10_000;

/**
 * Tells a refusal from a sign-in that is over. The server does not say to someone it does not know
 * that an app is there: after a sign-in ended, its reads answer 404. So who is signed in is asked.
 * Gives the status to go on with: 401 when nobody is signed in any more, else the one it was given.
 */
export function signInWatch({
  signedIn,
  isSignedIn,
  onEnded,
}: {
  /** Whether someone was signed in when the page was opened: for a guest, nothing ends. */
  signedIn: boolean;
  /** Asks the server whether someone is signed in now. */
  isSignedIn: () => Promise<boolean>;
  onEnded: () => void;
}): (status: number) => Promise<number> {
  // Every widget of a page is refused, some later than others: the server is asked once for all of
  // them. That nobody is signed in stays true until the page starts a new watch.
  let asked: { answer: Promise<boolean>; at: number } | undefined;
  let over = false;
  return async (status) => {
    if (!signedIn || !UNKNOWN.has(status)) return status;
    if (over) return 401;
    if (!asked || Date.now() - asked.at > ONE_ANSWER_MS) {
      // Not known, as with no network: the refusal is said as it came.
      asked = { answer: isSignedIn().catch(() => true), at: Date.now() };
    }
    if (await asked.answer) return status;
    if (!over) onEnded();
    over = true;
    return 401;
  };
}
