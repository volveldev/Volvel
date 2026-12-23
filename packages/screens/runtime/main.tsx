import "./styles.css";
import {
  ApiError,
  api,
  appContext,
  session,
  signInUrl,
  signOut,
  staffSignInUrl,
  type Term,
  terms,
} from "@volvel/app";
import type { ActingUser, InterfaceBody } from "@volvel/manifest";
import {
  Button,
  Dialog,
  GlossaryProvider,
  knowledgeFrom,
  MarkdownKnows,
  Notice,
  SideSheet,
  ToastProvider,
} from "@volvel/ui";
import type { DeployedWidget, ValueFormat } from "@volvel/widgets";
import { corePack } from "@volvel/widgets-core/views";
import { labsPack } from "@volvel/widgets-labs/views";
import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ActionError,
  AppSkeleton,
  AppView,
  choicesOf,
  columnsStore,
  type FilterOptions,
  helpingPage,
  type PageDataClient,
  setFrameSource,
  signInWatch,
  useAddress,
  viewRegistry,
  WidgetReadError,
  type WireData,
  workspaceViews,
} from "../src/index.ts";

/** What the platform gives for an interface: its body, and what each table it reads holds. */
interface InterfaceView {
  body: InterfaceBody;
  /** What each group the page names is called now, by the path it is named by. */
  groupNames?: Record<string, string>;
  /** The widgets of the workspace's own pack that its pages use, with the versions deployed. */
  widgets?: DeployedWidget[];
}

/** The platform's packs: what a page made in the console may hold. */
const platform = viewRegistry(corePack, labsPack);

// The frames of a tenant's widgets are served at the address this app is: the apps address, a
// hostname of the tenant's own, or the console's when the instance has no other.
setFrameSource({ origin: window.location.origin, slug: appContext().tenant.slug });

function workspaceApi() {
  const context = appContext();
  return `/tenants/${context.tenant.id}/workspaces/${context.workspace.id}`;
}

/** Someone signed in to this app when it was opened. */
const wasSignedIn = () => appContext().principal.type !== "anonymous";

/** Told when the person is not signed in any more. */
let onEnded: (() => void) | undefined;
/** The status to go on with after a refusal: 401 when the sign-in is over. */
let statusNow: ((status: number) => Promise<number>) | undefined;
const statusOf = (error: ApiError) => {
  statusNow ??= signInWatch({
    signedIn: wasSignedIn(),
    isSignedIn: async () => (await session()).principal.type !== "anonymous",
    onEnded: () => onEnded?.(),
  });
  return statusNow(error.status);
};

/** A read that the server refused, with its status: the renderer says it in the widget's place. */
async function unread(error: unknown): Promise<unknown> {
  if (!(error instanceof ApiError)) return error;
  return new WidgetReadError(error.message, await statusOf(error));
}

/** A read of a page: what it gives, or why not, as the renderer says it. */
const readOf = <Answer,>(path: string): Promise<Answer> =>
  api.get<Answer>(path).catch(async (error: unknown) => {
    throw await unread(error);
  });

