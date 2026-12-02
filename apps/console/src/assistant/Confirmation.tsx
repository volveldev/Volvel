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
 *   server, or by the time limit.
 */
export type ConfirmationState = "waiting" | "working" | "done" | "declined" | "refused" | "expired";

const StateContext = createContext<ConfirmationState>("waiting");

const TONE: Record<ConfirmationState, string> = {
  waiting: "border-action/50",
  working: "border-action/50",
  done: "border-line",
  declined: "border-line",
  refused: "border-danger/40",
  expired: "border-line",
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

/** Shown once it was not done: declined, refused, or expired. */
export function ConfirmationRejected({ children }: { children: ReactNode }) {
  const state = useConfirmationState();
  return state === "declined" || state === "refused" || state === "expired" ? children : null;
}

/** Do it and Don't, while it waits. */
export function ConfirmationActions({ children }: { children: ReactNode }) {
  const state = useConfirmationState();
  return state === "waiting" || state === "working" ? (
    <div className="flex flex-wrap gap-2">{children}</div>
  ) : null;
}
