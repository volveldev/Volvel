import { Notice } from "@volvel/ui";

/**
 * What the editor says while a worker reads a schema from the code that was just saved, and when
 * it could not: the script editor's input and output, and a code model's output (#526). One set of
 * words for both, so the two editors wait alike (POLISH-002).
 */
export function SchemaReading({
  waiting,
  slow,
  failed,
}: {
  /** A worker has been asked to read it, and has not answered. */
  waiting: boolean;
  /** No worker has answered for a while: it is read once one is available. */
  slow: boolean;
  /** Why the last reading failed, when it did. */
  failed?: string | undefined;
}) {
  return (
    <>
      {waiting ? (
        <p className="m-0 text-body-sm text-ink-muted" role="status">
          {slow
            ? "Your schema will be read from the code once a worker is available."
            : "Reading the schema from your code…"}
        </p>
      ) : null}
      {failed ? (
        <Notice tone="attention">The schema could not be read from the code: {failed}</Notice>
      ) : null}
    </>
  );
}
