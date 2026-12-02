import { ChevronRight, CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { foldedWords } from "./toolWords.ts";

/**
 * The quiet lines of what the assistant read (#269), after Vercel AI Elements' `tool.tsx`
 * (Apache-2.0, see THIRD_PARTY_NOTICES.md): a line with its state that opens to show the tool's
 * name, its arguments and a short summary of what came back. Rewritten on Volvel's own
 * components and fed by the control plane's events (#262), not by the AI SDK's part states
 * (#289). What came back is shown as the server masked it; the console never unmasks.
 */

export interface ToolCall {
  id: string;
  name: string;
  /** The line, in words. */
  words: string;
  state: "running" | "done" | "failed";
  /** The arguments, as the conversation keeps them. None while a reply streams. */
  input?: unknown;
  /** What came back, as the server returned it. */
  result?: unknown;
}

const ICONS = {
  running: { Icon: LoaderCircle, tone: "text-ink-subtle animate-spin-slow", label: "Running" },
  done: { Icon: CircleCheck, tone: "text-ink-subtle", label: "Done" },
  failed: { Icon: CircleAlert, tone: "text-danger", label: "Failed" },
} as const;

/** A short summary of what came back: how many of a list, or a value's first words. */
export function resultSummary(result: unknown): string {
  if (result === undefined) return "";
  if (result === null) return "Nothing came back.";
  if (typeof result === "string") return result.length > 160 ? `${result.slice(0, 159)}…` : result;
  if (Array.isArray(result)) return `${result.length} item${result.length === 1 ? "" : "s"}.`;
  if (typeof result === "object") {
    const record = result as Record<string, unknown>;
    if (typeof record.error === "string") return record.error;
    const lists = Object.entries(record).filter(([, value]) => Array.isArray(value));
    if (lists.length > 0) {
      return lists
        .map(([key, value]) => `${(value as unknown[]).length} ${key.replaceAll("_", " ")}`)
        .join(", ")
        .concat(".");
    }
    const keys = Object.keys(record);
    return keys.length === 0 ? "Nothing came back." : `${keys.slice(0, 6).join(", ")}.`;
  }
  return String(result);
}

/** Renders `code` in the plain words as code. */
function Words({ children }: { children: string }) {
  return (
    <>
      {children.split(/(`[^`]*`)/).map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed line
          <code key={index} className="font-mono text-code-sm">
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** One tool's line, folded. Opened: its name, arguments and what came back. */
export function Tool({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const { Icon, tone, label } = ICONS[call.state];
  const openable = call.input !== undefined || call.result !== undefined;
  return (
    <div data-tool={call.name} className="min-w-0">
      <ToolHeader
        open={open}
        controls={openable ? panel : undefined}
        onToggle={openable ? () => setOpen(!open) : undefined}
      >
        <Icon aria-hidden="true" size={14} className={`shrink-0 ${tone}`} />
        <span className="sr-only">{label}: </span>
        <span className="min-w-0 truncate">
          <Words>{call.words}</Words>
        </span>
      </ToolHeader>
      {open ? (
        <div id={panel} className="mt-1 ml-5">
          <ToolContent call={call} />
        </div>
      ) : null}
    </div>
  );
}

function ToolHeader({
  open,
  controls,
  onToggle,
  children,
}: {
  open: boolean;
  controls: string | undefined;
  onToggle: (() => void) | undefined;
  children: ReactNode;
}) {
  const className =
    "flex w-full min-w-0 items-center gap-1.5 rounded-inner text-left text-meta text-ink-subtle";
  if (!onToggle) return <p className={`m-0 ${className}`}>{children}</p>;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className={`${className} hover:text-ink`}
    >
      <ChevronRight
        aria-hidden="true"
        size={14}
        className={`shrink-0 transition-transform motion-base ${open ? "rotate-90" : ""}`}
      />
      {children}
    </button>
  );
}

/** The tool's name, its arguments and what came back. */
function ToolContent({ call }: { call: ToolCall }) {
  const args =
    call.input && typeof call.input === "object" ? Object.entries(call.input as object) : [];
  return (
    <dl className="m-0 flex flex-col gap-1 rounded-control border border-line bg-sunken px-3 py-2 text-meta">
      <div className="flex min-w-0 flex-wrap gap-x-2">
        <dt className="text-ink-subtle">Tool</dt>
        <dd className="m-0 min-w-0 font-mono text-code-sm [overflow-wrap:anywhere]">{call.name}</dd>
      </div>
      {args.length > 0 ? (
        <div className="flex min-w-0 flex-col">
          <dt className="text-ink-subtle">Arguments</dt>
          <dd className="m-0 min-w-0">
            <ul className="m-0 list-none p-0">
              {args.map(([key, value]) => (
                <li key={key} className="font-mono text-code-sm [overflow-wrap:anywhere]">
                  {key}: {typeof value === "string" ? value : JSON.stringify(value)}
                </li>
              ))}
            </ul>
          </dd>
        </div>
      ) : null}
      {call.result !== undefined ? (
        <div className="flex min-w-0 flex-col">
          <dt className="text-ink-subtle">What came back</dt>
          <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{resultSummary(call.result)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

/**
 * Tool lines in a row: one alone is its line, more fold into "Read 6 things", which opens to show
 * each.
 */
export function ToolLines({ calls }: { calls: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  if (calls.length === 0) return null;
  if (calls.length === 1) return <Tool call={calls[0] as ToolCall} />;
  const running = calls.some((one) => one.state === "running");
  const failed = calls.some((one) => one.state === "failed");
  const state = running ? "running" : failed ? "failed" : "done";
  const { Icon, tone } = ICONS[state];
  return (
    <div data-tool-group="" className="min-w-0">
      <ToolHeader open={open} controls={panel} onToggle={() => setOpen(!open)}>
        <Icon aria-hidden="true" size={14} className={`shrink-0 ${tone}`} />
        <span className="min-w-0 truncate">
          {foldedWords(calls.length)}
          {failed ? <span className="text-danger">, one did not work</span> : null}
        </span>
      </ToolHeader>
      {open ? (
        <ul id={panel} className="m-0 mt-1 ml-5 flex list-none flex-col gap-1 p-0">
          {calls.map((call) => (
            <li key={call.id}>
              <Tool call={call} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
