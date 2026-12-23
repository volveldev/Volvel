import { Button, Dialog } from "@volvel/ui";
import { type ReactNode, useCallback, useRef, useState } from "react";

/** A value that two people changed: what the row holds now, and what this person wants it to be. */
export interface ClashingValue {
  name: string;
  theirs: ReactNode;
  mine: ReactNode;
}
type Kept = "mine" | "theirs" | undefined;

/**
 * Asks which value to keep when someone else changed the same one first (#1189). `ask` resolves
 * to the choice, or to nothing when the question is closed: then nothing is saved, and what was
 * typed stays. `question` is the dialog, for the screen to draw.
 */
export function useRowClash() {
  const [asked, setAsked] = useState<{ values: ClashingValue[]; others: boolean }>();
  // What was asked stays in the dialog while it closes.
  const [open, setOpen] = useState(false);
  const answer = useRef<(kept: Kept) => void>(undefined);
  const end = useCallback((kept: Kept) => {
    setOpen(false);
    // Closed without an answer: told when the dialog has gone, so that the cell or the field can
    // take the keyboard back.
    if (kept === undefined) return;
    answer.current?.(kept);
    answer.current = undefined;
  }, []);
  const ask = useCallback(
    (values: ClashingValue[], others: boolean) =>
      new Promise<Kept>((resolve) => {
        // A second question while one is open closes the first: nothing of it is saved.
        answer.current?.(undefined);
        answer.current = resolve;
        setAsked({ values, others });
        setOpen(true);
      }),
    [],
  );
  const one = asked?.values.length === 1 ? asked.values[0] : undefined;
  const question = asked ? (
    // A press inside the dialog bubbles through the portal to the row, which would choose it.
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps the press from reaching the row behind the dialog.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the dialog's own controls take the keys.
    <span onClick={(event) => event.stopPropagation()}>
      <Dialog
        open={open}
        onClose={() => end(undefined)}
        onClosed={() => {
          answer.current?.(undefined);
          answer.current = undefined;
        }}
        title={
          one
            ? `Someone else changed ${one.name} too`
            : `Someone else changed ${asked.values.length} of these values too`
        }
      >
        <div className="flex flex-col gap-4">
          <p className="m-0">
            {one ? "Which value do you want to keep?" : "Which values do you want to keep?"}
            {asked.others ? " Your other changes are saved with both answers." : ""}
          </p>
          {asked.values.map((value) => (
            <div key={value.name} className="flex flex-col gap-1.5">
              {one ? null : <strong className="font-medium">{value.name}</strong>}
              <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
                <dt className="text-ink-muted">Their value</dt>
                <dd className="m-0 max-h-32 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {value.theirs}
                </dd>
                <dt className="text-ink-muted">Your value</dt>
                <dd className="m-0 max-h-32 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {value.mine}
                </dd>
              </dl>
            </div>
          ))}
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => end("theirs")}>{one ? "Keep theirs" : "Keep all theirs"}</Button>
            <Button variant="primary" onClick={() => end("mine")}>
              {one ? "Save mine" : "Save all mine"}
            </Button>
          </div>
        </div>
      </Dialog>
    </span>
  ) : null;
  return { ask, question };
}
