/**
 * What the person reads when a reply of the assistant ends (#262, POLISH-009): what happened,
 * what they can do, and the setting or permission that decides it. One place, so the stream, the
 * stored message and the tests say the same.
 */
import type { TurnError } from "@volvel/assistant";
import type { AssistantProvider, AssistantStop } from "@volvel/db";

/** Why a reply ended, as the stream says it. A step's `tool` is never a reply's end. */
export type ReplyStop = Exclude<AssistantStop, "tool">;

export const REPLY_STOPS: readonly ReplyStop[] = [
  "end",
  "waiting",
  "length",
  "refusal",
  "error",
  "rate_limited",
  "cap_reached",
  "limit",
  "stopped",
  "cut_off",
];

/** What each provider's model is called when it declines. */
export const MODEL_NAMES: Record<AssistantProvider, string> = {
  anthropic: "Claude",
  openai: "ChatGPT",
  gemini: "Gemini",
  scripted: "The scripted provider",
};

/** What ended a reply, beyond its reason, for its words. */
export interface StopDetail {
  provider?: AssistantProvider | undefined;
  /** The adapter's error, for `error` and `rate_limited`: its words are the provider's case. */
  error?: TurnError | undefined;
  /**
   * Which limit: the steps (`ASSISTANT_MAX_STEPS`), the time (`ASSISTANT_TURN_SECONDS`), or Auto's
   * steps for one task (`ASSISTANT_AUTO_STEPS`, #288).
   */
  limit?:
    | { kind: "steps"; steps: number }
    | { kind: "time"; seconds: number }
    | { kind: "auto"; steps: number }
    | undefined;
  /** How many changes wait for the person, for `waiting`, questions included. */
  waiting?: number | undefined;
  /** How many of those are questions the assistant asked (`ask_person`, #288). */
  questions?: number | undefined;
  /** Auto was turned off during the reply, and what it would have done waits, for `waiting`. */
  autoOff?: boolean | undefined;
  /** Older messages were left out of what was sent, for `end`. */
  cut?: boolean | undefined;
}

/** The first day of the next month, as `2027-01-01`: when a monthly cap starts again (UTC). */
export const nextMonthStarts = (now = new Date()): string =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);

/**
 * What the person reads past the tenant's monthly cap, before a reply and during one, in the
 * settings screen's words ("Stopped for this month.").
 */
export const capWords = (now = new Date()): string =>
  `Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on ${nextMonthStarts(now)} (UTC), or when a tenant admin raises the cap under Governance › AI assistant.`;

export const CUT_WORDS =
  "Older messages of this conversation were left out: it is longer than the model takes at once. Start a new chat to keep everything in view.";

/**
 * A reply the instance lost before it ended: it stopped or restarted while the reply was written
 * (#725). A closed page no longer ends a reply. The console says the same for a reply kept without
 * words.
 */
export const CUT_OFF_WORDS =
  "Cut off: the instance stopped while it wrote this reply. What was written so far is kept. Ask it to go on.";

const duration = (seconds: number) =>
  seconds % 60 === 0
    ? `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}`
    : `${seconds} seconds`;

