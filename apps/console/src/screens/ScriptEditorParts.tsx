import {
  Button,
  IconButton,
  iconClassesOf,
  Kbd,
  LogViewer,
  Menu,
  type MenuItem,
  SegmentedControl,
} from "@volvel/ui";
import {
  ArrowUpRight,
  Bot,
  CircleX,
  Ellipsis,
  Pencil,
  Play,
  Search,
  Trash2,
  Undo2,
  WrapText,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { CodeEditor } from "../editor/CodeEditor.tsx";
import { useNeeds } from "../kit/Can.tsx";
import type { RenamesDraft } from "../kit/draftSave.ts";
import { ago, between } from "../kit/format.ts";
import { formatCombo, keysOf } from "../kit/keys.ts";
import { Loading } from "../kit/LoadState.tsx";
import { type RemoveResult, useRemoveDraft } from "../kit/RemoveDraftButton.tsx";
import { type Reference, useReferences } from "../kit/references.tsx";
import { DraftMark, StatePill } from "../kit/status.tsx";
import { listed } from "../ListScreen.tsx";
import { Link } from "../router.tsx";
import { type LiveRun, useLiveRun } from "./Execution.tsx";
import { OfferToAgent } from "./OfferToAgent.tsx";
import { IdentityDialog, renameRefusal } from "./ResourceIdentity.tsx";
import { dropInput, inputName, type KeptInput, keepInput, keptInputs } from "./scriptEditor.ts";

/** What the code is written in and runs on, said over the code. */
export const CODE_RUNTIME = "TypeScript · Node 26";

/** "uptime / seed-examples": the folder quiet, the name in full. */
export function PathTitle({ path }: { path: string }) {
  const at = path.lastIndexOf("/");
  if (at < 0) return <>{path}</>;
  return (
    <>
      <span className="font-normal text-ink-muted">{path.slice(0, at)} / </span>
      {path.slice(at + 1)}
    </>
  );
}

/**
 * Where the code stands, beside its name: deployed or not, its draft and how much it changes, and
 * when it was last saved. The draft saves itself, so "Saved 2m ago" stands in for a Save button.
 */
export function EditorState({
  deployed,
  draft,
  saving,
  dirty,
  savedAt,
  readOnly,
  children,
}: {
  deployed: boolean;
  /** Nothing when there is no draft. */
  draft: { label: string; detail: string | undefined; never: boolean } | undefined;
  saving: boolean;
  dirty: boolean;
  savedAt: string | undefined;
  /** Nothing is saved here, so no room is kept for it. */
  readOnly: boolean;
  children?: ReactNode;
}) {
  // "2m ago" moves on while the page is open.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const saved = saving
    ? "Saving…"
    : dirty
      ? "Unsaved changes"
      : savedAt
        ? `Saved ${ago(savedAt)}`
        : undefined;
  return (
    <>
      {deployed ? <StatePill state="deployed" /> : null}
      {draft ? (
        <span title={draft.detail} className="inline-flex">
          <DraftMark draft={draft.never ? "new" : "changed"}>{draft.label}</DraftMark>
          {draft.detail ? <span className="sr-only">. {draft.detail}</span> : null}
        </span>
      ) : null}
      {/* Its room is kept, so that on a phone it does not add a line as someone types. */}
      {saved || !readOnly ? (
        <span
          data-saved=""
          aria-live="polite"
          className="inline-flex min-h-6 min-w-[7.5rem] items-center text-meta text-ink-subtle"
        >
          {saved}
        </span>
      ) : null}
      {children}
    </>
  );
}

/** The thin bar over the code: what it is written in, and the editor's wrap and search. */
export function CodeBar({
  wrap,
  onWrap,
  onFind,
}: {
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
  onFind?: (() => void) | undefined;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-line border-b bg-structure px-2 py-1">
      <span className="rounded-inner border border-line px-1.5 py-0.5 font-mono text-tag text-ink-muted">
        {CODE_RUNTIME}
      </span>
      <span className="flex items-center gap-1">
        <IconButton
          size="small"
          label="Wrap long lines"
          aria-pressed={wrap}
          tooltip={wrap ? "Long lines wrap" : "Wrap long lines"}
          onClick={() => onWrap(!wrap)}
        >
          <WrapText aria-hidden="true" size={14} />
        </IconButton>
        {onFind ? (
          <IconButton
            size="small"
            label="Search the code"
            keys={formatCombo("Mod+F")}
            onClick={onFind}
          >
            <Search aria-hidden="true" size={14} />
          </IconButton>
        ) : null}
      </span>
    </div>
  );
}

/** "2 flows and 1 schedule use it", from what uses a thing. */
export function usedByWords(uses: Reference[]): string {
  const by = new Map<string, Set<string>>();
  for (const one of uses) {
    const kind = one.by.kind.replaceAll("_", " ");
    by.set(kind, (by.get(kind) ?? new Set()).add(one.by.path));
  }
  if (by.size === 0) return "Nothing deployed uses it.";
  const parts = [...by].map(
    ([kind, paths]) => `${paths.size} ${kind}${paths.size === 1 ? "" : "s"}`,
  );
  const total = [...by.values()].reduce((sum, paths) => sum + paths.size, 0);
  const said =
    parts.length === 1
      ? (parts[0] as string)
      : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${said} ${total === 1 ? "uses" : "use"} it.`;
}

/**
 * The editor's ⋯ menu: the rare acts, kept away from Run and Deploy (F9). Rename or move, offer
 * to an agent, delete the draft, and delete the script, which says first what uses it.
 */
export function EditorMenu({
  root,
  link,
  kind,
  noun,
  path,
  state,
  deployedVersion,
  dirty,
  busy,
  draft,
  onRenamed,
  onRemoved,
}: {
  root: string;
  link: string;
  kind: string;
  noun: string;
  path: string;
  state: "draft" | "deployed" | "repository";
  /** The version deployed, or nothing for one never deployed. */
  deployedVersion: number | undefined;
  dirty: boolean;
  busy: boolean;
  /** The editor's save, which takes the revision that a rename saved. */
  draft: RenamesDraft;
  onRenamed: (path: string) => void;
  onRemoved: (result: RemoveResult) => void;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [offering, setOffering] = useState(false);
  const deployed = deployedVersion !== undefined;
  const ownership = state === "repository" ? "code" : "ui";
  const uses = useReferences(root, kind === "script" ? "script" : "none", kind === "script");
  const users = uses(path);
  const named = [...new Set(users.map((one) => one.by.path))];
  const usesSaid = uses.failed
    ? "What uses it could not be read."
    : !uses.loaded
      ? "Reading what uses it…"
      : usedByWords(users);
  const dropDraft = useRemoveDraft({ root, kind, path, noun, state: "draft", onDone: onRemoved });
  const remove = useRemoveDraft({
    root,
    kind,
    path,
    noun,
    state: "deployed",
    // biome-ignore lint/suspicious/noThenProperty: useRemoveDraft's own name for what follows its words
    then: uses.failed
      ? "What uses it could not be read, so it is not listed here."
      : named.length > 0
        ? `Used by ${named.length}: ${listed(named)}.`
        : "Nothing deployed uses it.",
    onDone: onRemoved,
  });
  const offer = useNeeds(
    kind === "script" && deployed
      ? {
          base: root,
          permission: "binding:write",
          what: "who may use this",
          resource: { kind, path },
        }
      : undefined,
  );
  const renameWhy = renameRefusal({ ownership, path, kind }, { unsaved: dirty });
  const [, , tenantId = "", , workspaceId = ""] = root.split("/");

  const items: MenuItem[] = [
    {
      label: "Rename or move…",
      icon: <Pencil aria-hidden="true" size={14} />,
      description: renameWhy ?? path,
      disabled: renameWhy !== undefined,
      onSelect: () => setRenaming(true),
    },
    ...(kind === "script"
      ? [
          {
            label: "Offer to an agent…",
            icon: <Bot aria-hidden="true" size={14} />,
            description: !deployed
              ? "Deploy it first. An agent runs what is deployed."
              : (offer.reason ?? "Let an agent run it as a tool"),
            disabled: !deployed || !offer.can,
            onSelect: () => setOffering(true),
          },
        ]
      : []),
    ...(state === "draft"
      ? [
          {
            label: "Delete draft",
            icon: <Undo2 aria-hidden="true" size={14} />,
            description: deployed
              ? `Back to what is deployed, v${deployedVersion}`
              : `It was never deployed, so the ${noun} is gone.`,
            disabled: busy || dropDraft.busy,
            onSelect: () => void dropDraft.run(opener.current),
          },
        ]
      : []),
    ...(deployed && state !== "repository"
      ? [
          {
            label: "Delete…",
            icon: <Trash2 aria-hidden="true" size={14} />,
            danger: true,
            separated: true,
            description: `Asks first. ${usesSaid}`,
            disabled: busy || remove.busy,
            onSelect: () => void remove.run(opener.current),
          },
        ]
      : []),
  ];

  return (
    <>
      <span
        className="inline-flex"
        onPointerDownCapture={(event) => {
          opener.current = event.currentTarget.querySelector("button");
        }}
        onKeyDownCapture={(event) => {
          opener.current = event.currentTarget.querySelector("button");
        }}
      >
        <Menu
          label={<Ellipsis aria-hidden="true" size={16} />}
          ariaLabel={`More for ${path}`}
          align="end"
          wide
          triggerClassName={iconClassesOf("quiet", "medium")}
          items={items}
        />
      </span>
      <IdentityDialog
        root={root}
        link={link}
        row={{ path, kind, ownership }}
        open={renaming}
        onClose={() => setRenaming(false)}
        opener={opener}
        draft={draft}
        onDone={onRenamed}
      />
      {kind === "script" && deployed ? (
        <OfferToAgent
          open={offering}
          onClose={() => setOffering(false)}
          tenantId={tenantId}
          workspaceId={workspaceId}
          kind="script"
          path={path}
        />
      ) : null}
    </>
  );
}

/** Which drafts a test run is built with. */
export type DraftsChoice = "own" | "all";

const DRAFTS: Record<DraftsChoice, { label: string; said: string }> = {
  own: {
    label: "its own drafts",
    said: "This script's draft, and the drafts of what it names.",
  },
  all: {
    label: "all drafts",
    said: "Every draft of the workspace. A draft that does not build stops the run.",
  },
};

/** Run draft, and beside it the drafts it is built with, each saying what it does (F2). */
export function RunDraft({
  busy,
  disabled,
  drafts,
  onDrafts,
  onRun,
}: {
  busy: boolean;
  disabled?: string | undefined;
  drafts: DraftsChoice;
  onDrafts: (choice: DraftsChoice) => void;
  onRun: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Outlined, as in the header: Deploy is the page's one filled button (§5). */}
        <Button
          loading={busy}
          disabled={disabled !== undefined}
          {...(disabled ? { tooltip: disabled } : {})}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          onClick={onRun}
        >
          <Play aria-hidden="true" size={14} /> Run draft{" "}
          <span aria-hidden="true" className="hidden sm:inline">
            <Kbd>{keysOf("run")}</Kbd>
          </span>
        </Button>
        <span className="flex items-center gap-2 text-meta text-ink-muted">
          With
          <Menu
            label={DRAFTS[drafts].label}
            ariaLabel={`Run with ${DRAFTS[drafts].label}`}
            align="end"
            wide
            items={(Object.keys(DRAFTS) as DraftsChoice[]).map((choice) => ({
              label: `With ${DRAFTS[choice].label}`,
              description: DRAFTS[choice].said,
              current: choice === drafts,
              onSelect: () => onDrafts(choice),
            }))}
          />
        </span>
      </div>
      <p className="m-0 text-meta text-ink-muted">
        On a worker, from this draft. Nothing is deployed.
      </p>
    </div>
  );
}

/**
 * The inputs kept to test this script, in this browser: "Save as a test input" keeps the one in
 * the form, and choosing one puts it back in the form.
 */
export function KeptInputs({
  root,
  path,
  current,
  onChoose,
}: {
  root: string;
  path: string;
  current: () => unknown;
  onChoose: (input: unknown) => void;
}) {
  const [kept, setKept] = useState<KeptInput[]>(() => keptInputs(root, path));
  useEffect(() => setKept(keptInputs(root, path)), [root, path]);
  const save = async () => {
    const input = current();
    const name = await ask.prompt({
      title: "Save as a test input",
      label: "Name",
      initial: inputName(input),
      maxLength: 60,
      action: "Save",
      hint: "Kept in this browser, for this script. Up to 10 are kept.",
    });
    if (name === null) return;
    try {
      setKept(keepInput(root, path, name.trim() || inputName(input), input));
      notify.success(`Saved the input as ${name.trim() || inputName(input)}.`);
    } catch (error) {
      notify.error(error);
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button size="small" variant="quiet" onClick={() => void save()}>
        Save as a test input
      </Button>
      {kept.length > 0 ? (
        <Menu
          label={`Test inputs (${kept.length})`}
          ariaLabel={`Test inputs of ${path}`}
          wide
          items={[
            ...kept.map((one) => ({
              label: one.name,
              description: `Saved ${ago(one.savedAt)}. Puts it in the form.`,
              onSelect: () => onChoose(one.input),
            })),
            ...kept.map((one, index) => ({
              label: `Delete ${one.name}`,
              icon: <Trash2 aria-hidden="true" size={14} />,
              danger: true,
              separated: index === 0,
              onSelect: () => setKept(dropInput(root, path, one.name)),
            })),
          ]}
        />
      ) : null}
    </span>
  );
}

/**
 * The result of a test run, in the test tab: its state, when it ran, how long it took and its
 * memory; then what it returned, or its log. A failure says why, and where in the code.
 */
export function TestResult({
  root,
  link,
  runId,
  view,
  onView,
  onLocation,
  label = "The test run's result",
}: {
  root: string;
  link: string;
  runId: string;
  view: "returned" | "log";
  onView: (view: "returned" | "log") => void;
  onLocation: (at: { line: number; column: number }) => void;
  /** Names the section for screen readers. */
  label?: string;
}) {
  const { run, lines, earlier, error } = useLiveRun(root, runId);
  const insight = useLoad<{ location?: { file: string; line: number; column: number } }>(
    run && !["queued", "running"].includes(run.status) ? `${root}/runs/${runId}/insight` : null,
  );
  if (error && !run) return <p className="m-0 text-danger">{error}</p>;
  if (!run) return <Loading />;
  const active = run.status === "queued" || run.status === "running";
  const failed = run.status === "failed";
  const location = insight.data?.location;
  const logCount = earlier + lines.length;
  return (
    <section aria-label={label} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <StatePill state={run.state} detail={runFacts(run)} />
        </span>
        <SegmentedControl
          label="What to show of the run"
          size="small"
          value={view}
          options={[
            { value: "returned", label: failed ? "Error" : "Returned" },
            { value: "log", label: logCount > 0 ? `Log ${logCount}` : "Log" },
          ]}
          onChange={onView}
        />
      </div>
      {view === "returned" ? (
        active ? (
          <p className="m-0 text-meta text-ink-muted">It has not returned yet.</p>
        ) : failed ? (
          <div className="flex flex-col gap-2 rounded-panel border border-danger/40 bg-danger-soft/40 p-3">
            <span className="flex items-center gap-2 font-medium text-danger">
              <CircleX aria-hidden="true" size={14} /> Why it failed
            </span>
            <p className="m-0 font-mono text-code break-words">
              {run.error?.message ?? "It failed without a message."}
            </p>
            {location ? (
              <Button
                size="small"
                className="self-start"
                onClick={() => onLocation({ line: location.line, column: location.column })}
              >
                Go to line {location.line}
              </Button>
            ) : null}
          </div>
        ) : run.output === undefined ? (
          <p className="m-0 text-meta text-ink-muted">It returned nothing.</p>
        ) : (
          <CodeEditor
            label={`What the run of ${run.script} returned`}
            path={`test-runs/${run.id}.json`}
            language="json"
            readOnly
            height="16rem"
            value={JSON.stringify(run.output, null, 2)}
          />
        )
      ) : (
        <LogViewer
          lines={lines}
          firstLine={earlier + 1}
          live={active}
          maxHeight="24rem"
          fileName={`${run.script.replaceAll("/", "-")}-${run.id.slice(-12)}.log`}
          empty={active ? "Waiting for the first line…" : "The script logged nothing."}
        />
      )}
      <PublishedEvents root={root} runId={runId} />
      <Link to={`${link}/runs/${runId}`} className="inline-flex w-fit items-center gap-1 text-meta">
        Open the run <ArrowUpRight aria-hidden="true" size={14} />
      </Link>
    </section>
  );
}

/** "just now · 1.4 s · 38 MB": when a run started, how long it took, and its memory. */
export function runFacts(
  run: Pick<LiveRun, "createdAt" | "startedAt" | "finishedAt"> & {
    peakMemoryMb?: number | null;
  },
): string {
  return [
    ago(run.startedAt ?? run.createdAt),
    run.startedAt && run.finishedAt ? between(run.startedAt, run.finishedAt) : undefined,
    typeof run.peakMemoryMb === "number" ? `${run.peakMemoryMb} MB` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What one test run published, said once there is any. */
function PublishedEvents({ root, runId }: { root: string; runId: string }) {
  const [tick, setTick] = useState(0);
  const events = useLoad<{ items: { id: string; name: string }[] }>(
    `${root}/events?run=${runId}&limit=20&tick=${tick}`,
  );
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 3000);
    const stop = setTimeout(() => clearInterval(timer), 60_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, []);
  const names = [...new Set((events.data?.items ?? []).map((event) => event.name))];
  if (names.length === 0) return null;
  return (
    <p className="m-0 text-meta text-ink-muted">
      It published{" "}
      {names.map((name, index) => (
        <span key={name}>
          {index > 0 ? ", " : ""}
          <code className="font-mono text-code">{name}</code>
        </span>
      ))}
      .
    </p>
  );
}

/** Runs the draft now, from the ⌘↵ of a page or a button: one way, used by both. */
export const startTestRun = (root: string, script: string, input: unknown, drafts: DraftsChoice) =>
  api.post<{ runId: string }>(`${root}/test-runs`, {
    script,
    input,
    ...(drafts === "all" ? { withAllDrafts: true } : {}),
  });
