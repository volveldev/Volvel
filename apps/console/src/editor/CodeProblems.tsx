import { Tag } from "../kit/status.tsx";
import type { Marker } from "./CodeEditor.tsx";

/** What is wrong with the code, as a list: each item shows its line in the editor. */
export function CodeProblemList({
  markers,
  build,
  onShow,
}: {
  markers: Marker[];
  build: { line: number; message: string }[];
  onShow: (line: number, column: number) => void;
}) {
  const items = [
    ...build.map((issue) => ({ ...issue, column: 1, severity: "error" as const, from: "build" })),
    ...markers.map((marker) => ({ ...marker, from: "editor" })),
  ].sort((a, b) => a.line - b.line || a.column - b.column);
  if (items.length === 0) return <p className="m-0 text-ink-muted">No problems found.</p>;
  return (
    <ul aria-label="Problems in the code" className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((item) => (
        <li key={`${item.from}:${item.line}:${item.column}:${item.message}`}>
          <button /* button-look: a row of a list of problems */
            type="button"
            onClick={() => onShow(item.line, item.column)}
            className="flex w-full items-start gap-2 rounded-control px-2 py-1 text-left hover:bg-sunken"
          >
            <span
              className={`shrink-0 font-mono text-code ${
                item.severity === "error" ? "text-danger" : "text-attention"
              }`}
            >
              {item.line}:{item.column}
            </span>
            <span className="min-w-0 flex-1">{item.message}</span>
            {item.from === "build" ? <Tag tone="danger">Build</Tag> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