/** The words for a reply's end. `end` says nothing, unless older messages were left out. */
export function stopWords(reason: ReplyStop, detail: StopDetail = {}): string {
  switch (reason) {
    case "end":
      return detail.cut ? CUT_WORDS : "";
    case "waiting":
      if ((detail.questions ?? 0) > 0) {
        return detail.questions === (detail.waiting ?? 1)
          ? "The assistant asked you a question, and waits for your answer. Select one, or write your own."
          : "The assistant asked you a question, and proposed a change that waits for you. Answer, and press Do it or Don't on the change.";
      }
      if (detail.autoOff) {
        return (detail.waiting ?? 1) > 1
          ? `Auto is off now, so ${detail.waiting} changes wait for you. Press Do it on each to make it, in order, or Don't.`
          : "Auto is off now, so this change waits for you. Press Do it to make it (Apply, when its draft is open here), or Don't.";
      }
      return (detail.waiting ?? 1) > 1
        ? `The assistant proposed ${detail.waiting} changes, and nothing is done yet. Press Do it on each to make it, in order, or Don't.`
        : "The assistant proposed a change, and nothing is done yet. Press Do it to make it (Apply, when its draft is open here), or Don't.";
    case "length":
      return "The reply reached the most the model may write at once, and was cut. Ask it to go on, or ask for less at a time.";
    case "refusal":
      return `${MODEL_NAMES[detail.provider ?? "scripted"]} declined to answer this. Ask in other words, or start a new chat.`;
    case "rate_limited":
      return detail.error?.words ?? "The provider is busy. Try again in a minute.";
    case "error":
      return (
        detail.error?.words ??
        "Something went wrong on the instance while the assistant answered. Try again; if it goes on, an operator can find what happened in the instance's logs."
      );
    case "cap_reached":
      return capWords();
    case "limit":
      if (detail.limit?.kind === "auto") {
        return `Auto took ${detail.limit.steps} steps on this task, the most it takes by itself, and stopped. What it did is listed above. Say how to go on, and it takes up to ${detail.limit.steps} more. An operator sets the limit with ASSISTANT_AUTO_STEPS.`;
      }
      return detail.limit?.kind === "time"
        ? `The reply took ${duration(detail.limit.seconds)}, the most one reply may take, and was stopped. Ask it to go on, or ask for less at a time. An operator sets the limit with ASSISTANT_TURN_SECONDS.`
        : `The assistant took ${detail.limit?.steps ?? 20} steps without finishing, the most one reply may take, and was stopped. Ask it to go on, or ask for less at a time. An operator sets the limit with ASSISTANT_MAX_STEPS.`;
    case "stopped":
      return "Stopped. What was written so far is kept, and nothing more was asked of the provider.";
    case "cut_off":
      return CUT_OFF_WORDS;
  }
}

/** What the model is told of a change the person declined. */
export const DECLINED_RESULT =
  "The person declined this, so it was not done. Do not propose it again unless they ask for it.";

/**
 * The result of a call the reply never began, because it was ended first: by Stop, by the time
 * limit, or by an instance that stopped. `leftOut` tells the console to draw no line for it.
 */
export const LEFT_OUT_RESULT = {
  leftOut: true,
  error: "The reply was stopped before this was done, so it was not done.",
};

/** The result kept of a change that ran, when its answer could not be masked, so is not shown. */
export const answerNotShown = (isError: boolean) =>
  isError
    ? "It did not work. Its answer is not shown, because Volvel could not read the secret values to hide in it."
    : "It was done, but its answer is not shown, because Volvel could not read the secret values to hide in it. See what it did in the console.";

/**
 * The result kept of a change that failed on the instance. It may have failed after what it did was
 * committed, as its answer was made. Only a refusal says that a change was not done.
 */
export const FAILED_ON_INSTANCE =
  "It failed on the instance, so it is not known whether it was done. Read what it changed before you do it again. An operator can see why in the instance's logs.";

/** What the model is told of a change that was never confirmed. */
export const EXPIRED_RESULT =
  "This was not done: the person did not confirm it in time, or moved on. Do not say it was done.";

/** What a change declined because the person wrote again keeps as its result (#269). */
export const WROTE_AGAIN = "wrote again";

/** What the model is told of a change left waiting when the person sent a new message. */
export const WROTE_AGAIN_RESULT =
  "The person wrote a new message instead of confirming this, so it was declined and not done. Do not say it was done; propose it again only if they still ask for it.";

/** Where a person sees whether a change was made, by the tool that makes it. */
const WHERE_TO_LOOK: Record<string, string> = {
  run: "Look at the workspace's runs",
  start: "Look at the workspace's runs",
  cancel_run: "Look at the run",
  cancel_flow_run: "Look at the run",
  decide_approval: "Look at the run",
  draft_resource: "Look at the draft",
  delete_resource: "Look at the Deploy screen",
  discard_draft: "Look at the Deploy screen",
  pause_trigger: "Look at the Triggers screen",
  resume_trigger: "Look at the Triggers screen",
  save_my_dashboard: "Look at your dashboards",
  share_my_dashboard: "Look at your dashboards",
  delete_my_dashboard: "Look at your dashboards",
};

