import { CelField, useAnswer } from "./CelField.tsx";

/**
 * The Fail step's panel: the message the run fails with, an expression of text, and what Operate
 * will show. Nothing follows the step, so it has no THEN and no IF IT FAILS.
 */

/** INPUT of a Fail step. */
export function FailInput({
  message,
  onChange,
}: {
  message: string;
  onChange: (message: string) => void;
}) {
  const answer = useAnswer(message, undefined);
  const said =
    answer && "value" in answer && typeof answer.value === "string" ? answer.value : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <CelField
        name="message"
        field="message"
        label="Message"
        expect="string"
        required
        preview={false}
        value={message}
        placeholder="Say why the flow failed"
        hint="Text in quotes, or an expression that gives text."
        onChange={onChange}
      />
      <section
        aria-label="What Operate shows"
        className="flex min-w-0 flex-col gap-1 rounded-control border border-line bg-sunken p-3"
      >
        <span className="text-meta text-ink-muted">This is what Operate shows</span>
        {message.trim() === "" ? (
          <p className="m-0 text-body-sm text-ink-subtle">No message yet.</p>
        ) : said !== undefined ? (
          <p className="m-0 break-words text-body-sm text-danger">{said}</p>
        ) : answer?.error ? (
          <p className="m-0 break-words font-mono text-code-sm text-danger" role="status">
            {answer.error}
          </p>
        ) : answer && "value" in answer ? (
          <p className="m-0 break-words text-body-sm text-danger" role="status">
            This gives {JSON.stringify(answer.value)}, not text.
          </p>
        ) : (
          <p className="m-0 text-meta text-ink-muted" role="status">
            {answer?.note ?? "Run a test to see the message as it will be worked out."}
          </p>
        )}
      </section>
      <p className="m-0 text-meta text-ink-muted">
        Nothing can follow this step: the flow ends here, as failed.
      </p>
    </div>
  );
}
