import { QueryClientProvider } from "@tanstack/react-query";
import { isErrorCode } from "@volvel/manifest";
import {
  CodeInputHost,
  type ConfirmOptions,
  type Dialogs,
  DialogsProvider,
  setFailureExplainer,
  type ToastOptions,
  ToastProvider,
  type Toasts,
  TooltipProvider,
  useDialogs,
  useToast,
} from "@volvel/ui";
import { Fragment, type ReactNode, useState } from "react";
import {
  ApiError,
  codeOfWords,
  lastRead,
  makeQueryClient,
  setActiveClient,
  withCode,
} from "./api.ts";
import { ErrorMeans, errorDocsHref } from "./help/ErrorMeans.tsx";
import { openHelp } from "./help/store.ts";
import { ConsoleCodeInput } from "./kit/CodeInput.tsx";
import { match, navigate, setLeaveQuestion } from "./router.tsx";

let dialogs: Dialogs | undefined;
let toasts: Toasts | undefined;

// Leaving a page with unsaved changes is asked in the console's own dialog.
setLeaveQuestion((message) =>
  dialogs
    ? dialogs.confirm({
        title: "Leave without saving?",
        text: message,
        action: "Leave",
        cancel: "Stay",
        danger: true,
      })
    : Promise.resolve(true),
);

function Bridge() {
  dialogs = useDialogs();
  toasts = useToast();
  return null;
}

/**
 * Puts the console's dialogs and toasts around a screen. Row actions and
 * other handlers that are not components reach them through `ask` and
 * `notify`, so a screen never falls back on the browser's own dialogs.
 */
