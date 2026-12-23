import * as fuzzy from "@volvel/markup/fuzzy";
import { Appear, iconClassesOf } from "@volvel/ui";
import { Braces, Plus, RotateCw, Search, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLater } from "../../kit/later.ts";
import { moveActive } from "../../kit/listbox.ts";
import { outlineIcon } from "../builder/widgetIcons.ts";
import {
  familyOfKind,
  KIND_INK,
  PICKER_GROUPS,
  STEP_KINDS,
  type StepKind,
  type StepMade,
} from "./stepKinds.ts";

/** A script the workspace has, deployed or only drafted. */
export interface ScriptEntry {
  path: string;
  /** What it is called where it is labelled; its path where it is not. */
  label: string;
  description?: string;
  /** A name from the kit's icon set. */
  icon?: string;
  /** Only a draft: nothing runs yet. */
  draft?: boolean;
}

/** What is chosen: the step's name to start from, and the step. */
export interface PickedStep {
  base: string;
  make: () => StepMade;
}

/** Where the step will go. */
export interface Place {
  /** The step it follows, and so receives the output of. */
  after?: string | undefined;
  /** The step it goes in front of. */
  before?: string | undefined;
}

/** The words the picker opens with, from where the step will go. */
export const placeLine = ({ after, before }: Place): string =>
  after && before
    ? `Goes between ${after} and ${before}; it gets ${after}'s output.`
    : after
      ? `Goes after ${after}.`
      : "Goes anywhere; it has no input.";

const PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;
/** How many scripts are listed before anything is typed. */
const SCRIPTS_SHOWN = 6;
/** How far a pointer travels from a tile before it is carried, in pixels. */
const CARRY_FROM = 4;

/** Why a path cannot be the new script's, or nothing. */
export function newScriptPathProblem(path: string, taken: ReadonlySet<string>): string | undefined {
  if (!path) return "Give the script a path, such as inventory/check-stock.";
  if (!PATH.test(path)) {
    return "A path is lowercase letters, numbers, - and _, with / between its parts.";
  }
  if (taken.has(path)) return `${path} is already a script here. Choose another path.`;
  return undefined;
}

interface Option {
  key: string;
  group: (typeof PICKER_GROUPS)[number];
  title: string;
  hint: string;
  Icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
  /** The icon's colour: the kind's accent, as a token. */
  accent: string;
  primary?: boolean;
  /** Why it is offered but cannot be chosen. */
  unavailable?: string;
  /** A group's Try again, not a step: its name is its title and its hint. */
  retry?: true;
  /** "retry": a group that could not be listed asks for it again. */
  pick: () => PickedStep | "new" | "retry";
}

/** What a group that could not be listed says. */
const FAILED = {
  scripts: "Your scripts could not be listed. The kinds of step are still here.",
  builtIn: "The built-in steps could not be listed.",
};

/** A failed group's Try again: an option, so the arrows reach it from the search and Tab still closes the picker. */
const retryOption = (group: Option["group"], what: string): Option => ({
  key: `retry:${group}`,
  group,
  title: "Try again",
  // Its name is what it shows, "Try again: List …", so a voice command of the words on it finds it.
  hint: `List ${what}`,
  retry: true,
  Icon: RotateCw,
  accent: "text-danger",
  pick: () => "retry",
});

/** The picker is a menu, not the canvas: its icons are always in their kind's colour. Built-in steps are scripts. */
const SCRIPT_ACCENT = KIND_INK.script;

const scriptStep = (entry: ScriptEntry, stepName: (path: string) => string): PickedStep => ({
  base: stepName(entry.path),
  make: () => ({ type: "script", script: entry.path, inputs: {} }),
});

/**
 * The add-step picker (board 6): one list of what can be put on a flow, opened by Add step, the
 * key A, or a connection's +. Your scripts come first, then the steps Volvel has built in, listed in
 * full whatever the number of scripts, then the kinds of step; the search field
 * has the focus and the arrow keys walk the tiles, which are in reading order across both
 * columns. On a phone it is a sheet from the bottom, in one column. Tiles are drawn from the
 * kit's tokens only, so they read in light and dark.
 */
