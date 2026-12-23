import { Button, Switch } from "@volvel/ui";
import { CircleAlert, CircleCheck, LoaderCircle, Undo2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { Time } from "../kit/Time.tsx";
import {
  type ActionResult,
  dashboardProposalOf,
  draftProposalOf,
  Made,
  notKnown,
  outcomeWords,
  WhereToLook,
} from "./ActionCard.tsx";
import {
  AFTER_WORDS,
  afterId,
  behindProps,
  Confirmation,
  ConfirmationAccepted,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationRequest,
  type ConfirmationState,
  ConfirmationTitle,
} from "./Confirmation.tsx";
import type { Action, Refusal } from "./chat.ts";
import { ReplyText } from "./Reply.tsx";

/**
 * Auto in the chat (#288, decision 0010, 3): the switch that turns it on for one chat, the quiet
 * line for each thing it did by itself, and the card of a question it asks (`ask_person`).
 */

/** The switch beside the composer, said in words, for one chat. */
export function AutoSwitch({
  on,
  onChange,
  disabled,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div data-assistant-auto={on ? "on" : "off"} className="min-w-0">
      <Switch
        label="Auto"
        hint={
          on
            ? "Works through the task by itself. Still asks before saving code, running, pausing, canceling, approving, sharing, binding or removing anything."
            : "Off: every change waits for you to press Do it."
        }
        checked={on}
        onChange={onChange}
        {...(disabled === undefined ? {} : { disabled })}
      />
    </div>
  );
}

const ICONS = {
  working: { Icon: LoaderCircle, tone: "text-ink-subtle animate-spin-slow", label: "Doing it" },
  done: { Icon: CircleCheck, tone: "text-ink-subtle", label: "Done by itself" },
  undone: { Icon: Undo2, tone: "text-ink-subtle", label: "Undone" },
  failed: { Icon: CircleAlert, tone: "text-danger", label: "Did not work" },
  unknown: { Icon: CircleAlert, tone: "text-attention", label: "Not known whether it was done" },
} as const;

/** What Auto did, as it is said in the list: "Save a draft" is "Saved a draft". */
const PAST: Record<string, string> = {
  Save: "Saved",
  Create: "Created",
  Make: "Made",
  Run: "Ran",
  Start: "Started",
  Use: "Used",
};
export function doneWords(summary: string, done: boolean): string {
  // The first sentence says what was done; what a deploy would change is said under it.
  const first = summary.split(/(?<=\.) /)[0] ?? summary;
  // One still being done, failed or not known to be done is not said in the past.
  if (!done) return first;
  const verb = first.split(" ")[0] ?? "";
  return PAST[verb] ? `${PAST[verb]}${first.slice(verb.length)}` : first;
}

/**
 * One thing Auto did by itself: what, its result and a link, with **Undo** for a draft it saved
 * while nobody saved it since. Quiet, as the lines of what it read are: nothing waits here.
 */
export function AutoLine({
  tenantId,
  action,
  result,
  refusal,
  onUndo,
}: {
  tenantId: string;
  action: Action;
  result?: ActionResult | undefined;
  /** Why Undo was refused, said on the line. */
  refusal?: Refusal | undefined;
  /** None when the person can't send, or while a reply is written. */
  onUndo?: (() => Promise<void>) | undefined;
}) {
  const [undoing, setUndoing] = useState(false);
  const state: keyof typeof ICONS = action.undoneAt
    ? "undone"
    : action.status === "running"
      ? "working"
      : action.status === "done"
        ? "done"
        : notKnown(result)
          ? "unknown"
          : "failed";
  const { Icon, tone, label } = ICONS[state];
  const draft = draftProposalOf(action.diff);
  // A dashboard of the person's own Auto made or saved is undone too (#380).
  const dashboard = dashboardProposalOf(action.diff);
  const saved = dashboard?.base !== undefined;
  const undoable = state === "done" && (draft !== undefined || saved) && onUndo !== undefined;
  const back = saved
    ? dashboard?.base?.create
      ? "The dashboard it made is deleted."
      : "The dashboard is back as it was."
    : `The ${draft?.kind ?? "draft"} is back as it was.`;
  return (
    <div
      id={`assistant-action-${action.id}`}
      data-auto-action={state}
      className="flex min-w-0 flex-col gap-1 border-line border-l-2 py-0.5 pl-3 text-meta"
    >
      <div className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden="true" size={14} className={`mt-0.5 shrink-0 ${tone}`} />
        <span className="sr-only">{label}: </span>
        <div className="min-w-0 flex-1 text-ink-muted [overflow-wrap:anywhere]">
          <ReplyText text={doneWords(action.summary, state === "done" || state === "undone")} />
        </div>
      </div>
      {state === "done" ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-[22px]">
          <Made tenantId={tenantId} action={action} result={result} />
          {undoable ? (
            <Button
              size="small"
              variant="quiet"
              loading={undoing}
              onClick={async () => {
                if (undoing) return;
                setUndoing(true);
                try {
                  await onUndo();
                } finally {
                  setUndoing(false);
                }
              }}
            >
              <Undo2 aria-hidden="true" size={14} />
              Undo
            </Button>
          ) : null}
        </div>
      ) : state === "undone" ? (
        <p className="m-0 pl-[22px] text-ink-muted">
          You undid this
          {action.undoneAt ? (
            <>
              {" "}
              · <Time value={action.undoneAt} />
            </>
          ) : null}
          . {back}
        </p>
      ) : state === "unknown" ? (
        <div className="flex min-w-0 flex-col gap-1 pl-[22px]">
          <p className="m-0 text-attention">{outcomeWords("unknown", action, undefined, result)}</p>
          <WhereToLook
            link={action.workspace ? `/t/${tenantId}/workspaces/${action.workspace.id}` : ""}
            action={action}
          />
        </div>
      ) : state === "failed" ? (
        <p className="m-0 pl-[22px] text-danger">
          {outcomeWords("refused", action, undefined, result).replace(
            /^Refused: /,
            "It did not work: ",
          )}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="m-0 pl-[22px] text-attention">
          {refusal.words}
        </p>
      ) : null}
    </div>
  );
}