export function Providers({ children }: { children: ReactNode }) {
  // One cache for this page, made once. A test that draws a screen gets a fresh one.
  const [client] = useState(makeQueryClient);
  setActiveClient(client);
  return (
    <QueryClientProvider client={client}>
      <ToastProvider navigate={navigate}>
        <TooltipProvider>
          <DialogsProvider>
            <Bridge />
            {/* A code field anywhere in the console, a schema form's JSON too, is the code editor. */}
            <CodeInputHost.Provider value={ConsoleCodeInput}>{children}</CodeInputHost.Provider>
          </DialogsProvider>
        </TooltipProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

function need<T>(value: T | undefined): T {
  if (!value) throw new Error("The console's Providers are not on the page.");
  return value;
}

interface NamedWorkspace {
  name: string;
  type: string;
}

/** The workspace on the screen, when the address is in one and it was read. */
function workspaceHere(): NamedWorkspace[] {
  const at = match("/t/:t/workspaces/:w/*", location.pathname);
  const read = at && lastRead<NamedWorkspace>(`/tenants/${at.t}/workspaces/${at.w}`);
  return read ? [read] : [];
}

/** Names the workspace that something is deleted or stopped in: the one on the screen, or `of`. */
export function WorkspaceLine({
  of = workspaceHere(),
  className = "",
}: {
  of?: readonly NamedWorkspace[];
  className?: string;
}) {
  if (of.length === 0) return null;
  return (
    <span className={`block [overflow-wrap:anywhere] ${className}`}>
      {of.length === 1 ? "Workspace: " : "Workspaces: "}
      {of.map((one, at) => (
        <Fragment key={`${one.name} ${one.type}`}>
          {at > 0 ? ", " : ""}
          <strong>{one.name}</strong> {one.type === "production" ? "(production)" : "(dev)"}
        </Fragment>
      ))}
    </span>
  );
}

/**
 * `elsewhere` is set on a question that is not about the workspace on the screen: one that names
 * another workspace, or is about something of the person's own, such as a chat. `workspaces` are
 * the ones it is about, on a screen that shows those of several.
 */
type Asked<T> = T & { elsewhere?: true; workspaces?: readonly NamedWorkspace[] };

/**
 * A question that deletes, replaces or stops something in a workspace says which workspace, and
 * whether it is production: the same names are in dev and in production.
 */
function inWorkspace<T extends ConfirmOptions>({ elsewhere, workspaces, ...asked }: Asked<T>): T {
  const options = asked as unknown as T;
  const of = workspaces ?? (options.danger && !elsewhere ? workspaceHere() : []);
  if (of.length === 0) return options;
  return {
    ...options,
    text: (
      <>
        {options.text}
        <WorkspaceLine of={of} className={options.text ? "mt-2" : ""} />
      </>
    ),
  };
}

type OptionsOf<K extends keyof Dialogs> = Parameters<Dialogs[K]>[0];

/** Asks before acting. Each resolves when the person answers. */
export const ask = {
  confirm: (options: Asked<OptionsOf<"confirm">>) => need(dialogs).confirm(inWorkspace(options)),
  prompt: (options: Asked<OptionsOf<"prompt">>) => need(dialogs).prompt(inWorkspace(options)),
  typeToConfirm: (options: Asked<OptionsOf<"typeToConfirm">>) =>
    need(dialogs).typeToConfirm(inWorkspace(options)),
};

/**
 * What an error says to a person: its message, each field it names, and the
 * server's request ID, which whoever runs the instance can look up.
 */
export function failureText(error: unknown): string {
  return withCode(failureWords(error), error);
}

// A failure shown inside a dialog says the same as the one a toast would, and leads on in the same way.
setFailureExplainer((words) => {
  const code = codeOfWords(words);
  return code
    ? {
        label: "What does this mean?",
        onClick: () => openHelp(`errors#${code}`),
        // Inside a dialog or sheet the panel would open behind it: the words are shown there instead.
        inline: { body: () => <ErrorMeans code={code} />, href: errorDocsHref(code) },
      }
    : undefined;
});

function failureWords(error: unknown): string {
  // Whatever was thrown (a string, an object with no message, nothing at all), a person is told something.
  if (typeof error === "string" && error.trim()) return error.trim();
  const failure = (error ?? {}) as Partial<ApiError> & Error;
  const fields = (failure.fields ?? []).map((field) =>
    field.path ? `${field.path}: ${field.message}` : field.message,
  );
  const id = failure.requestId ? `Request ID ${failure.requestId}.` : "";
  const said = [failure.message, ...fields, id].filter(Boolean).join(" ").trim();
  return said || "Something went wrong, and nothing more is known. Try again.";
}

/**
 * For a create the server refused because the path is held: the sentence for the path
 * field, which keeps what was typed. Nothing for any other failure.
 */
export function takenText(error: unknown): string | undefined {
  return (error as Partial<ApiError> | undefined)?.code === "path_taken"
    ? withCode("Something already exists at this path. Choose another, or open that one.", error)
    : undefined;
}

/** Says what just happened, in a corner of the page. */
/**
 * For a failure the API gave a code for: the way to what the code means and
 * what to do about it, in the help. A toast that already offers something to
 * do keeps its own.
 */
function explained(error: unknown): ToastOptions {
  if (!(error instanceof ApiError) || !isErrorCode(error.code)) return {};
  const code = error.code;
  return {
    action: { label: "What does this mean?", onClick: () => openHelp(`errors#${code}`) },
  };
}

/** Whether a change was asked for and waits for a second person: nothing failed and nothing changed yet. */
export function isWaiting(error: unknown): boolean {
  return error instanceof ApiError && error.code === "awaiting_approval";
}

/**
 * Says that a change waits, in a toast that leads to Access changes. For a dialog that asked for a
 * change: when this returns true the dialog is done and closes, and asking again would only
 * make a second waiting access change. Returns false for any other error, which the dialog shows.
 */
export function noteWaiting(error: unknown): boolean {
  if (!isWaiting(error)) return false;
  const tenant = /^\/t\/([^/]+)/.exec(window.location.pathname)?.[1];
  need(toasts).info(failureText(error), {
    title: "Waits for approval",
    ...(tenant ? { link: { label: "Open Access changes", href: `/t/${tenant}/releases` } } : {}),
  });
  return true;
}

export const notify = {
  /** What was done, naming the result. A link leads to it, such as the thing just made. */
  success: (message: string, options?: ToastOptions) => need(toasts).success(message, options),
  info: (message: string, options?: ToastOptions) => need(toasts).info(message, options),
  error: (error: unknown, options?: ToastOptions) =>
    noteWaiting(error)
      ? 0
      : need(toasts).danger(failureText(error), { ...explained(error), ...options }),
};

/** Puts text on the clipboard and says so. */
export async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify.success(done);
  } catch {
    notify.error(new Error("The clipboard could not be reached. Copy it from the page instead."));
  }
}
