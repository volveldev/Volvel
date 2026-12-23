import { Button, Notice } from "@volvel/ui";

/**
 * A check that gave way to another change in the workspace: not a refusal of what is sent, so it
 * is said as a wait, with the way to check again (`onRetry`).
 */
export function BusyNotice({ detail, onRetry }: { detail: string; onRetry?: () => void }) {
  return (
    <Notice tone="attention">
      <p className="m-0">{detail}</p>
      {onRetry ? (
        <div className="mt-2">
          <Button size="small" onClick={onRetry}>
            Check again
          </Button>
        </div>
      ) : null}
    </Notice>
  );
}
