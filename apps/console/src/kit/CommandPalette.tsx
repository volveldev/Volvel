import * as fuzzy from "@volvel/markup/fuzzy";
import { CheckboxField, Closing, Dialog, Kbd } from "@volvel/ui";
import {
  Activity,
  BookOpen,
  Boxes,
  Braces,
  CircleHelp,
  CornerDownLeft,
  Database,
  FileCode2,
  FileSearch,
  Folder,
  Keyboard,
  KeyRound,
  type LucideIcon,
  Network,
  Pin,
  PinOff,
  Play,
  Plug,
  Radio,
  RotateCw,
  Search,
  Sparkles,
  Table2,
  User,
  Workflow,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { openAssistant, openHelp } from "../help/store.ts";
import { InputDialog } from "../InputDialog.tsx";
import { usePreference } from "../prefs.ts";
import { navigate } from "../router.tsx";
import { useThemeChoice } from "../theme.ts";
import { type Pinnable, useCurrent } from "./current.ts";
import {
  formatCombo,
  isMac,
  isShortcutOn,
  OPEN_PALETTE,
  OPEN_SHORTCUTS,
  openShortcuts,
  turnsOff,
  useShortcut,
  useSingleKeys,
} from "./keys.ts";
import { useDelayed } from "./LoadState.tsx";
import { moveActive } from "./listbox.ts";
import { folderHref, objectHref } from "./objects.tsx";
import { type OwnedIn, ownedInWord } from "./ownership.ts";
import { SCOPES, SHORTCUTS, type ShortcutId } from "./shortcuts.ts";
import { Truncate } from "./Truncate.tsx";

export interface Destination {
  key: string;
  label: string;
  /** Where it is: "Acme › Orders dev", shown after the label. */
  where?: string;
  to: string;
  icon?: LucideIcon;
}

/** Something the search found, as `GET /tenants/:t/search` gives it. */
export interface Found {
  kind: string;
  id: string;
  ref: string;
  workspaceId: string | null;
  workspaceSlug: string | null;
  title: string;
  hint: string | null;
  /** A resource's path, or a folder's own: shown beside its title when it has one. */
  path?: string | undefined;
  /** For a model or a folder: where it is kept (#485). */
  keptIn?: OwnedIn | undefined;
}

/** One line of the palette. */
interface Item {
  key: string;
  label: string;
  /** A path, in the code face beside the label, when the label is a title (decision 0031). */
  path?: string | undefined;
  /** The label is a path itself, without a title: in the code face. */
  mono?: boolean | undefined;
  where?: string | undefined;
  icon?: LucideIcon | undefined;
  section: string;
  open: () => void;
  /** What ⌘↵ does with it: Run, Start, Pause, Run again. */
  secondary?: { label: string; run: () => void } | undefined;
  /** Something found, which ⌘P pins or unpins. */
  pin?: Pinnable | undefined;
  danger?: boolean | undefined;
}

/** The section of a failed search's Try again: first, with what failed said above it. */
const FAILED_SECTION = "Search";
const FAILED = "The search failed. What is typed may still be there; try again.";
/** Said above the search of All resources, when nothing matches. */
const nothingMatches = (text: string) => `Nothing matches “${text}”.`;

/** Each kind's icon: the palette's results, and the rows of a folder's order (#859). */
export const KIND_ICON: Record<string, LucideIcon> = {
  script: FileCode2,
  flow: Workflow,
  app: Boxes,
  interface: Boxes,
  table: Table2,
  // A model and the derived table it builds are one thing (decision 0013): found as the table.
  model: Table2,
  pipeline: Network,
  // A folder's file (decision 0031).
  folder: Folder,
  trigger: Zap,
  schedule: Zap,
  connection: Plug,
  event: Radio,
  doc: BookOpen,
  variable: Braces,
  secret: KeyRound,
  query: FileSearch,
  data_source: Database,
  run: Play,
  flow_run: Play,
  // A request to run models: the icon the run log gives a model's run.
  pipeline_run: Network,
  member: User,
  end_user: User,
};
const KIND_LABEL: Record<string, string> = {
  script: "Script",
  flow: "Flow",
  app: "App",
  interface: "App Builder",
  table: "Table",
  model: "Derived table",
  pipeline: "Pipeline",
  folder: "Folder",
  trigger: "Trigger",
  schedule: "Schedule",
  connection: "Connection",
  event: "Event",
  doc: "Page",
  variable: "Variable",
  secret: "Secret",
  query: "Query",
  data_source: "Data source",
  run: "Run",
  flow_run: "Flow run",
  pipeline_run: "Model run",
  member: "Member",
  end_user: "End user",
};
const SECTIONS = [
  // The open object's own commands come first, under its own heading.
  "Pinned",
  "Recent",
  "This workspace",
  "Other workspaces",
  "Runs",
  "People",
  "Screens",
  "Actions",
  "Select",
];

/** Items in their sections, each with its place in the whole list, for the arrow keys. */
function groupsOf(items: Item[]): [string, [Item, number][]][] {
  const groups = new Map<string, [Item, number][]>();
  items.forEach((item, index) => {
    const group = groups.get(item.section) ?? [];
    group.push([item, index]);
    groups.set(item.section, group);
  });
  return [...groups];
}

/** Opens on ⌘K or Ctrl+K anywhere, from the header's search box, and when asked by `openPalette`. */
export function useCommandKey(open: () => void) {
  useShortcut("palette", open);
  useEffect(() => {
    addEventListener(OPEN_PALETTE, open);
    return () => removeEventListener(OPEN_PALETTE, open);
  }, [open]);
}

/** Where a found thing's page is. */
export function pageOf(tenantId: string, found: Found): string {
  if (found.kind === "member") return `/t/${tenantId}/members/${found.id}`;
  if (found.kind === "end_user") return `/t/${tenantId}/end-users?user=${found.id}`;
  const ws = `/t/${tenantId}/workspaces/${found.workspaceId}`;
  switch (found.kind) {
    // A folder is found by its own path, and opens its folder page (decision 0031).
    case "folder":
      return folderHref(ws, found.ref);
    // Its page, where its runs, schedule and source are; ⌘↵ runs it, and Edit is one press there.
    case "script":
      return `${ws}/scripts/${found.ref}`;
    case "app":
      // By path, which a recent item has and the page matches (an ID is matched too).
      return `${ws}/apps?app=${encodeURIComponent(found.ref)}`;
    case "doc":
      return `${ws}/docs/${found.ref}`;
    case "flow":
    case "interface":
    case "table":
    case "trigger":
    case "schedule":
    case "connection":
    case "variable":
    case "secret":
    case "query":
    case "data_source":
    case "event":
    case "model":
    case "pipeline":
      return objectHref(ws, found.kind, found.ref);
    case "pipeline_run":
      return `${ws}/pipeline-runs/${found.id}`;
    default:
      return `${ws}/runs/${found.id}`;
  }
}

/** What was typed, read for its prefix: `>` runs, `#` resources, `/` actions, `@` people. */
function readQuery(query: string): {
  mode: "all" | "runs" | "resources" | "actions" | "people";
  text: string;
} {
  const first = query.charAt(0);
  const text = query.slice(1).trim();
  if (first === ">") return { mode: "runs", text };
  if (first === "#") return { mode: "resources", text };
  if (first === "/") return { mode: "actions", text };
  if (first === "@") return { mode: "people", text };
  return { mode: "all", text: query.trim() };
}

type Picking = "script" | "flow" | "pause" | "resume" | "workspace";

/**
 * Jump to a screen, find a script, a flow or a run by name or ID, or do
 * something: run a script, start a flow, pause a trigger. Recent things first.
 */
export function CommandPalette({
  open,
  onClose,
  destinations,
  tenantId,
  workspaceId,
  workspaceType,
  workspaces = [],
  assistant = false,
}: {
  open: boolean;
  onClose: () => void;
  destinations: Destination[];
  tenantId?: string | undefined;
  workspaceId?: string | undefined;
  workspaceType?: string | undefined;
  workspaces?: { id: string; name: string }[];
  /** Whether the person has the assistant here, for "Ask the assistant". */
  assistant?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<Found[]>([]);
  const [recent, setRecent] = useState<(Found & { visitedAt: string })[]>([]);
  const [picking, setPicking] = useState<Picking>();
  const [choices, setChoices] = useState<Item[]>([]);
  const [starting, setStarting] = useState<{
    kind: "script" | "flow";
    path: string;
    workspaceId: string;
    schema: Record<string, unknown> | undefined;
  }>();
  const [theme, setTheme] = useThemeChoice();
  const list = useRef<HTMLDivElement>(null);
  const asked = useRef(0);
  const current = useCurrent();
  const [pins, setPins] = usePreference<Pinnable[]>(`palette.pins:${tenantId ?? "none"}`, []);
  const pinned = (one: Pinnable) =>
    pins.some((pin) => pin.kind === one.kind && pin.ref === one.ref);
  const togglePin = (one: Pinnable) => {
    const next = pinned(one)
      ? pins.filter((pin) => !(pin.kind === one.kind && pin.ref === one.ref))
      : [one, ...pins].slice(0, 12);
    setPins(next.length > 0 ? next : undefined);
    notify.success(
      pinned(one) ? `${one.title} is unpinned.` : `${one.title} is pinned to the palette.`,
    );
  };
  const [searching, setSearching] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const [again, setAgain] = useState(0);
  const slow = useDelayed(searching, 300);
  const ws = tenantId && workspaceId ? `/tenants/${tenantId}/workspaces/${workspaceId}` : undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: starts empty each time it opens
  useEffect(() => {
    setQuery("");
    setActive(0);
    setPicking(undefined);
    setFound([]);
    if (!open || !tenantId) return;
    api
      .get<{ items: (Found & { visitedAt: string; workspaceId: string })[] }>(
        `/me/recent-items?tenant=${tenantId}`,
      )
      .then(
        (answer) =>
          setRecent(
            answer.items.map((one) => ({
              ...one,
              id: one.ref,
              hint: null,
            })),
          ),
        () => setRecent([]),
      );
  }, [open]);

  const { mode, text } = readQuery(query);

  // What the server finds, asked for once typing pauses. An older answer is dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is Try again: it asks once more
  useEffect(() => {
    setFailure(undefined);
    if (!open || !tenantId || picking || mode === "actions" || text === "") {
      setFound([]);
      setSearching(false);
      return;
    }
    const mine = ++asked.current;
    setSearching(true);
    const timer = setTimeout(() => {
      const only = mode === "all" ? "" : `&only=${mode}`;
      const here = workspaceId ? `&workspace=${workspaceId}` : "";
      api
        .get<{ items: Found[] }>(
          `/tenants/${tenantId}/search?q=${encodeURIComponent(text)}${here}${only}`,
        )
        .then(
          (answer) => {
            if (mine !== asked.current) return;
            setFound(answer.items);
            setSearching(false);
          },
          (error) => {
            if (mine !== asked.current) return;
            // A search that failed says so: it is not "nothing matches".
            setFound([]);
            setFailure(error);
            setSearching(false);
          },
        );
    }, 150);
    return () => clearTimeout(timer);
  }, [open, tenantId, workspaceId, mode, text, picking, again]);

  const close = () => onClose();

  /** Opens the form a script or a flow takes, and starts it. */
  const start = async (kind: "script" | "flow", path: string, inWorkspace: string) => {
    if (!tenantId) return;
    const root = `/tenants/${tenantId}/workspaces/${inWorkspace}`;
    let schema: Record<string, unknown> | undefined;
    try {
      if (kind === "script") {
        const resource = await api.get<{ body: { input?: Record<string, unknown> } }>(
          `${root}/resources/${path}`,
        );
        schema = resource.body.input;
      } else {
        const flows = await api.get<{
          items: { path: string; manualInput: Record<string, unknown> | null }[];
        }>(`${root}/flows`);
        schema = flows.items.find((one) => one.path === path)?.manualInput ?? undefined;
      }
    } catch {
      // Without its schema, the input is asked for as JSON.
    }
    close();
    setStarting({ kind, path, workspaceId: inWorkspace, schema });
  };

  const pause = async (path: string, node: string, on: boolean) => {
    if (!ws) return;
    const at = `${ws}/trigger-pauses/${path}${node ? `?node=${encodeURIComponent(node)}` : ""}`;
    try {
      if (on) await api.put(at, {});
      else await api.delete(at);
      notify.success(on ? `${path} is paused.` : `${path} is resumed.`);
    } catch (error) {
      notify.error(error);
    }
    close();
  };

  /** What a picker offers, read when it opens. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per picker
  useEffect(() => {
    if (!picking) return;
    setChoices([]);
    if (picking === "workspace") {
      setChoices(
        workspaces.map((one) => ({
          key: `pick-${one.id}`,
          label: one.name,
          section: "Select",
          icon: Boxes,
          open: () => {
            close();
            navigate(`/t/${tenantId}/workspaces/${one.id}/overview`);
          },
        })),
      );
      return;
    }
    if (!ws || !workspaceId) return;
    const load = async (): Promise<Item[]> => {
      if (picking === "script") {
        const scripts = await api.get<{
          items: { path: string; description?: string; deployed?: boolean }[];
        }>(`${ws}/scripts`);
        // Only what runs here can be started: a script that is only a draft cannot yet.
        return scripts.items
          .filter((one) => one.deployed !== false)
          .map((one) => ({
            key: `pick-${one.path}`,
            label: one.path,
            where: one.description,
            section: "Select",
            icon: FileCode2,
            open: () => void start("script", one.path, workspaceId),
          }));
      }
      if (picking === "flow") {
        const flows = await api.get<{
          items: { path: string; triggers: string[]; version?: number | null }[];
        }>(`${ws}/flows`);
        // Only what runs here can be started: a flow that is only a draft cannot yet.
        return flows.items
          .filter((one) => one.triggers.includes("manual") && one.version !== null)
          .map((one) => ({
            key: `pick-${one.path}`,
            label: one.path,
            section: "Select",
            icon: Workflow,
            open: () => void start("flow", one.path, workspaceId),
          }));
      }
      const triggers = await api.get<{
        items: { path: string; node: string; type: string; paused: unknown }[];
      }>(`${ws}/triggers`);
      return triggers.items
        .filter((one) => (picking === "pause" ? !one.paused : one.paused))
        .map((one) => ({
          key: `pick-${one.path}#${one.node}`,
          label: one.node ? `${one.path}#${one.node}` : one.path,
          where: one.type,
          section: "Select",
          icon: Zap,
          open: () => void pause(one.path, one.node, picking === "pause"),
        }));
    };
    load().then(setChoices, (error) => notify.error(error));
  }, [picking]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the helpers it calls read only what is listed
  const items = useMemo<Item[]>(() => {
    // Every word must match the label or where it is, as every search matches (#733).
    const matches = (label: string, where?: string) => fuzzy.matches(text, label, where);
    if (picking) return fuzzy.rank(text, choices, ["label", "where"]);

    const actions: Item[] = [
      ...(ws && workspaceId
        ? [
            {
              key: "a-run",
              label: "Run script…",
              icon: Play,
              section: "Actions",
              open: () => {
                setQuery("");
                setPicking("script");
              },
            },
            {
              key: "a-start",
              label: "Start flow…",
              icon: Workflow,
              section: "Actions",
              open: () => {
                setQuery("");
                setPicking("flow");
              },
            },
            ...(workspaceType === "dev"
              ? [
                  {
                    key: "a-new-script",
                    label: "New script",
                    icon: FileCode2,
                    section: "Actions",
                    open: () => {
                      close();
                      navigate(`/t/${tenantId}/workspaces/${workspaceId}/scripts/new`);
                    },
                  },
                  {
                    key: "a-new-flow",
                    label: "New flow",
                    icon: Workflow,
                    section: "Actions",
                    open: () => {
                      close();
                      navigate(`/t/${tenantId}/workspaces/${workspaceId}/flows/new`);
                    },
                  },
                ]
              : []),
            {
              key: "a-pause",
              label: "Pause trigger…",
              icon: Zap,
              section: "Actions",
              open: () => {
                setQuery("");
                setPicking("pause");
              },
            },
            {
              key: "a-resume",
              label: "Resume trigger…",
              icon: Zap,
              section: "Actions",
              open: () => {
                setQuery("");
                setPicking("resume");
              },
            },
            {
              key: "a-copy",
              label: "Copy workspace ID",
              icon: Braces,
              section: "Actions",
              open: () => {
                void navigator.clipboard?.writeText(workspaceId).catch(() => {});
                notify.success("The workspace ID is copied.");
                close();
              },
            },
          ]
        : []),
      ...(tenantId && workspaces.length > 1
        ? [
            {
              key: "a-switch",
              label: "Switch workspace…",
              icon: Boxes,
              section: "Actions",
              open: () => {
                setQuery("");
                setPicking("workspace");
              },
            },
          ]
        : []),
      {
        key: "a-theme",
        label: `Switch to ${theme === "dark" ? "light" : "dark"} theme`,
        icon: Activity,
        section: "Actions",
        open: () => {
          setTheme(theme === "dark" ? "light" : "dark");
          close();
        },
      },
      {
        key: "a-api",
        label: "Open the API description",
        icon: Braces,
        section: "Actions",
        open: () => {
          close();
          window.open("/api/v1/openapi.json", "_blank", "noopener");
        },
      },
      {
        key: "a-help",
        label: "Help for this page",
        icon: CircleHelp,
        section: "Actions",
        open: () => {
          close();
          openHelp();
        },
      },
      ...(assistant
        ? [
            {
              key: "a-assistant",
              label: "Ask the assistant",
              icon: Sparkles,
              section: "Actions",
              open: () => {
                close();
                openAssistant();
              },
            },
          ]
        : []),
      {
        key: "a-keys",
        label: "Keyboard shortcuts",
        icon: Keyboard,
        section: "Actions",
        open: () => {
          close();
          openShortcuts();
        },
      },
    ];
    if (mode === "actions") return actions.filter((one) => matches(one.label));

    const entity = (one: Found, section: string): Item => {
      const inWorkspace = one.workspaceId ?? workspaceId ?? "";
      const secondary =
        one.kind === "script"
          ? { label: "Run", run: () => void start("script", one.ref, inWorkspace) }
          : one.kind === "flow"
            ? { label: "Start", run: () => void start("flow", one.ref, inWorkspace) }
            : one.kind === "run" || one.kind === "flow_run" || one.kind === "pipeline_run"
              ? {
                  label: "Run again",
                  run: async () => {
                    const root = `/tenants/${tenantId}/workspaces/${inWorkspace}`;
                    const sure = await ask.confirm({
                      title: `Run ${one.title} again?`,
                      text:
                        one.kind === "pipeline_run"
                          ? "The same request runs again. Each model reads its inputs again, on what is deployed now."
                          : "With the same input, on the version it ran.",
                      action: "Run again",
                    });
                    if (!sure) return;
                    try {
                      if (one.kind === "pipeline_run") {
                        const made = await api.post<{ pipelineRun: { id: string } }>(
                          `${root}/pipeline-runs/${one.id}/retry`,
                        );
                        close();
                        navigate(
                          `/t/${tenantId}/workspaces/${inWorkspace}/pipeline-runs/${made.pipelineRun.id}`,
                        );
                        return;
                      }
                      const made =
                        one.kind === "run"
                          ? await api.post<{ id: string }>(`${root}/runs/${one.id}/rerun`, {})
                          : await api.post<{ id: string }>(`${root}/flow-runs/${one.id}/retry`, {
                              from: "start",
                            });
                      close();
                      navigate(`/t/${tenantId}/workspaces/${inWorkspace}/runs/${made.id}`);
                    } catch (error) {
                      notify.error(error);
                    }
                  },
                }
              : undefined;
      return {
        key: `${section}-${one.kind}-${one.id}`,
        label: one.title,
        path: one.path && one.path !== one.title ? one.path : undefined,
        mono: one.path !== undefined && one.path === one.title,
        where: [
          KIND_LABEL[one.kind] ?? one.kind,
          one.keptIn ? ownedInWord(one.keptIn) : undefined,
          one.workspaceSlug,
          one.hint,
        ]
          .filter(Boolean)
          .join(" · "),
        icon: KIND_ICON[one.kind],
        section,
        open: () => {
          close();
          if (tenantId) navigate(pageOf(tenantId, one));
        },
        secondary,
        pin: {
          kind: one.kind,
          ref: one.ref,
          id: one.id,
          workspaceId: one.workspaceId,
          workspaceSlug: one.workspaceSlug,
          title: one.title,
          ...(one.path ? { path: one.path } : {}),
        },
      };
    };

    const screens: Item[] = fuzzy
      .rank(text, destinations, ["label", "where"])
      .map((destination) => ({
        key: `d-${destination.key}`,
        label: destination.label,
        where: destination.where,
        icon: destination.icon,
        section: "Screens",
        open: () => {
          close();
          navigate(destination.to);
        },
      }));

    // What the page on screen shows comes first: with a run open, Run again is one press away.
    // Typed words find them too, so "Fire it now" is reached by typing it.
    const here: Item[] =
      mode === "all" && current
        ? [
            ...current.commands.map((command) => ({
              key: `c-${command.key}`,
              label: command.label,
              icon: command.icon,
              danger: command.danger,
              section: current.heading,
              open: () => {
                close();
                void command.run();
              },
            })),
            ...(current.pin
              ? [
                  {
                    key: "c-pin",
                    label: pinned(current.pin) ? "Unpin from the palette" : "Pin to the palette",
                    icon: pinned(current.pin) ? PinOff : Pin,
                    section: current.heading,
                    open: () => {
                      togglePin(current.pin as Pinnable);
                      close();
                    },
                  },
                ]
              : []),
          ]
        : [];
    if (text === "") {
      const pinnedItems = pins.map((one) =>
        entity({ ...one, workspaceSlug: one.workspaceSlug ?? null, hint: null }, "Pinned"),
      );
      return [
        ...here,
        ...pinnedItems,
        ...recent
          .filter((one) => !pins.some((pin) => pin.kind === one.kind && pin.ref === one.ref))
          .slice(0, 8)
          .map((one) => entity(one, "Recent")),
        ...(mode === "all" ? screens.slice(0, 12) : []),
        ...(mode === "all" ? actions.slice(0, 4) : []),
      ];
    }
    const sectionOf = (one: Found) =>
      one.kind === "run" || one.kind === "flow_run" || one.kind === "pipeline_run"
        ? "Runs"
        : one.kind === "member" || one.kind === "end_user"
          ? "People"
          : one.workspaceId === workspaceId
            ? "This workspace"
            : "Other workspaces";
    const results = found.map((one) => entity(one, sectionOf(one)));
    if (mode !== "all") return results;
    return [
      ...here.filter((one) => matches(one.label)),
      ...results,
      ...screens.slice(0, 20),
      ...actions.filter((one) => matches(one.label)),
    ];
  }, [
    text,
    mode,
    picking,
    choices,
    found,
    recent,
    destinations,
    tenantId,
    workspaceId,
    workspaceType,
    workspaces,
    theme,
    current,
    pins,
    assistant,
  ]);

  // Lines grouped by section, in the sections' order. A failed search offers Try again first: an
  // option, so the arrows reach it and Enter asks again, with the focus kept in the search.
  // Nothing matches: the search of All resources is offered, as an option the arrows reach.
  const unmatched =
    !failure &&
    !searching &&
    items.length === 0 &&
    !picking &&
    text !== "" &&
    (mode === "all" || mode === "resources") &&
    Boolean(tenantId && workspaceId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `close` only calls `onClose`
  const ordered = useMemo(() => {
    const sorted = [...items].sort(
      (a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section),
    );
    if (unmatched) {
      return [
        {
          key: "search-resources",
          label: `Search All resources for “${text}”`,
          icon: Search,
          section: FAILED_SECTION,
          open: () => {
            close();
            navigate(
              `/t/${tenantId}/workspaces/${workspaceId}/resources?q=${encodeURIComponent(text)}`,
            );
          },
        },
      ];
    }
    if (!failure) return sorted;
    const retry: Item = {
      key: "search-again",
      label: "Try again",
      icon: RotateCw,
      section: FAILED_SECTION,
      open: () => setAgain((count) => count + 1),
    };
    return [retry, ...sorted];
  }, [items, failure, unmatched, text, tenantId, workspaceId]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const placeholder = picking
    ? {
        script: "Select the script to run",
        flow: "Select the flow to start",
        pause: "Select the trigger to pause",
        resume: "Select the trigger to resume",
        workspace: "Select a workspace",
      }[picking]
    : "Find anything. > runs, # resources, / actions, @ people";

  const mac = isMac();
  return (
    <>
      <Dialog open={open} onClose={onClose} title="Go to" size="palette">
        <div className="flex flex-col gap-2">
          <label className="flex h-10 items-center gap-2 rounded-control border border-line-strong bg-structure px-3">
            <Search aria-hidden="true" size={16} className="text-ink-subtle" />
            <input
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls="command-results"
              aria-activedescendant={ordered[active] ? `command-${ordered[active].key}` : undefined}
              aria-label={placeholder}
              placeholder={placeholder}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (moveActive(event, { count: ordered.length, active, setActive, edges: false })) {
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  const chosen = ordered[active];
                  if (!chosen) return;
                  if ((event.metaKey || event.ctrlKey) && chosen.secondary) chosen.secondary.run();
                  else chosen.open();
                } else if (event.key === "Backspace" && query === "" && picking) {
                  setPicking(undefined);
                } else if (
                  event.key.toLowerCase() === "p" &&
                  (isMac() ? event.metaKey : event.ctrlKey) &&
                  ordered[active]?.pin
                ) {
                  // ⌘P pins what is chosen, so it is first the next time.
                  event.preventDefault();
                  togglePin(ordered[active].pin as Pinnable);
                }
              }}
              className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-ink-subtle"
            />
          </label>
          {/* A listbox holds options only: a failed search is said here, and shown in the list. */}
          <p role="alert" className="sr-only">
            {failure ? FAILED : unmatched ? nothingMatches(text) : ""}
          </p>
          <div
            id="command-results"
            ref={list}
            role="listbox"
            aria-label="Results"
            aria-busy={searching || undefined}
            className="max-h-[calc(100dvh-10rem)] overflow-y-auto md:max-h-[55vh]"
          >
            {slow && ordered.length === 0 ? (
              <p className="m-0 px-3 py-6 text-center text-ink-muted">Searching…</p>
            ) : ordered.length === 0 ? (
              <p className="m-0 px-3 py-6 text-center text-ink-muted">
                {text ? nothingMatches(text) : "Type to find something."}
              </p>
            ) : (
              groupsOf(ordered).map(([section, members]) => {
                const headingId = `command-group-${section.replace(/\W+/g, "-")}`;
                return (
                  // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset is for form controls
                  <div key={section} role="group" aria-labelledby={headingId}>
                    <div
                      id={headingId}
                      role="presentation"
                      className="px-3 pt-2 pb-1 text-meta font-medium tracking-wide text-ink-subtle uppercase"
                    >
                      {section}
                    </div>
                    {section === FAILED_SECTION && unmatched ? (
                      <p className="m-0 mx-2 mb-1 px-3 py-2 text-body-sm text-ink-muted">
                        {nothingMatches(text)}
                      </p>
                    ) : null}
                    {section === FAILED_SECTION && failure ? (
                      <p className="m-0 mx-2 mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-danger-soft px-3 py-2 text-body-sm text-danger">
                        <span>{FAILED}</span>
                        {failure instanceof ApiError && failure.requestId ? (
                          <span className="font-mono text-code-sm">
                            Request ID {failure.requestId}
                          </span>
                        ) : null}
                      </p>
                    ) : null}
                    {members.map(([item, index]) => {
                      const Icon = item.icon;
                      return (
                        <div
                          key={item.key}
                          tabIndex={-1}
                          id={`command-${item.key}`}
                          data-index={index}
                          role="option"
                          aria-selected={index === active}
                          onMouseEnter={() => setActive(index)}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            item.open();
                          }}
                          className={`flex cursor-default items-center gap-2 rounded-control px-3 py-2 ${
                            index === active ? "bg-selected" : ""
                          } ${item.danger ? "text-danger" : ""}`}
                        >
                          {Icon ? (
                            <Icon
                              aria-hidden="true"
                              size={16}
                              className={`shrink-0 ${item.danger ? "" : "text-ink-muted"}`}
                            />
                          ) : null}
                          {/* The name keeps its room; what it is, and where, gives way. */}
                          <Truncate
                            mode="middle"
                            className={`${item.path ? "max-w-[50%]" : "max-w-[75%]"} shrink-0 ${item.mono ? "font-mono text-code" : ""}`}
                          >
                            {item.label}
                          </Truncate>
                          {item.path ? (
                            <span
                              data-path=""
                              className="min-w-0 max-w-[40%] shrink truncate font-mono text-code-sm text-ink-muted"
                            >
                              {item.path}
                            </span>
                          ) : null}
                          {item.where ? (
                            <span className="min-w-0 flex-1 truncate text-meta text-ink-subtle">
                              {item.where}
                            </span>
                          ) : null}
                          {index === active ? (
                            <span className="ml-auto hidden shrink-0 items-center gap-2 text-meta text-ink-subtle md:flex">
                              {item.pin ? (
                                <span>
                                  {formatCombo("Mod+P", mac)}{" "}
                                  {pins.some(
                                    (pin) =>
                                      pin.kind === item.pin?.kind && pin.ref === item.pin?.ref,
                                  )
                                    ? "Unpin"
                                    : "Pin"}
                                </span>
                              ) : null}
                              {item.secondary ? (
                                <span>
                                  {formatCombo("Mod+Enter", mac)} {item.secondary.label}
                                </span>
                              ) : null}
                              <CornerDownLeft aria-hidden="true" size={14} />
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </Dialog>
      <Closing subject={tenantId ? starting : undefined}>
        {(starting, shown) => (
          <InputDialog
            open={shown}
            onClose={() => setStarting(undefined)}
            title={`${starting.kind === "script" ? "Run" : "Start"} ${starting.path}`}
            action={starting.kind === "script" ? "Run" : "Start flow"}
            schema={starting.schema}
            timing={starting.kind === "script"}
            onSubmit={async (input, timing) => {
              const root = `/tenants/${tenantId}/workspaces/${starting.workspaceId}`;
              const made =
                starting.kind === "script"
                  ? await api.post<{ id: string }>(`${root}/runs`, {
                      script: starting.path,
                      input,
                      ...timing,
                    })
                  : await api.post<{ id: string }>(`${root}/flow-runs`, {
                      flow: starting.path,
                      input,
                    });
              setStarting(undefined);
              navigate(`/t/${tenantId}/workspaces/${starting.workspaceId}/runs/${made.id}`);
            }}
          />
        )}
      </Closing>
    </>
  );
}

/**
 * Every shortcut, from the registry, grouped by where it works: `?` outside a
 * text field, "Keyboard shortcuts" in the account menu, or the palette. It
 * holds the switch for single-key shortcuts, which some people need off.
 */
export function ShortcutSheet() {
  const [open, setOpen] = useState(false);
  const [singles, setSingles] = useSingleKeys();
  const show = useCallback(() => setOpen(true), []);
  useShortcut("sheet", show);
  useEffect(() => {
    addEventListener(OPEN_SHORTCUTS, show);
    return () => removeEventListener(OPEN_SHORTCUTS, show);
  }, [show]);
  const mac = isMac();
  return (
    <Dialog open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts" size="wide">
      <div className="flex flex-col gap-5">
        <CheckboxField
          name="single-keys"
          label="Single-key shortcuts"
          hint="?, /, j, k, x and the g shortcuts. Turn them off if they get in the way of a screen reader or speech input."
          checked={singles}
          onChange={(on) => setSingles(on ? undefined : false)}
        />
        <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
          {SCOPES.map((scope) => {
            const here = (Object.keys(SHORTCUTS) as ShortcutId[]).filter(
              (id) =>
                SHORTCUTS[id].scope === scope && (!SHORTCUTS[id].onlyWhenOn || isShortcutOn(id)),
            );
            if (here.length === 0) return null;
            return (
              <section key={scope} aria-label={scope} className="flex flex-col gap-2">
                <h3 className="m-0 text-label font-semibold tracking-wide text-ink-subtle uppercase">
                  {scope}
                </h3>
                <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                  {here.map((id) => {
                    const shortcut = SHORTCUTS[id];
                    // Only a shortcut every key of which the toggle turns off is off; a key that still works is not struck.
                    const off = !singles && shortcut.keys.every(turnsOff);
                    return (
                      <div key={id} className={`contents ${off ? "text-ink-subtle" : ""}`}>
                        <dt className="flex flex-wrap gap-1">
                          {shortcut.keys.map((combo) => (
                            <Kbd key={combo}>{formatCombo(combo, mac)}</Kbd>
                          ))}
                        </dt>
                        <dd className={`m-0 ${off ? "" : "text-ink-muted"}`}>
                          {shortcut.label}
                          {off
                            ? " (off)"
                            : !singles && shortcut.keys.some(turnsOff)
                              ? " (single keys off)"
                              : ""}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