/**
 * The result of a change that was begun and has no end: the instance stopped, or could not keep
 * it. `error` is for the person and the model, `guidance` for the model alone.
 */
export const unknownResult = (tool: string) => ({
  unknown: true,
  error: `Volvel stopped while it did this, so it is not known whether it was done. ${WHERE_TO_LOOK[tool] ?? "Look at what it changes"} before you ask for it again.`,
  guidance:
    "This may have been done. Before you propose it again, use your tools to see whether it was. If you cannot see it, ask the person.",
});

/** Whether the result kept of a failed change says that it may have been made. */
export const isNotKnown = (result: unknown): boolean =>
  result === FAILED_ON_INSTANCE ||
  (typeof result === "object" &&
    result !== null &&
    (result as { unknown?: unknown }).unknown === true);

/** What the model is told of a draft Auto saved, once the person undid it (#288). */
export const UNDONE_RESULT =
  "The person pressed Undo on this afterwards: the draft is back as it was before you saved it. Do not count on it; save it again only if they ask.";

/** What the person reads when they press a change that is no longer waiting. */
export const CLOSED_WORDS = {
  running: "This is being done now.",
  done: "This was already done.",
  declined: "This was declined, so it was not done. Ask again if you still want it.",
  failed: "This was tried, and it failed. Ask again if you still want it.",
  expired: "This was not done. Ask again if you still want it.",
} as const;

/** A card's words for what will happen, as what was done: "Save a draft" is "Saved a draft". */
const PAST: Record<string, string> = { Save: "Saved", Run: "Ran", Start: "Started", Use: "Used" };
const firstSentence = (summary: string) => summary.replace(/\.$/, "").split(". ")[0] ?? summary;
const doneWords = (summary: string) => {
  const first = firstSentence(summary);
  const verb = first.split(" ")[0] ?? "";
  return PAST[verb] ? `${PAST[verb]}${first.slice(verb.length)}` : first;
};

/** The first five of a list, said as plain words under the reply: no code marks. */
const firstFive = (words: string[]) => {
  const shown = words.slice(0, 5).map((one) => one.replaceAll("`", ""));
  return `${shown.join("; ")}${words.length > 5 ? `; and ${words.length - 5} more` : ""}`;
};

/** What the stop says of the changes a reply asked for and never began. */
export function leftOutSummary(left: { summary: string }[]): string {
  if (left.length === 0) return "";
  const named = firstFive(left.map((one) => firstSentence(one.summary)));
  return left.length === 1
    ? `This change was not made: ${named}.`
    : `These ${left.length} changes were not made: ${named}.`;
}

/** What the stop says of the changes Auto tried and that failed. */
export function failedSummary(failed: { summary: string }[]): string {
  const each = [...new Set(failed.map((one) => firstSentence(one.summary)))];
  if (each.length === 0) return "";
  return each.length === 1
    ? `This change failed: ${firstFive(each)}.`
    : `These ${each.length} changes failed: ${firstFive(each)}.`;
}

/** What the stop says of the changes Auto tried and that may have been made (`isNotKnown`). */
export function notKnownSummary(notKnown: { summary: string }[]): string {
  const each = [...new Set(notKnown.map((one) => firstSentence(one.summary)))];
  if (each.length === 0) return "";
  return each.length === 1
    ? `This change failed, and it is not known whether it was made: ${firstFive(each)}. Look before you ask for it again.`
    : `These ${each.length} changes failed, and it is not known whether they were made: ${firstFive(each)}. Look before you ask for them again.`;
}

/** What the stop says Auto did by itself in a task, once it ends (#288). */
export function autoSummary(done: { summary: string }[]): string {
  if (done.length === 0) return "";
  const named = firstFive(done.map((one) => doneWords(one.summary)));
  return `Auto did ${done.length === 1 ? "this" : `these ${done.length} things`} by itself in this task: ${named}. Each is listed above, with Undo for a draft.`;
}