/** The question a card asks, from its action. */
export function questionOf(action: Pick<Action, "diff" | "summary">): {
  question: string;
  choices: string[];
} {
  const diff = (action.diff ?? {}) as { question?: unknown; choices?: unknown };
  return {
    question: typeof diff.question === "string" ? diff.question : action.summary,
    choices: Array.isArray(diff.choices)
      ? diff.choices.filter((one): one is string => typeof one === "string")
      : [],
  };
}

/** The person's answer, as the kept result says it. */
const answerOf = (result: ActionResult | undefined): string | undefined => {
  const answer = (result?.content as { answer?: unknown } | null | undefined)?.answer;
  return typeof answer === "string" ? answer : undefined;
};

/**
 * A suggested answer's button (#864). The shared button is one line of a fixed height; an answer is
 * the assistant's own words and can be longer than the card. Here it keeps to the card's width,
 * wraps inside its button (a long word too), grows in height and reads from the left. A short one
 * looks as every small button does. The `!` wins over the shared button's own `h-7`,
 * `whitespace-nowrap` and `justify-center`, whatever their order in the style sheet.
 */
const ANSWER_CLASSES =
  "h-auto! min-h-7 pointer-coarse:min-h-8 max-w-full py-0.5 whitespace-normal! justify-start! text-left [overflow-wrap:anywhere]";

/**
 * A question the assistant asks when it is not sure what the person meant (`ask_person`, #288).
 * The reply waits until it is answered, also after a reload: a choice, or the person's own words.
 * Nothing is focused for them, and Enter in the composer never answers it.
 */
