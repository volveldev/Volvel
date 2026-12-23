import { createContext, type ReactNode, useContext } from "react";

/**
 * The confirmation card's states (#269), after Vercel AI Elements' `confirmation.tsx`
 * (Apache-2.0, see THIRD_PARTY_NOTICES.md): one card whose parts show by its state, so the
 * request, its buttons and its record are never drawn at odds. Rewritten on Volvel's own
 * components, with the states the control plane's actions have (#262), not the AI SDK's part
 * states (#289):
 *
 * - `waiting`: it waits for Do it or Don't (AI Elements' `approval-requested`);
 * - `working`: Do it was pressed and is being done (`approval-responded`);
 * - `done`: it was done (`output-available`);
 * - `declined`, `refused` and `expired`: it was not done (`output-denied`), by the person, by the
 *   server, or by the time limit;
 * - `unknown`: it was begun, and the instance stopped before it could say whether it was done.
 */
export type ConfirmationState =
  "waiting" | "working" | "done" | "declined" | "refused" | "expired" | "unknown";

const StateContext = createContext<ConfirmationState>("waiting");

const TONE: Record<ConfirmationState, string> = {
  waiting: "border-action/50",
  working: "border-action/50",
  done: "border-line",
  declined: "border-line",
  refused: "border-danger/40",
  expired: "border-line",
  unknown: "border-attention/50",
};

/** The card: what it is for, then its parts. */
export function Confirmation({
  state,
  production = false,
  label,
  id,
  children,
}: {
  state: ConfirmationState;
  /** It acts in a production workspace: its edge is production's amber, as the shell's rule is. */
  production?: boolean;
  label: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <StateContext.Provider value={state}>
      <section
        id={id}
        tabIndex={-1}
        aria-label={label}
        data-confirmation={state}
        className={`flex min-w-0 flex-col gap-2 rounded-control border bg-canvas px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-action ${
          production && (state === "waiting" || state === "working")
            ? "border-l-4 border-attention"
            : TONE[state]
        }`}
      >
        {children}
      </section>
    </StateContext.Provider>
  );
}

export const useConfirmationState = () => useContext(StateContext);

/** What will happen, said first (POLISH-010). */
export function ConfirmationTitle({ children }: { children: ReactNode }) {
  return <div className="m-0 min-w-0 text-body-sm [overflow-wrap:anywhere]">{children}</div>;
}

/** Shown while it waits for the person, or is being done. */
export function ConfirmationRequest({ children }: { children: ReactNode }) {
  const state = useConfirmationState();
  return state === "waiting" || state === "working" ? children : null;
}

/** Shown once it was done. */
export function ConfirmationAccepted({ children }: { children: ReactNode }) {
  return useConfirmationState() === "done" ? children : null;
}

/** Shown once it was not done (declined, refused or expired), or nobody knows whether it was. */
export function ConfirmationRejected({ children }: { children: ReactNode }) {
  const state = useConfirmationState();
  return ["declined", "refused", "expired", "unknown"].includes(state) ? children : null;
}

/**
 * Several changes of one reply are decided in the order they were proposed (#460): a card behind
 * another says so, in place of what pressing would do, and its buttons are inactive.
 */
export const AFTER_WORDS = "After the one above.";

/** The id of a card's "After the one above." line, which its inactive buttons are described by. */
export const afterId = (cardId: string) => `${cardId}-after`;

/** What an inactive button of a card behind another carries: reachable, heard with the reason. */
export const behindProps = (cardId: string) =>
  ({ "aria-disabled": true, "aria-describedby": afterId(cardId) }) as const;

/** Do it and Don't, while it waits. */
export function ConfirmationActions({ children }: { children: ReactNode }) {
  const state = useConfirmationState();
  return state === "waiting" || state === "working" ? (
    <div className="flex flex-wrap gap-2" data-confirmation-actions="">
      {children}
    </div>
  ) : null;
}
