/** The shortest and the longest password the instance takes, as its sign-in has them. */
const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 128;

export const PASSWORD_HINT = `${MIN_PASSWORD} to ${MAX_PASSWORD} characters.`;

/** What is wrong with the length of a new password, said at its field. Nothing typed is not wrong yet. */
export function passwordProblem(typed: string): string | undefined {
  if (typed === "") return undefined;
  if (typed.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (typed.length > MAX_PASSWORD)
    return `Use at most ${MAX_PASSWORD} characters. This is ${typed.length}.`;
  return undefined;
}
