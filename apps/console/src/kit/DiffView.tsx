import { type Ref, useMemo } from "react";
import { folded, lineDiff, sortedJson } from "./diff.ts";

/**
 * Two versions of a text, or of a value, line by line: what was removed in
 * red with −, what was added in green with +, and long runs of what stayed
 * folded to a count (08 §3.21). The one diff the console draws, for drift
 * between workspaces, a source between versions, and inputs between runs.
 */
export function DiffView({
  before,
  after,
  beforeLabel,
  afterLabel,
  testId,
  maxHeight = "60vh",
  boxRef,
}: {
  /** Text, or any value, which is compared as sorted JSON. */
  before: unknown;
  after: unknown;
  /** What each side is: "Production", "v3, the last success". */
  beforeLabel: string;
  afterLabel: string;
  testId?: string;
  maxHeight?: string;
  /** The box that scrolls, for a caller that asks whether all of it is in view. */
  boxRef?: Ref<HTMLPreElement>;
}) {
  const lines = useMemo(() => {
    const asLines = (value: unknown) =>
      typeof value === "string" ? value.split("\n") : sortedJson(value);
    const all = lineDiff(asLines(before), asLines(after));
    // A text that ends its last line has an empty one after it. Where both sides have it there is
    // nothing to show, and it would take the height of a line in a box that is cut.
    const last = all.at(-1);
    return folded(
      all.length > 1 && last?.type === "same" && last.text === "" ? all.slice(0, -1) : all,
    );
  }, [before, after]);
  const same = lines.every((line) => line.type === "same" || line.type === "fold");
  return (
    <div className="flex flex-col gap-1">
      <p className="m-0 flex flex-wrap gap-3 text-meta">
        <span className="text-danger">− {beforeLabel}</span>
        <span className="text-success">+ {afterLabel}</span>
      </p>
      {same ? (
        <p className="m-0 text-meta text-ink-muted">No difference.</p>
      ) : (
        <pre
          ref={boxRef}
          data-testid={testId}
          // A box that scrolls is reached by the keyboard to scroll it. A long line wraps, with
          // what follows indented past its − or +, so it is read whole at any width without
          // scrolling sideways to a scrollbar below the fold (#565).
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
          tabIndex={0}
          style={{ maxHeight }}
          className="m-0 overflow-auto whitespace-pre-wrap rounded-control border border-line bg-sunken p-3 font-mono text-code-sm leading-5 [overflow-wrap:anywhere]"
        >
          {lines.map((line, index) =>
            line.type === "fold" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity but their place
              <div key={index} className="pl-[2ch] -indent-[2ch] text-ink-subtle">
                {`  ⋯ ${line.count} unchanged line${line.count === 1 ? "" : "s"}`}
              </div>
            ) : (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity but their place
                key={index}
                className={`pl-[2ch] -indent-[2ch] ${
                  line.type === "added"
                    ? "bg-success/10 text-success"
                    : line.type === "removed"
                      ? "bg-danger/10 text-danger"
                      : "text-ink-muted"
                }`}
              >
                {`${line.type === "added" ? "+" : line.type === "removed" ? "−" : " "} ${line.text}`}
              </div>
            ),
          )}
        </pre>
      )}
    </div>
  );
}
