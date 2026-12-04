/**
 * A sentence from the server with names in `backticks`, drawn with those names as code: a tool's
 * summary in the assistant, a refusal's line, the deploy review's lines for a model. One piece, so
 * no screen shows the backticks themselves (POLISH-013).
 */
export function CodeWords({ children }: { children: string }) {
  return (
    <>
      {children.split(/(`[^`]*`)/).map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed line
          <code key={index} className="font-mono text-code-sm [overflow-wrap:anywhere]">
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}
