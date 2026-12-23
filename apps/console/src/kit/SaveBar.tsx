import { Button, Notice } from "@volvel/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { useNavigationGuard } from "../router.tsx";
import { focusFirstInvalid } from "./focus.ts";
import { useShortcut } from "./keys.ts";
import { READ_ONLY_WORDS, useReadOnly } from "./ReadOnly.tsx";

/**
 * How a page of settings is saved (08 §3.32): changes are made, then saved
 * together, from a bar that appears at the foot of the page as soon as
 * something differs. Leaving asks first while it does. ⌘S or Ctrl+S saves.
 *
 * A page has one way of saving. Settings use this bar; editors save by
 * themselves and say "Saved" where they are.
 */
export function SaveBar({
  dirty,
  saving = false,
  onSave,
  onDiscard,
  what = "these settings",
  guard = true,
  problem,
}: {
  dirty: boolean;
  saving?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  /** What is unsaved, for the question asked before leaving. */
  what?: string;
  /** Asks before leaving, and saves with ⌘S. Off only where the bar is shown as an example. */
  guard?: boolean;
  /** Why the save was refused. It is said in the bar, which is in view; the page's end may not be. */
  problem?: ReactNode;
}) {
  useNavigationGuard(dirty && guard, `Your changes to ${what} are not saved.`);
  useShortcut(
    "save",
    () => {
      if (!saving) save();
    },
    { enabled: dirty && guard },
  );
  const readOnly = useReadOnly();
  const bar = useRef<HTMLElement>(null);
  // Where the person was before the bar took the focus; the bar leaves when it is used, and the
  // focus goes back there rather than to the page.
  const before = useRef<HTMLElement | null>(null);
  const leaving = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const note = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && !bar.current?.contains(target)) before.current = target;
    };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, [dirty]);
  useEffect(() => {
    const back = leaving.current;
    if (dirty || !back) return;
    leaving.current = null;
    if (back.isConnected) back.focus();
  }, [dirty]);
  // A save that was refused is answered where the person can see it: at the first field that holds
  // the refusal, or else here. The bar cannot stick above the top of its own form, so on a phone
  // it can be cut off at the foot of the screen: the page then goes to it.
  const said = useRef<HTMLDivElement>(null);
  const working = useRef(saving);
  useEffect(() => {
    const ended = working.current && !saving;
    working.current = saving;
    if (problem) (bar.current ?? said.current)?.scrollIntoView?.({ block: "nearest" });
    if (ended && dirty) focusFirstInvalid(bar.current?.parentElement);
  }, [saving, dirty, problem]);
  // A page does not start to save while a field is wrong: then the person is taken to that field.
  const save = () => {
    onSave();
    setTimeout(() => {
      if (!working.current) focusFirstInvalid(bar.current?.parentElement);
    }, 0);
  };
  const use = (action: () => void) => () => {
    const home = before.current?.isConnected
      ? before.current
      : (bar.current?.parentElement?.querySelector<HTMLElement>(
          "input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
        ) ?? null);
    leaving.current = home;
    action();
  };
  // Enter in a field saves, as in a form with a submit button: the bar's Save has the same
  // standing as one. A form with a submit button of its own, a text area, a menu and a button
  // keep what Enter means to them; a field in a sheet or dialog is not the page's.
  useShortcut(
    "save.enter",
    (event) => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement) || saving || readOnly) return false;
      if (["checkbox", "radio", "button", "submit", "reset", "file", "color"].includes(field.type))
        return false;
      const page = bar.current?.parentElement;
      if (!page?.contains(field) || bar.current?.contains(field)) return false;
      if (field.closest('[role="dialog"], [role="combobox"], [role="listbox"], [aria-modal]'))
        return false;
      const form = field.form;
      if (form && !form.contains(bar.current) && form.querySelector('[type="submit"]'))
        return false;
      use(save)();
    },
    { enabled: dirty && guard },
  );
  const refusal = problem ? (
    <div ref={said} className="w-full">
      <Notice tone="danger">{problem}</Notice>
    </div>
  ) : null;
  if (!dirty) return refusal;
  return (
    <section
      ref={bar}
      aria-label="Unsaved changes"
      className="sticky bottom-0 layer-sticky -mx-4 mb-[calc(var(--page-pad-b,0px)*-1)] mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-line border-t bg-raised px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:py-3 shadow-overlay md:-mx-6 md:px-6"
    >
      {refusal}
      <span className="text-body-sm">
        <span className="font-medium">Unsaved changes</span>
        <span className="text-ink-muted"> to {what}.</span>
      </span>
      <span className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end">
        {readOnly ? (
          <span className="text-meta text-ink-muted">
            It cannot be saved now: the instance takes no changes.
          </span>
        ) : null}
        <Button disabled={saving} onClick={use(onDiscard)}>
          Discard changes
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={readOnly}
          {...(readOnly ? { tooltip: READ_ONLY_WORDS } : {})}
          onClick={use(save)}
        >
          Save
        </Button>
      </span>
    </section>
  );
}