export function StepPicker({
  open,
  onClose,
  place,
  scripts,
  scriptsState,
  onRetry,
  builtIn,
  builtInState,
  onRetryBuiltIn,
  stepName,
  hasManualStart,
  mayWriteScripts,
  taken,
  onPick,
  onNewScript,
  onDrop,
  anchor,
}: {
  open: boolean;
  /** `focus`: the focus goes back to what opened the picker. A step added takes it elsewhere. */
  onClose: (focus: boolean) => void;
  place: Place;
  scripts: ScriptEntry[];
  scriptsState: "loading" | "failed" | "ready";
  onRetry: () => void;
  /** The steps Volvel has built in (GET /core-nodes): HTTP request, Send email, and the rest. */
  builtIn: ScriptEntry[];
  builtInState: "loading" | "failed" | "ready";
  onRetryBuiltIn: () => void;
  /** The name a script's step starts from. */
  stepName: (path: string) => string;
  /** The flow already has a start by hand: another is refused. */
  hasManualStart: boolean;
  /** Whether a new script can be made from here. */
  mayWriteScripts: boolean;
  /** The paths a new script cannot take. */
  taken: ReadonlySet<string>;
  onPick: (step: PickedStep) => void;
  /** Makes the script and adds its step; says why it could not. */
  onNewScript: (path: string) => Promise<string | undefined>;
  /** A tile let go over the canvas, at the pointer. */
  onDrop: (step: PickedStep, at: { x: number; y: number }) => void;
  /** Where it opens from, in its parent's pixels: under a connection's +. */
  anchor?: { x: number; y: number } | undefined;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [making, setMaking] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const suppressClick = useRef(false);
  const [carrying, setCarrying] = useState<{ label: string; x: number; y: number }>();

  // Each time it opens it is new: nothing typed, the first tile active.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    setMaking(undefined);
    setProblem(undefined);
  }, [open]);

  const afterStep = place.after !== undefined;
  const options = useMemo<Option[]>(() => {
    const words = query.trim();
    const fits = (...texts: (string | undefined)[]) => fuzzy.matches(words, ...texts);
    const found: Option[] = [];
    // A group that could not be listed offers Try again first, whatever is typed.
    if (scriptsState === "failed") found.push(retryOption("Your scripts", "your scripts"));
    for (const entry of scripts) {
      // Without a search the list is the first few: the kinds of step stay in reach, and the
      // search finds the rest.
      if (!words && found.length >= SCRIPTS_SHOWN) break;
      const hint = entry.draft ? "A draft, not yet deployed." : (entry.description ?? "");
      if (!fits(entry.label, entry.path, hint)) continue;
      found.push({
        key: `script:${entry.path}`,
        group: "Your scripts",
        title: entry.label,
        hint,
        Icon: entry.icon ? outlineIcon(entry.icon) : Braces,
        accent: SCRIPT_ACCENT,
        pick: () => scriptStep(entry, stepName),
      });
    }
    if (mayWriteScripts && fits("New script", "Starts with this step's input")) {
      found.push({
        key: "new-script",
        group: "Your scripts",
        title: "New script…",
        hint: afterStep ? "Starts with this step's input" : "A script to write",
        Icon: Plus,
        accent: "text-ink",
        primary: true,
        pick: () => "new",
      });
    }
    if (builtInState === "failed") found.push(retryOption("Built in", "the built-in steps"));
    // The built-in steps are few, and what a flow reaches for most: always listed in full.
    for (const entry of builtIn) {
      const hint = entry.description ?? "";
      if (!fits(entry.label, entry.path, hint)) continue;
      found.push({
        key: `built-in:${entry.path}`,
        group: "Built in",
        title: entry.label,
        hint,
        Icon: entry.icon ? outlineIcon(entry.icon) : Braces,
        accent: SCRIPT_ACCENT,
        pick: () => scriptStep(entry, stepName),
      });
    }
    for (const kind of STEP_KINDS) {
      // A start has nothing before it: it is offered where nothing is chosen.
      if (kind.group === "Starts" && afterStep) continue;
      if (!fits(kind.label, kind.hint)) continue;
      found.push(kindOption(kind, hasManualStart));
    }
    return found;
  }, [
    query,
    scripts,
    scriptsState,
    builtIn,
    builtInState,
    afterStep,
    mayWriteScripts,
    hasManualStart,
    stepName,
  ]);
  /** How many options are steps: a Try again is not a match. */
  const matches = options.filter((one) => !one.retry).length;

  // The active tile stays in range, and in view.
  useEffect(() => {
    setActive((at) => Math.min(at, Math.max(options.length - 1, 0)));
  }, [options.length]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  // Where it sits: under the + it came from, kept inside the canvas it is over.
  useLayoutEffect(() => {
    const box = root.current;
    const parent = box?.offsetParent;
    if (!open || !box || !(parent instanceof HTMLElement)) return;
    const width = Math.min(592, parent.clientWidth - 24);
    const left = anchor
      ? Math.max(12, Math.min(anchor.x - width / 2, parent.clientWidth - width - 12))
      : 12;
    const height = parent.clientHeight;
    const below = anchor ? anchor.y + 18 : 56;
    // Under the + it came from; above it when there is more room there.
    const above = anchor && height - below < 380 && anchor.y - 18 > height - below;
    box.style.setProperty("--picker-left", `${left}px`);
    box.style.setProperty("--picker-top", above ? "auto" : `${below}px`);
    box.style.setProperty("--picker-bottom", above ? `${height - (anchor.y - 18)}px` : "auto");
    box.style.setProperty(
      "--picker-height",
      `${Math.max(above ? anchor.y - 18 - 12 : height - below - 12, 220)}px`,
    );
  }, [open, anchor]);

  // A press outside closes it, except on what opens it: that one says what to do itself.
  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target as Element | null;
      if (root.current?.contains(target) || target?.closest("[data-picker-opener]")) return;
      onClose(false);
    };
    addEventListener("pointerdown", outside);
    return () => removeEventListener("pointerdown", outside);
  }, [open, onClose]);

  const choose = async (option: Option | undefined) => {
    if (!option || option.unavailable) return;
    const made = option.pick();
    if (made === "retry") {
      if (option.group === "Built in") onRetryBuiltIn();
      else onRetry();
      // It is asked for from the search, and the search keeps the focus, pressed or clicked.
      field.current?.focus();
      return;
    }
    if (made === "new") {
      setMaking("");
      setProblem(undefined);
      return;
    }
    onPick(made);
  };

  const { onFrame } = useLater();
  const createScript = async () => {
    const path = (making ?? "").trim();
    const wrong = newScriptPathProblem(path, taken);
    if (wrong) return setProblem(wrong);
    setBusy(true);
    const refused = await onNewScript(path);
    setBusy(false);
    if (refused) setProblem(refused);
  };

  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (making !== undefined) {
        setMaking(undefined);
        setProblem(undefined);
        onFrame(() => field.current?.focus());
      } else onClose(true);
    } else if (event.key === "Tab" && making === undefined) {
      // Tab leaves the picker: it closes, and the focus is where it was before it opened.
      event.preventDefault();
      onClose(true);
    }
  };

  /** A press on a tile that travels is a carry onto the canvas. A finger scrolls the list. */
  const pickUp = (event: PointerEvent<HTMLElement>, option: Option) => {
    if (event.button !== 0 || event.pointerType === "touch" || option.unavailable) return;
    const made = option.pick();
    if (made === "new" || made === "retry") return;
    const from = { x: event.clientX, y: event.clientY };
    let moved = false;
    const follow = (move: globalThis.PointerEvent) => {
      if (!moved && Math.hypot(move.clientX - from.x, move.clientY - from.y) < CARRY_FROM) return;
      moved = true;
      setCarrying({ label: option.title, x: move.clientX, y: move.clientY });
    };
    const done = (up: globalThis.PointerEvent) => {
      removeEventListener("pointermove", follow);
      removeEventListener("pointerup", done);
      removeEventListener("pointercancel", done);
      setCarrying(undefined);
      if (!moved || up.type === "pointercancel") return;
      // Let go over the canvas, outside the picker, it is put there.
      const over = document.elementFromPoint(up.clientX, up.clientY);
      if (over?.closest("[data-testid=flow-canvas]") && !root.current?.contains(over)) {
        suppressClick.current = true;
        onDrop(made, { x: up.clientX, y: up.clientY });
      }
    };
    addEventListener("pointermove", follow);
    addEventListener("pointerup", done);
    addEventListener("pointercancel", done);
  };

  const wording = query.trim();
  const groups = PICKER_GROUPS.map((group) => ({
    group,
    members: options.filter((one) => one.group === group),
  })).filter(
    (one) =>
      one.members.length > 0 ||
      (!wording &&
        (one.group === "Your scripts" || (one.group === "Built in" && builtInState !== "ready"))),
  );
  let index = -1;

  return (
    <Appear
      open={open}
      ref={root}
      className="layer-popover absolute transition-[opacity,translate] motion-base data-[ending-style]:-translate-y-1 data-[starting-style]:-translate-y-1 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:data-[ending-style]:translate-y-4 max-sm:data-[starting-style]:translate-y-4 sm:top-(--picker-top,3.5rem) sm:bottom-(--picker-bottom,auto) sm:left-(--picker-left,0.75rem) sm:w-[min(37rem,calc(100%-1.5rem))]"
    >
      <aside
        aria-label="Steps to add"
        onKeyDown={keys}
        className="flex max-h-[75dvh] flex-col overflow-hidden rounded-panel border border-line bg-raised shadow-modal max-sm:rounded-b-none sm:max-h-(--picker-height,32rem)"
      >
        {making === undefined ? (
          <>
            <div className="flex items-center gap-2 border-b border-line px-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-focus">
              <Search aria-hidden="true" size={16} className="shrink-0 text-ink-muted" />
              <input
                ref={field}
                // biome-ignore lint/a11y/noAutofocus: it opens to be typed in, and closing returns the focus
                autoFocus
                role="combobox"
                aria-expanded="true"
                aria-controls={`${id}-list`}
                aria-activedescendant={options[active] ? `${id}-option-${active}` : undefined}
                aria-label="Find a step"
                placeholder="Find a script, a flow or a kind of step"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={(event) => {
                  if (moveActive(event, { count: options.length, active, setActive })) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void choose(options[active]);
                  }
                }}
                // The ring is drawn by the row around it, inside the panel, where it is not clipped.
                style={{ outline: "none" }}
                className="h-12 min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-ink-subtle"
              />
              <button
                type="button"
                aria-label="Close"
                onClick={() => onClose(true)}
                className={iconClassesOf("quiet", "own", "size-11 sm:hidden")}
              >
                <X aria-hidden="true" size={16} />
              </button>
            </div>
            <p className="m-0 border-b border-line px-3 py-2 text-meta text-ink-muted">
              {placeLine(place)}
            </p>
            {/* A listbox holds options only: what failed is said here, and shown in its group. */}
            <p role="alert" className="sr-only">
              {[
                scriptsState === "failed" ? FAILED.scripts : "",
                builtInState === "failed" ? FAILED.builtIn : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
            <div
              id={`${id}-list`}
              ref={list}
              role="listbox"
              aria-label="Steps"
              aria-busy={scriptsState === "loading" || undefined}
              className="min-h-0 flex-1 overflow-y-auto p-2"
            >
              {matches === 0 ? (
                <p className="m-0 px-3 py-6 text-center text-ink-muted">
                  Nothing matches “{wording}”. Clear the search to see every step.
                </p>
              ) : null}
              {options.length === 0 ? null : (
                <div className="grid grid-cols-1 gap-x-2 gap-y-3 sm:grid-cols-2">
                  {groups.map(({ group, members }) => (
                    // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset is for form controls
                    <div
                      key={group}
                      role="group"
                      aria-label={group}
                      className="flex flex-col gap-1"
                    >
                      <div
                        aria-hidden="true"
                        className="px-1 pt-1 text-tag font-medium tracking-wide text-ink-muted uppercase"
                      >
                        {group}
                      </div>
                      {group === "Your scripts" && scriptsState === "failed" ? (
                        <p className="m-0 rounded-control bg-danger-soft px-2 py-1 text-meta text-danger">
                          {FAILED.scripts}
                        </p>
                      ) : null}
                      {group === "Your scripts" && scriptsState === "loading" ? (
                        <p className="m-0 px-1 text-meta text-ink-muted">Loading your scripts…</p>
                      ) : null}
                      {group === "Built in" && builtInState === "loading" ? (
                        <p className="m-0 px-1 text-meta text-ink-muted">
                          Loading the built-in steps…
                        </p>
                      ) : null}
                      {group === "Built in" && builtInState === "failed" ? (
                        <p className="m-0 rounded-control bg-danger-soft px-2 py-1 text-meta text-danger">
                          {FAILED.builtIn}
                        </p>
                      ) : null}
                      {group === "Your scripts" &&
                      scriptsState === "ready" &&
                      scripts.length === 0 &&
                      !wording ? (
                        <p className="m-0 px-1 text-meta text-ink-muted">
                          This workspace has no scripts yet.
                          {mayWriteScripts ? " Start one with New script…" : ""}
                        </p>
                      ) : null}
                      {group === "Your scripts" && !wording && scripts.length > SCRIPTS_SHOWN ? (
                        <p className="m-0 order-last px-1 text-meta text-ink-muted">
                          {scripts.length - SCRIPTS_SHOWN} more. Type to find one.
                        </p>
                      ) : null}
                      {members.map((option) => {
                        index += 1;
                        const at = index;
                        const Icon = option.Icon;
                        return (
                          // biome-ignore lint/a11y/useKeyWithClickEvents: the search field holds the focus and takes the keys; the tile is its option
                          <div
                            key={option.key}
                            id={`${id}-option-${at}`}
                            role="option"
                            tabIndex={-1}
                            aria-selected={at === active}
                            aria-disabled={option.unavailable ? true : undefined}
                            data-index={at}
                            data-active={at === active || undefined}
                            title={option.unavailable}
                            onMouseMove={() => at !== active && setActive(at)}
                            onPointerDown={(event) => pickUp(event, option)}
                            onClick={() => {
                              if (suppressClick.current) {
                                suppressClick.current = false;
                                return;
                              }
                              void choose(option);
                            }}
                            className={`flex min-h-11 cursor-pointer touch-pan-y items-center gap-3 rounded-control border px-3 py-2 text-ink select-none aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${
                              option.primary ? "bg-action-soft" : "bg-raised"
                            } ${
                              at === active
                                ? "border-action bg-selected"
                                : "border-line hover:bg-selected"
                            }`}
                          >
                            <span
                              className={`grid size-8 shrink-0 place-items-center rounded-control bg-surface ${option.accent}`}
                            >
                              <Icon size={16} aria-hidden />
                            </span>
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate text-body-sm font-medium text-ink">
                                {option.title}
                                {/* A Try again is named by what it shows: "Try again: List …". */}
                                {option.retry ? <span className="sr-only">:</span> : null}
                              </span>
                              <span className="truncate text-meta text-ink-muted">
                                {option.unavailable ?? option.hint}
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <form
            className="flex flex-col gap-3 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void createScript();
            }}
          >
            <h2 className="m-0 text-body font-semibold text-ink">New script</h2>
            <p className="m-0 text-meta text-ink-muted">
              {afterStep
                ? `It starts with what ${place.after} gives it as its input, and the step runs it.`
                : "It starts with an empty input, and the step runs it."}
            </p>
            <label className="flex flex-col gap-1 text-body-sm text-ink">
              Path of the script
              <input
                // biome-ignore lint/a11y/noAutofocus: asked for, so it is the first thing to type in
                autoFocus
                value={making}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? `${id}-problem` : undefined}
                placeholder="inventory/check-stock"
                onChange={(event) => {
                  setMaking(event.target.value);
                  setProblem(undefined);
                }}
                className="h-9 rounded-control border border-line-control bg-field px-3 font-mono text-code text-ink outline-none focus-visible:outline-2 focus-visible:outline-focus"
              />
            </label>
            {problem ? (
              <p id={`${id}-problem`} role="alert" className="m-0 text-body-sm text-danger">
                {problem}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="min-h-11 rounded-control border border-line-control px-3 text-ink hover:bg-selected sm:min-h-8"
                onClick={() => {
                  setMaking(undefined);
                  setProblem(undefined);
                }}
              >
                Back
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-11 rounded-control bg-action px-3 font-medium text-action-ink disabled:opacity-60 sm:min-h-8"
              >
                {busy ? "Creating it…" : "Create it and add the step"}
              </button>
            </div>
          </form>
        )}
      </aside>
      {carrying ? (
        <div
          aria-hidden="true"
          className="layer-popover pointer-events-none fixed rounded-control border border-action bg-raised px-2 py-1 text-body-sm text-ink shadow-modal"
          style={{ left: carrying.x + 12, top: carrying.y + 12 }}
        >
          {carrying.label}
        </div>
      ) : null}
    </Appear>
  );
}

const kindOption = (kind: StepKind, hasManualStart: boolean): Option => ({
  key: `kind:${kind.label}`,
  group: kind.group,
  title: kind.label,
  hint: kind.hint,
  Icon: kind.icon,
  accent: KIND_INK[familyOfKind(kind) ?? "script"],
  ...(kind.base === "start" && hasManualStart
    ? { unavailable: "The flow already starts by hand." }
    : {}),
  pick: () => ({ base: kind.base, make: kind.make }),
});