export function QuestionCard({
  action,
  result,
  state,
  answering = false,
  behind = false,
  onAnswer,
  onSkip,
}: {
  action: Action;
  result?: ActionResult | undefined;
  state: ConfirmationState;
  answering?: boolean;
  /** An earlier change of the same reply still waits (#460): this one is answered after it. */
  behind?: boolean;
  /** None while the reply that asked is still being written, or when the person can't send. */
  onAnswer?: ((answer: string) => void) | undefined;
  onSkip?: (() => void) | undefined;
}) {
  const { question, choices } = questionOf(action);
  const [own, setOwn] = useState("");
  const field = useId();
  const cardId = `assistant-action-${action.id}`;
  // Only a question that waits is held behind another.
  const held = behind && state === "waiting" && !answering;
  const inactive = held ? behindProps(cardId) : {};
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const words = own.trim();
    if (words && onAnswer && !answering && !held) onAnswer(words);
  };
  return (
    <Confirmation
      id={cardId}
      state={answering ? "working" : state}
      label="A question from the assistant"
    >
      <ConfirmationTitle>
        <ReplyText text={question} />
      </ConfirmationTitle>
      <ConfirmationRequest>
        <p
          className="m-0 text-meta text-ink-muted"
          {...(held && onAnswer ? { id: afterId(cardId), "data-behind": "" } : {})}
        >
          {held && onAnswer
            ? AFTER_WORDS
            : answering
              ? "Sending your answer…"
              : onAnswer
                ? "The assistant waits for your answer before it goes on."
                : "Waits for your answer once the reply ends."}
        </p>
      </ConfirmationRequest>
      {onAnswer ? (
        <ConfirmationActions>
          <div className="flex w-full min-w-0 flex-col gap-2">
            {choices.length > 0 ? (
              <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
                <legend className="sr-only">Answers to select</legend>
                {choices.map((choice) => (
                  <Button
                    key={choice}
                    size="small"
                    className={ANSWER_CLASSES}
                    disabled={answering}
                    {...inactive}
                    onClick={() => {
                      if (!held) onAnswer(choice);
                    }}
                  >
                    {choice}
                  </Button>
                ))}
              </fieldset>
            ) : null}
            <form onSubmit={submit} className="flex min-w-0 flex-wrap items-center gap-2">
              <label htmlFor={field} className="sr-only">
                Your answer
              </label>
              <input
                id={field}
                value={own}
                maxLength={2000}
                disabled={answering || held}
                onChange={(event) => setOwn(event.target.value)}
                placeholder={choices.length > 0 ? "Or write your own answer" : "Your answer"}
                // 224 px at least on its row, the whole placeholder (#864): in a narrow card,
                // Answer and Don't answer go under the field rather than cut its words.
                className="h-control min-w-0 flex-1 basis-56 rounded-control border border-line bg-canvas px-3 text-body-sm text-ink placeholder:text-ink-subtle focus:border-line-strong"
              />
              <Button
                type="submit"
                size="small"
                variant="primary"
                disabled={own.trim() === "" && !held}
                loading={answering}
                {...inactive}
              >
                Answer
              </Button>
              {onSkip ? (
                <Button
                  size="small"
                  variant="quiet"
                  disabled={answering}
                  {...inactive}
                  onClick={() => {
                    if (!held) onSkip();
                  }}
                >
                  Don't answer
                </Button>
              ) : null}
            </form>
          </div>
        </ConfirmationActions>
      ) : null}
      <ConfirmationAccepted>
        <p className="m-0 text-meta text-ink-muted" data-outcome="answered">
          You answered: <span className="text-ink">{answerOf(result) ?? "—"}</span>
          {action.decidedAt ? (
            <>
              {" · "}
              <Time value={action.decidedAt} />
            </>
          ) : null}
        </p>
      </ConfirmationAccepted>
      <ConfirmationRejected>
        <p className="m-0 text-meta text-ink-muted" data-outcome={state}>
          {state === "declined"
            ? action.wroteAgain
              ? "Not answered: you wrote again"
              : "You did not answer"
            : state === "expired"
              ? "Not answered in time"
              : "Not answered"}
        </p>
        {state === "refused" && action.status === "pending" && onSkip ? (
          // Refused, yet still waiting on the instance: it can be left, so what comes after it
          // can be decided (#460).
          <Button size="small" variant="quiet" className="self-start" onClick={onSkip}>
            Don't answer
          </Button>
        ) : null}
      </ConfirmationRejected>
    </Confirmation>
  );
}
