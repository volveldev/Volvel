/**
 * Who decided something, and how, in the one line every place that shows a decision prints
 * (POLISH-013): the approvals history, a flow run's approval step, a retry's kept approvals, the
 * approvals widget of a page and a promotion request. The audit log says the route the same way.
 *
 * A person is named with the route when it was not the console or the API: "Jane decided via AI
 * assistant", "Jane decided from the mail". A service account is an outside agent or a program,
 * and is named alone whatever the route: "Nightly agent decided".
 */

/** Where a decision was made, as `step_run.decided_via` keeps it. */
export type DecidedVia = "console" | "api" | "mcp" | "assistant" | "app" | "email" | "test";

/** Who decided, as the rows hold them: a member's name and email, or a service account's name. */
export interface Decider {
  /** `member` or `service_account`, as `decided_by_type` keeps it. */
  type: string | null;
  name?: string | null | undefined;
  email?: string | null | undefined;
}

/** What follows "Jane decided" for a person, by route. The console and the API say nothing more. */
const HOW: Partial<Record<DecidedVia, string>> = {
  assistant: "via AI assistant",
  mcp: "via MCP",
  email: "from the mail",
  test: "in a test run",
  app: "from an app",
};

/** The name a decider is shown by: a person's name, else their email, else "A member". */
export function deciderLabel(decider: Decider): string {
  if (decider.type === "service_account") return decider.name || "A service account";
  return decider.name || decider.email || "A member";
}

/**
 * How a person acted, when it was not the console or the API: "via AI assistant", "from the mail".
 * Nothing for a service account, whatever the route. The audit log says it after the actor (#358).
 */
export function viaWords(
  actorType: string | null,
  via: DecidedVia | string | null | undefined,
): string | undefined {
  // An audit entry's `via` is any route's word ("scim", "page_action"): only the ones named here say anything.
  if (actorType === "service_account" || !via || !Object.hasOwn(HOW, via)) return undefined;
  return HOW[via as DecidedVia];
}

/** "Jane decided via AI assistant", "Jane decided", "Nightly agent decided". */
export function decidedWords(
  decider: Decider,
  via: DecidedVia | string | null | undefined,
): string {
  const who = deciderLabel(decider);
  const how = viaWords(decider.type, via);
  return how ? `${who} decided ${how}` : `${who} decided`;
}

/**
 * Where a step was decided. `decided_via` is kept since migration 0090; a decision from
 * before it is read from what it left: a used mail link, or an app's mark on the step's output.
 */
export function decidedVia(row: {
  decided_via: string | null;
  by_link?: boolean | null;
  by_app?: boolean | null;
}): DecidedVia {
  if (row.decided_via) return row.decided_via as DecidedVia;
  return row.by_link ? "email" : row.by_app ? "app" : "console";
}