/** What the server refused, as an error the renderer draws: its words, and what was wrong with what was typed. */
async function refusal(error: unknown): Promise<unknown> {
  if (!(error instanceof ApiError)) return error;
  const status = await statusOf(error);
  // Nothing was done, and what was typed is still in its form.
  if (status === 401) {
    return new ActionError(
      wasSignedIn()
        ? "You are not signed in any more. Sign in again, then do this again."
        : "Sign in to do this.",
      401,
    );
  }
  // The server names what it looked for, such as the interface: a word that a visitor never met.
  if (status === 404) {
    return new ActionError("This is no longer here, or you may not use it.", 404);
  }
  const fields: Record<string, string> = {};
  for (const one of error.errors) {
    const name = one.path.replace(/^\/inputs\//, "");
    if (name !== one.path) fields[name] = one.message;
  }
  return new ActionError(error.message, error.status, fields);
}

/** What each widget of a page reads, asked of the platform as whoever is using the app. */
function clientFor(path: string, page: string, record?: string): PageDataClient {
  const where = (widget: string) => {
    const query = new URLSearchParams({ of: "interface", path, page, widget });
    if (record) query.set("record", record);
    return query;
  };
  return {
    async read(widget, filters, options = {}) {
      const query = where(widget);
      query.set("filters", JSON.stringify(filters));
      if (options.input) query.set("input", options.input);
      if (options.cursor) query.set("cursor", options.cursor);
      if (options.sort) query.set("sort", options.sort);
      if (options.filter) query.set("filter", options.filter);
      if (options.zone) query.set("zone", options.zone);
      if (options.size) query.set("size", String(options.size));
      if (options.chosen && Object.keys(options.chosen).length > 0) {
        query.set("chosen", JSON.stringify(options.chosen));
      }
      return await readOf<{ inputs: Record<string, WireData> }>(
        `${workspaceApi()}/widget-data?${query}`,
      );
    },
    async options(filter, filters) {
      const query = new URLSearchParams({ of: "interface", path, page, filter });
      if (filters && Object.keys(filters).length > 0) query.set("filters", JSON.stringify(filters));
      query.set("zone", Intl.DateTimeFormat().resolvedOptions().timeZone);
      return choicesOf(await readOf<FilterOptions>(`${workspaceApi()}/filter-options?${query}`));
    },
    async formats() {
      const query = new URLSearchParams({ of: "interface", path, page });
      return (
        await readOf<{ formats: Record<string, ValueFormat> }>(
          `${workspaceApi()}/filter-formats?${query}`,
        )
      ).formats;
    },
    async act(widget, at, given) {
      try {
        return await api.post(`${workspaceApi()}/page-actions`, {
          of: "interface",
          path,
          page,
          widget,
          at,
          ...(given.records && Object.keys(given.records).length > 0
            ? { records: given.records }
            : {}),
          ...(given.inputs ? { inputs: given.inputs } : {}),
          // "Today" is the reader's day (D21).
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
      } catch (error) {
        throw await refusal(error);
      }
    },
    async decide(widget, id, decision, comment) {
      try {
        return await api.post(`${workspaceApi()}/page-approvals`, {
          path,
          page,
          widget,
          id,
          decision,
          ...(comment ? { comment } : {}),
        });
      } catch (error) {
        throw await refusal(error);
      }
    },
    async choices(widget, input, column, search, chosen) {
      const query = where(widget);
      query.set("input", input);
      query.set("column", column);
      query.set("search", search);
      if (chosen && chosen.length > 0) query.set("chosen", chosen.join(","));
      const found = await readOf<{
        choices: { value: string; label: string }[];
        more?: true;
        named?: { value: string; label: string }[];
      }>(`${workspaceApi()}/widget-choices?${query}`);
      // The first 50, whether a search would find others, and the chosen rows' names.
      return Object.assign(found.choices, {
        more: found.more === true,
        ...(found.named ? { named: found.named } : {}),
      });
    },
    async behind(widget, input, group, filters) {
      const query = where(widget);
      query.set("input", input);
      query.set("behind", JSON.stringify(group));
      query.set("filters", JSON.stringify(filters ?? {}));
      const read = await readOf<{ inputs: Record<string, WireData> }>(
        `${workspaceApi()}/widget-data?${query}`,
      );
      const found = read.inputs[input];
      if (!found) throw new WidgetReadError("The rows could not be read.", 404);
      return found;
    },
  };
}

function App() {
  const context = appContext();
  const [view, setView] = useState<InterfaceView>();
  const [problem, setProblem] = useState<string>();
  // What the workspace's words mean, as far as this person may know. An app works without it.
  const [glossary, setGlossary] = useState<Term[]>([]);
  const [described, setDescribed] = useState<Awaited<ReturnType<typeof terms>>["resources"]>([]);
  // What the kinds say of their fields, for a page's `::field`. A page does without them.
  const [fields, setFields] = useState<Record<string, string>>();
  // Where each topic of the workspace's documentation is served, of those this person may open.
  const [topics, setTopics] = useState<Record<string, { title: string; url: string }>>({});
  const [helping, setHelping] = useState(false);
  useEffect(() => {
    terms().then(
      (found) => {
        setGlossary(found.terms);
        setDescribed(found.resources);
        setTopics(Object.fromEntries(found.topics.map((one) => [one.topic, one.page])));
      },
      () => {},
    );
  }, []);
  useEffect(() => {
    fetch("/help/fields.json").then(
      (response) => (response.ok ? response.json().then(setFields, () => {}) : undefined),
      () => {},
    );
  }, []);
  const knows = useMemo(
    () => knowledgeFrom({ terms: glossary, resources: described, fields }),
    [glossary, described, fields],
  );
  // What is open is in the address, so that it can be linked to, reloaded and closed with Back.
  const nav = useAddress(context.base);
  const { address } = nav;
  const path = context.app.interface;

  useEffect(() => {
    if (!path) {
      setProblem("This app was not set up to show anything.");
      return;
    }
    api
      .get<InterfaceView>(`${workspaceApi()}/interfaces/${path}`)
      .then(setView, (error: unknown) =>
        setProblem(
          error instanceof ApiError && error.status === 404
            ? "You may not open this app, or it is no longer here. Ask whoever gave you its link."
            : (error as Error).message,
        ),
      );
  }, [path]);
  useEffect(() => {
    if (view) document.title = `${view.body.title} · ${context.tenant.name}`;
  }, [view, context]);

  // The sign-in ended while the page was open. The person signs in again in another tab, so that
  // what is typed here stays; back in this one, the page goes on for the same person.
  const [ended, setEnded] = useState(false);
  const [asking, setAsking] = useState(false);
  const [renewals, setRenewals] = useState(0);
  useEffect(() => {
    onEnded = () => {
      setEnded(true);
      setAsking(true);
    };
    return () => {
      onEnded = undefined;
    };
  }, []);
  const who = context.principal;
  useEffect(() => {
    if (!ended) return;
    const back = () => {
      session().then(
        ({ principal }) => {
          if (principal.type === "anonymous") return;
          // Another person gets a page of their own.
          if (principal.id !== who.id) return window.location.reload();
          statusNow = undefined;
          setEnded(false);
          setRenewals((count) => count + 1);
        },
        () => {},
      );
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [ended, who.id]);
  const again = (
    <a
      href={who.type === "member" ? staffSignInUrl() : signInUrl()}
      target="_blank"
      rel="noreferrer"
      className="text-action"
    >
      Sign in again
    </a>
  );
  const pages = view?.body.pages ?? [];
  // The page that is open, and its help: a page of documentation, when it names one this person may
  // read. A side sheet or modal that is open and names a topic of its own is asked for it first.
  const open = helpingPage(pages, address);
  const help = open?.help ? topics[open.help] : undefined;
  // Who is acting, for what a page draws by who it is. A condition names a group by its name or
  // its key, as the server reads it.
  const user: ActingUser | undefined = who.id
    ? {
        id: who.id,
        ...(who.email ? { email: who.email } : {}),
        ...(who.name ? { name: who.name } : {}),
        groups: [...(who.groups ?? []), ...(who.groupKeys ?? [])],
        ...(view?.groupNames ? { groupNames: view.groupNames } : {}),
      }
    : undefined;
  // The platform's packs and the widgets this workspace deployed that the app's pages use.
  const registry = useMemo(() => workspaceViews(platform, view?.widgets ?? []), [view]);
  const clientForPage = useCallback(
    (page: string, record?: string) => clientFor(path ?? "", page, record),
    [path],
  );
  // The order of a table's columns each person keeps: on the server under their sign-in, and
  // in this browser for someone not signed in (#731).
  const signedIn = who.type !== "anonymous";
  const columns = useMemo(
    () => ({
      at: path ?? "",
      store: columnsStore(
        signedIn
          ? {
              load: async () =>
                (
                  await api.get<{ items: { key: string; value: unknown }[] }>(
                    `/tenants/${context.tenant.id}/session/preferences`,
                  )
                ).items,
              put: (key, value) =>
                api.put(
                  `/tenants/${context.tenant.id}/session/preferences/${encodeURIComponent(key)}`,
                  { value },
                ),
              remove: (key) =>
                api.delete(
                  `/tenants/${context.tenant.id}/session/preferences/${encodeURIComponent(key)}`,
                ),
            }
          : undefined,
      ),
    }),
    [path, signedIn, context.tenant.id],
  );
  return (
    <div className="mx-auto flex min-h-screen max-w-[calc(1400px*var(--vx-type-growth,1))] flex-col gap-4 overflow-x-clip p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="m-0 text-display font-semibold">{view?.body.title ?? context.app.title}</h1>
        <span className="flex flex-wrap items-center gap-3 text-body text-ink-muted">
          {help ? (
            <Button size="small" variant="quiet" onClick={() => setHelping(true)}>
              Help
            </Button>
          ) : null}
          {who.type === "anonymous" ? (
            <a href={signInUrl()} className="text-action">
              Sign in
            </a>
          ) : (
            <>
              <span>{who.email ?? who.name}</span>
              <Button
                size="small"
                variant="quiet"
                onClick={async () => {
                  await signOut();
                  window.location.assign(signInUrl());
                }}
              >
                Sign out
              </Button>
            </>
          )}
        </span>
      </header>
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      {ended ? (
        <Notice tone="attention" action={again}>
          You are not signed in any more. Sign in again, then come back to this page.
        </Notice>
      ) : null}
      {/* Over a sheet or a modal too, which would cover the notice. Closed, the notice stays. */}
      <Dialog
        open={ended && asking}
        onClose={() => setAsking(false)}
        title="You are not signed in any more"
        description="Sign in again in a new tab, then come back to this page. What is typed in a form that is still open stays there."
        footer={again}
      >
        {null}
      </Dialog>
      <SideSheet
        open={helping && help !== undefined}
        onClose={() => setHelping(false)}
        title={help?.title ?? "Help"}
        size="wide"
        footer={
          help ? (
            <a href={help.url} target="_blank" rel="noopener noreferrer" className="text-action">
              Open in a new tab
            </a>
          ) : undefined
        }
      >
        {/* The page as its docs app serves it, so it is the page its other readers see. */}
        {help ? (
          <iframe
            src={help.url}
            title={help.title}
            className="h-[75vh] w-full rounded-control border border-line bg-surface"
          />
        ) : null}
      </SideSheet>
      {view ? (
        <GlossaryProvider terms={glossary}>
          <MarkdownKnows value={knows}>
            <AppView
              nav={nav}
              pages={pages}
              user={user}
              registry={registry}
              clientFor={clientForPage}
              appKey={path ?? ""}
              columns={columns}
              refreshKey={renewals}
            />
          </MarkdownKnows>
        </GlossaryProvider>
      ) : problem ? null : (
        <AppSkeleton {...(context.app.pages ? { pages: context.app.pages } : {})} />
      )}
    </div>
  );
}

createRoot(document.getElementById("app") as HTMLElement).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
