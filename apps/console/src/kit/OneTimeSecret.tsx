import { Button } from "@volvel/ui";
import { type ReactNode, useState } from "react";
import { ask } from "../ask.tsx";
import { CopyButton } from "../ListScreen.tsx";

/**
 * A value shown once, such as a new API key: the value to copy, a Copy button,
 * and Done, which asks first if it was not copied, since it cannot be shown again.
 */
export function OneTimeSecret({
  value,
  noun,
  of,
  onDone,
  focusCopy = false,
  children,
}: {
  value: string;
  /** What it is, in the sentence: "key", "credential", "token". */
  noun: string;
  /** Whose it is, or where it works: said in the box, since it can stay while a person looks around. */
  of?: string | undefined;
  /** Takes it away. Without it, the value stays until the page is left. */
  onDone?: (() => void) | undefined;
  /** Takes the focus on Copy, for a value shown in a dialog that opens on it. */
  focusCopy?: boolean;
  /** More to say, such as a command that uses the value. */
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const done = async () => {
    if (!copied) {
      const sure = await ask.confirm({
        title: `Close without copying the ${noun}?`,
        text: `It is shown only once. Once closed, a new ${noun} has to be made.`,
        action: "Close it",
        cancel: "Go back",
      });
      if (!sure) return;
    }
    onDone?.();
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0">
        Copy {of ? `the ${noun} of ${of}` : `this ${noun}`} now. It is shown only once, and cannot
        be read again.
      </p>
      <CopyableValue
        value={value}
        label={`Copy the ${noun}`}
        focused={focusCopy}
        onCopied={() => setCopied(true)}
      >
        {onDone ? (
          <Button size="small" variant="quiet" onClick={() => void done()}>
            Done
          </Button>
        ) : null}
      </CopyableValue>
      {children}
    </div>
  );
}

/**
 * A value to copy as it is, such as a secret or a command that holds one, with its Copy button
 * and whatever follows it. The value keeps a readable width: on a phone the buttons go under it
 * rather than squeezing it into a column a few characters wide.
 */
export function CopyableValue({
  value,
  label,
  focused = false,
  onCopied,
  children,
}: {
  value: string;
  /** The Copy button's name: "Copy the credential". */
  label: string;
  focused?: boolean;
  onCopied?: (() => void) | undefined;
  /** Buttons after Copy, such as Done. */
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-[min(100%,18rem)] flex-1 rounded-control border border-line bg-surface px-2 py-1.5 font-mono text-code break-all select-all">
        {value}
      </code>
      <CopyButton
        value={value}
        label={label}
        focused={focused}
        {...(onCopied ? { onCopied } : {})}
      />
      {children}
    </div>
  );
}
