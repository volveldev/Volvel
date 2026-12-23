import {
  SOURCE_CONNECTOR_NAMES,
  SOURCE_CONNECTORS,
  sourceConnector,
  sourceReadOnlyWords,
} from "@volvel/manifest";
import {
  Button,
  CheckboxField,
  CodeField,
  ComboboxField,
  Notice,
  type Option,
  Panel,
  SelectField,
  TextField,
} from "@volvel/ui";
import { useEffect, useRef, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify, takenText } from "../ask.tsx";
import { FieldAbout } from "../help/FieldAbout.tsx";
import { useEditedObject } from "../kit/current.ts";
import { DeployMenu } from "../kit/DeployMenu.tsx";
import { DraftClash } from "../kit/DraftClash.tsx";
import { putDraft, readDraft } from "../kit/draftApi.ts";
import { useDraftSave } from "../kit/draftSave.ts";
import { startPathIn } from "../kit/folderTree.ts";
import { useShortcut } from "../kit/keys.ts";
import { Loading } from "../kit/LoadState.tsx";
import { EDITED_KINDS, type EditedKind, isEditedKind, ProductionNotice } from "../kit/objects.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import { listenChoices } from "../kit/platformEvents.ts";
import { DraftPresence } from "../kit/presence.tsx";
import { APPLIED_LABEL, ApplyingNotice, useProposalApplier } from "../kit/proposals.tsx";
import { TakeOverBar } from "../kit/ReadOnlyBar.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { clearRecovery, useKeptCopy, useRecoveryCopy } from "../kit/recovery.ts";
import { DraftMark, StatePill, Tag } from "../kit/status.tsx";
import { Link, navigate, useNavigationGuard, useQueryValue } from "../router.tsx";
import { EventStartFields, type StartSettings, switchStart, TagsField } from "./FlowStepFields.tsx";
import {
  FormDesigner,
  type FormTrigger,
  newForm,
  WebhookSettings,
  type WebhookTrigger,
} from "./FlowSteps.tsx";
import { ResourceIdentity } from "./ResourceIdentity.tsx";
import { ScheduleFields } from "./ScheduleForm.tsx";
import { VariableValueField } from "./VariableSheet.tsx";

export { EDITED_KINDS, type EditedKind, isEditedKind };

type Body = Record<string, unknown>;

/** The parts of a body that are written as JSON, as text. A schedule's input is a form of its own. */
function jsonParts(next: Body, noun: string): Record<string, string> {
  return {
    ...(next.payload ? { payload: JSON.stringify(next.payload, null, 2) } : {}),
    ...(next.input && typeof next.input === "object" && noun !== "schedule"
      ? { input: JSON.stringify(next.input, null, 2) }
      : {}),
  };
}

/** The body a save sends: the settings, with the JSON parts as the person wrote them. */
function bodyToSend(snap: Unsaved): Body {
  const written: Body = { ...snap.body };
  for (const [name, value] of Object.entries(snap.json)) {
    if (value.trim() === "") delete written[name];
    else written[name] = JSON.parse(value);
  }
  return written;
}

/** What a save sends: the three things the editor holds. */
interface Unsaved {
  path: string;
  body: Body;
  json: Record<string, string>;
}

const ABOUT: Record<EditedKind, { noun: string; example: string; says: string; fresh: Body }> = {
  connection: {
    noun: "connection",
    example: "shop/api",
    says: "An outside system the workspace talks to. Its address and secret are set under Connections, in each workspace.",
    fresh: { connector: "http" },
  },
  connection_group: {
    noun: "connection group",
    example: "customers/shops",
    says: "Connections of one kind whose members are added in each workspace with no deploy, so that a script can choose one by the data.",
    fresh: { connector: "http" },
  },
  variable: {
    noun: "variable",
    example: "orders/batch-size",
    says: "A setting scripts read when they run. Each workspace can give it a value of its own.",
    fresh: {},
  },
  event: {
    noun: "event",
    example: "orders/placed",
    says: "Something that happens, which scripts and flows publish and listen for.",
    fresh: {
      payload: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
  schedule: {
    noun: "schedule",
    example: "orders/nightly",
    says: "Starts a script or a flow at times given as a cron line.",
    fresh: { script: "", cron: "0 8 * * *" },
  },
  data_source: {
    noun: "data source",
    example: "erp/orders",
    says: "A database outside Volvel, PostgreSQL, MySQL or SQL Server, that scripts, queries and pages in this workspace read, and write when it is PostgreSQL. This declares its name, what kind of database it is and what it is for. Its address and password are set under Data sources, in each workspace, so that dev and production can point at different databases.",
    fresh: { connector: "postgres" },
  },
  trigger: {
    noun: "trigger",
    example: "hooks/orders",
    says: "Starts a script when an address is called, an event is published, or a form is sent.",
    fresh: { type: "webhook", script: "" },
  },
};

/** What the editor says of a data source of `connector`: true for each kind (POLISH-009). */
export function sourceSentence(connector: unknown): string {
  const described = sourceConnector(connector);
  return described.name === "postgres"
    ? "It is a PostgreSQL database, which Volvel reads and writes."
    : `It is a ${described.title} database (${described.versions}). ${sourceReadOnlyWords(described.name)}`;
}

/** What a trigger of each type begins as: a body its editor can draw. */
export const freshStart = (type: string): StartSettings =>
  type === "event"
    ? { type, event: "" }
    : type === "form"
      ? (newForm() as unknown as StartSettings)
      : { type: "webhook" };

const PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

/** A body with nothing in it that says nothing: no empty text, no undefined. */
function tidy(body: Body): Body {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined && value !== ""),
  );
}

/** What is wrong with a body that can be seen before the server is asked. */
export function resourceProblems(kind: EditedKind, body: Body, json: Record<string, string>) {
  const problems: string[] = [];
  const parses = (name: string, label: string) => {
    if (json[name] === undefined || json[name]?.trim() === "") return;
    try {
      const value = JSON.parse(json[name] as string);
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    } catch {
      problems.push(`${label} is not a JSON object.`);
    }
  };
  if (kind === "event") parses("payload", "The payload schema");
  // A schedule's problems are its form's to say: see ScheduleFields.
  if (kind === "trigger") {
    if (!body.script) problems.push("Choose the script it starts.");
    if (body.type === "event" && !body.event) problems.push("Choose the event it listens for.");
    if (body.type === "form" && !body.title) problems.push("Give the form a title.");
    const verify = body.verify as { secret?: string } | undefined;
    if (body.type === "webhook" && verify && !verify.secret) {
      problems.push("Choose the secret the signature is checked against.");
    }
  }
  if ((kind === "connection" || kind === "connection_group") && !body.connector) {
    problems.push("Choose what kind of connection it is.");
  }
  return problems;
}

/**
 * A resource that is settings and no code, made and changed in the console:
 * a connection, a connection group, a variable, an event, a schedule or a
 * trigger. Saving makes a draft, deployed from the Releases screen.
 */
export function ResourceEditor({
  root,
  link,
  kind,
  path: opened,
  editable,
}: {
  root: string;
  link: string;
  kind: EditedKind;
  /** The resource to open, or nothing for a new one. */
  path: string | undefined;
  /** False in a production workspace. */
  editable: boolean;
}) {
  const about = ABOUT[kind];
  // A group of connections has no page of its own for the palette's pin to lead to.
  useEditedObject(
    `This ${about.noun}`,
    root,
    kind,
    kind === "connection_group" ? undefined : opened,
  );
  // A new one asked for in a folder (New … here, #764) starts with the folder's path.
  const [path, setPath] = useState(() => opened ?? startPathIn(location.search));
  const [body, setBody] = useState<Body>();
  /** The parts of the body that are written as JSON, as text. */
  const [json, setJson] = useState<Record<string, string>>({});
  const [scheduleProblems, setScheduleProblems] = useState<string[]>([]);
  const [typeAsked] = useQueryValue("type");
  const askedType =
    typeAsked === "webhook" || typeAsked === "event" || typeAsked === "form"
      ? typeAsked
      : undefined;
  const [state, setState] = useState<"new" | "draft" | "deployed" | "repository" | "removed">(
    "new",
  );
  // Counted up to read the resource again, as when someone else's version is loaded.
  const [again, setAgain] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [pathTaken, setPathTaken] = useState<string>();
  const [tried, setTried] = useState(false);
  // What is saved and what is on screen go through one hook: a save sends what was typed last,
  // and what is typed while one is in flight is saved after it.
  const draft = useDraftSave<Unsaved, { body: Body; revision: number }>({
    send: (snap, at) => {
      const written = bodyToSend(snap);
      return putDraft<{ body: Body; revision: number }>(
        root,
        snap.path,
        { kind, schemaVersion: 1, body: written as Record<string, unknown> },
        // A new one is a create: a path that is taken is refused, never overwritten.
        at ? { revision: at } : opened ? { first: true } : { create: true },
      );
    },
    applied: (saved, sent, current) => {
      // What the server sends back replaces the screen only if nothing was typed since.
      if (current) {
        draft.adopt({ ...sent, body: saved.body });
        setBody(saved.body);
      }
      setState("draft");
      drafts.reload();
      clearRecovery(recoveryKey);
      if (!opened && savedAs.current !== sent.path) {
        savedAs.current = sent.path;
        navigate(`${link}/resources/edit/${kind}/${sent.path}`, { replace: true });
      }
    },
    failed: (error) => {
      const refused = takenText(error);
      if (refused) setPathTaken(refused);
      else setProblem(failureText(error));
    },
  });
  const { dirty } = draft;
  const busy = draft.saving;
  const savedAs = useRef<string>(undefined);
  const startShelf = useRef(new Map<string, StartSettings>());
  const resources = useLoad<{ items: { path: string; kind: string; body: { mode?: string } }[] }>(
    `${root}/resources`,
  );
  const drafts = useLoad<{
    items: { path: string; kind: string; deleted: boolean; mode?: string }[];
  }>(`${root}/drafts`);
  const secrets = useLoad<{ items: { name: string }[] }>(`${root}/secrets`);

  useEffect(() => {
    let current = true;
    const jsonOf = (next: Body) => jsonParts(next, about.noun);
    const open = (next: Body, as: typeof state, at?: number) => {
      if (!current) return;
      setBody(next);
      setJson(jsonOf(next));
      setState(as);
      draft.reset({ path: opened ?? "", body: next, json: jsonOf(next) }, at);
    };
    if (!opened) {
      // The Triggers page says which kind of trigger it wants.
      open(
        about.noun === "trigger" && askedType
          ? { ...about.fresh, ...freshStart(askedType) }
          : about.fresh,
        "new",
      );
      return;
    }
    // A new one this editor has just saved is on the screen already, with what was typed while
    // the save was on its way: reading its draft back would put the first save over it (#207).
    if (opened === savedAs.current && again === 0) return;
    (async () => {
      const draft = await readDraft<Body>(root, opened);
      if (draft) {
        if (draft.deleted) {
          // A draft that removes it holds no settings: what is shown is what is deployed, and
          // nothing is saved from here.
          const resource = await api.get<{ body: Body }>(`${root}/resources/${opened}`);
          open(resource.body, "removed", draft.revision);
        } else open(draft.body, "draft", draft.revision);
      } else {
        const resource = await api.get<{ ownership: string; body: Body }>(
          `${root}/resources/${opened}`,
        );
        open(resource.body, resource.ownership === "ui" ? "deployed" : "repository");
      }
    })().catch((error) => current && setProblem(failureText(error)));
    return () => {
      current = false;
    };
  }, [root, opened, about, askedType, draft.reset, again]);

  // Changes not saved are not lost by a click elsewhere, Back, or closing the tab. A draft
  // saves itself a few seconds after the last change; something new waits for its first Save,
  // with a copy kept in this browser until then.
  useNavigationGuard(
    dirty && editable,
    `Your changes to ${path || `this new ${about.noun}`} are not saved. Leave anyway?`,
  );
  const recoveryKey = `${root}:${kind}`;
  const { kept, drop, taken } = useKeptCopy<{
    path: string;
    body: Body;
    json: Record<string, string>;
  }>(recoveryKey, !opened);
  useRecoveryCopy(recoveryKey, { path, body, json }, state === "new" && dirty);
  const autosave = useRef<() => Promise<boolean>>(async () => false);
  const failedFor = useRef<unknown>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts the wait again
  useEffect(() => {
    if (!dirty || busy || !editable || (state !== "draft" && state !== "deployed")) return;
    if (failedFor.current === body) return;
    const timer = setTimeout(async () => {
      if (!(await autosave.current())) failedFor.current = body;
    }, 3000);
    return () => clearTimeout(timer);
  }, [dirty, busy, editable, state, body, json]);

  // The assistant's proposals for a schedule's or a trigger's draft land here while it is open
  // (decision 0010, 3). This editor keeps no history, so a change applied is kept with what it
  // replaced: one step, taken back by Undo in the toast or by Ctrl+Z while nothing else was typed.
  const applied = useRef<{ before: Unsaved; after: Unsaved }>(undefined);
  const undoApplied = () => {
    const step = applied.current;
    applied.current = undefined;
    // Something typed since is the person's: it is not put back over.
    const now = draft.value();
    if (
      !step ||
      JSON.stringify([now?.body, now?.json]) !== JSON.stringify([step.after.body, step.after.json])
    ) {
      return;
    }
    setBody(step.before.body);
    setJson(step.before.json);
    draft.edit(step.before);
  };
  // The toast's Undo outlives this render: it takes the latest.
  const undoRef = useRef(undoApplied);
  undoRef.current = undoApplied;
  // Ctrl+Z through the shortcut registry, which leaves a field's own undo to the field.
  useShortcut(
    "undo",
    () => {
      if (!applied.current) return false;
      undoApplied();
    },
    { enabled: editable },
  );
  const { applying } = useProposalApplier({
    kind: kind === "trigger" ? "trigger" : "schedule",
    path: (kind === "schedule" || kind === "trigger") && body ? opened : undefined,
    read: () => {
      const now = draft.value();
      try {
        return bodyToSend({ path, body: body ?? {}, json, ...now });
      } catch {
        return { ...(now?.body ?? body ?? {}) };
      }
    },
    write: (next) => {
      const now = draft.value();
      const before: Unsaved = { path, body: body ?? {}, json, ...now };
      const settings = { ...next };
      setBody(settings);
      const parts = jsonParts(settings, about.noun);
      setJson(parts);
      const after: Unsaved = { path: before.path, body: settings, json: parts };
      draft.edit(after);
      applied.current = { before, after };
      notify.success(`Applied ${APPLIED_LABEL}.`, {
        action: { label: "Undo", onClick: () => undoRef.current() },
      });
    },
    readOnly: !editable || state === "removed" || state === "repository",
  });

  if (problem && !body) return <Notice tone="danger">{problem}</Notice>;
  if (!body) return <Loading />;

  const removed = state === "removed";
  // One defined in code is read only until it is taken over: Take over saves it as a file (#679).
  const readOnly = !editable || removed || state === "repository";
  /** Something changed: on top of the newest, not of this render's, so two changes both stay. */
  const edit = (part: Partial<Unsaved>) => {
    const next = { path, body, json, ...draft.value(), ...part };
    if (part.path !== undefined) setPath(part.path);
    if (part.body) setBody(part.body);
    if (part.json) setJson(part.json);
    draft.edit(next);
  };
  const change = (next: Body) =>
    edit({ body: tidy({ ...(draft.value()?.body ?? body), ...next }) });
  const text = (name: string) => (body[name] as string | undefined) ?? "";
  /** What the workspace has of a kind, deployed or still a draft. */
  const ofKind = (wanted: string, mode?: string): Option[] => {
    const known = new Map<string, string | undefined>();
    for (const one of resources.data?.items ?? []) {
      if (one.kind === wanted && (!mode || one.body.mode === mode)) known.set(one.path, undefined);
    }
    for (const draft of drafts.data?.items ?? []) {
      if (
        draft.kind === wanted &&
        !draft.deleted &&
        !known.has(draft.path) &&
        (!mode || draft.mode === mode)
      ) {
        known.set(draft.path, "A draft, not yet deployed.");
      }
    }
    return [...known].map(([value, hint]) => ({ value, label: value, ...(hint ? { hint } : {}) }));
  };
  const found = [
    ...resourceProblems(kind, body, json),
    ...(kind === "schedule" ? scheduleProblems : []),
  ];

  const save = async (): Promise<boolean> => {
    setProblem(undefined);
    setPathTaken(undefined);
    if (!PATH.test(path)) {
      setProblem(
        `Give the ${about.noun} a path: lowercase letters, digits, hyphens and underscores, in folders. For example ${about.example}.`,
      );
      return false;
    }
    if (found.length > 0) {
      // What is missing is listed under the form from now on, until it is put right.
      setTried(true);
      return false;
    }
    return draft.save(true);
  };

  autosave.current = save;

  const jsonField = (name: string, label: string, hint: string, rows = 6) => {
    const onChange = (value: string) =>
      edit({ json: { ...(draft.value()?.json ?? json), [name]: value } });
    return (
      <CodeField
        name={name}
        label={label}
        language="json"
        rows={rows}
        value={json[name] ?? ""}
        required={false}
        disabled={readOnly}
        hint={hint}
        onChange={onChange}
      />
    );
  };
  const description = (
    <TextField
      name="description"
      label="What it is for"
      value={text("description")}
      required={false}
      disabled={readOnly}
      onChange={(value) => change({ description: value })}
    />
  );
  const script = (
    <ComboboxField
      label="The script it starts"
      options={ofKind("script")}
      value={text("script") || undefined}
      disabled={readOnly}
      empty="This workspace has no scripts yet."
      onChange={(value) => change({ script: value ?? "" })}
    />
  );
  const enabled = (
    <CheckboxField
      name="enabled"
      label="Turned on"
      checked={body.enabled !== false}
      disabled={readOnly}
      onChange={(on) => change({ enabled: on ? undefined : false })}
    />
  );

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        compact
        mono={Boolean(opened)}
        title={opened ? path : `New ${about.noun}`}
        state={
          <>
            <Tag>{about.noun}</Tag>
            {removed ? <DraftMark draft="removed" /> : <StatePill state={state} />}
            {/* Its room is kept, so that on a phone it does not add a line as someone types. */}
            {readOnly ? null : (
              <span className="inline-flex min-h-6 min-w-[9.5rem] items-center">
                {dirty ? <StatePill state="unsaved" /> : null}
              </span>
            )}
            <DraftPresence root={root} path={opened} editing={!readOnly} noun={about.noun} />
          </>
        }
        actions={
          removed && editable && opened ? (
            <RemoveDraftButton
              root={root}
              kind={kind}
              path={opened}
              noun={about.noun}
              state="removed"
              onDone={() => setAgain((n) => n + 1)}
            />
          ) : readOnly ? null : (
            <div className="flex flex-wrap items-center gap-2">
              {opened && state !== "new" ? (
                <ResourceIdentity
                  root={root}
                  link={link}
                  label="Name and path"
                  row={{ path: opened, kind, ownership: "ui" }}
                  unsaved={dirty}
                  draft={draft}
                  onDone={(next) => {
                    if (next !== opened) navigate(`${link}/resources/edit/${kind}/${next}`);
                    // Only the title changed: what is on the screen stays, with what was typed since.
                    else {
                      setState("draft");
                      drafts.reload();
                    }
                  }}
                />
              ) : null}
              {opened && state !== "new" ? (
                <RemoveDraftButton
                  root={root}
                  kind={kind}
                  path={opened}
                  noun={about.noun}
                  state={state}
                  disabled={busy}
                  onDone={(did) =>
                    navigate(`${link}/${did === "discarded" ? "resources" : "changes"}`)
                  }
                />
              ) : null}
              <Button
                variant="primary"
                loading={busy}
                disabled={!dirty && state !== "new"}
                onClick={save}
              >
                Save draft
              </Button>
              {/* Shown before it can be used: nothing beside it moves as a draft saves itself. */}
              {opened && state !== "new" ? (
                <DeployMenu
                  root={root}
                  link={link}
                  path={path}
                  draft={draft}
                  disabled={busy || dirty || state !== "draft"}
                  onDeployed={() => setState("deployed")}
                />
              ) : null}
            </div>
          )
        }
        after={
          opened ? undefined : (
            <div className="w-72">
              <TextField
                name="path"
                label={`Path of the new ${about.noun}`}
                value={path}
                placeholder={about.example}
                hint="Its name in this workspace. It can be renamed later, and stays the same resource."
                {...(pathTaken ? { error: pathTaken } : {})}
                onChange={(next) => {
                  setPathTaken(undefined);
                  edit({ path: next });
                }}
              />
            </div>
          )
        }
      />
      <p className="m-0 max-w-3xl text-ink-muted">{about.says}</p>
      {!editable ? (
        <ProductionNotice
          root={root}
          noun="Resources"
          edit={path ? `resources/edit/${kind}/${path}` : undefined}
        />
      ) : removed ? (
        <Notice tone="attention">
          This {about.noun} is removed in your drafts. Nothing changes until that draft is deployed.
          The settings shown are what is deployed now. Keep this {about.noun} to take the removal
          back.
        </Notice>
      ) : state === "repository" ? (
        // Taking it over saves it as a draft (#679, the thin bar): its file once deployed.
        <TakeOverBar
          noun={about.noun}
          name={path ?? about.noun}
          how="code"
          busy={busy}
          onTakeOver={save}
          more={
            <>
              Its file is <code className="font-mono">{`${path}.${kind}.yaml`}</code>.
            </>
          }
        />
      ) : null}
      {kept && state === "new" && !dirty ? (
        <Notice
          tone="attention"
          action={
            <span className="flex gap-2">
              <Button
                size="small"
                onClick={() => {
                  edit({ path: kept.path, body: kept.body, json: kept.json });
                  taken();
                }}
              >
                Restore it
              </Button>
              <Button size="small" variant="quiet" onClick={drop}>
                Discard changes
              </Button>
            </span>
          }
        >
          A new {about.noun}
          {kept.path ? ` (${kept.path})` : ""} that was not saved is kept in this browser.
        </Notice>
      ) : null}
      {draft.clashed ? (
        <DraftClash
          what={about.noun}
          mine={() => JSON.stringify(draft.value()?.body ?? body, null, 2)}
          onTake={() => setAgain((n) => n + 1)}
        />
      ) : null}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}

      <Panel as="div" className="relative flex max-w-2xl flex-col gap-3 p-4">
        <ApplyingNotice applying={applying} />
        {kind === "connection" || kind === "connection_group" ? (
          <>
            <ComboboxField
              label="What kind of connection"
              options={[
                { value: "http", label: "HTTP", hint: "An API with an address and a key." },
                { value: "smtp", label: "Mail (SMTP)", hint: "A mail server to send through." },
                // A group's members would each need authorizing in a browser.
                ...(kind === "connection"
                  ? [
                      {
                        value: "oauth2",
                        label: "OAuth 2.0",
                        hint: "An account at a provider such as Google or Microsoft, authorized once.",
                      },
                    ]
                  : []),
                ...ofKind("connector").map((one) => ({
                  ...one,
                  hint: one.hint ?? "A connector of this workspace.",
                })),
              ]}
              value={text("connector") || undefined}
              disabled={readOnly}
              onChange={(value) => change({ connector: value ?? "" })}
            />
            {description}
          </>
        ) : null}
        {kind === "data_source" ? (
          <>
            <SelectField
              name="connector"
              label="What kind of database it is"
              // The kind's own list (`connector` in the data_source kind's schema).
              value={sourceConnector(body.connector).name}
              disabled={readOnly}
              options={SOURCE_CONNECTOR_NAMES.map((name) => ({
                value: name,
                label: SOURCE_CONNECTORS[name].title,
              }))}
              {...(state === "new"
                ? {}
                : {
                    hint: "Changed, it is set up again under Data sources in each workspace before it is used.",
                  })}
              onChange={(value) => change({ connector: value })}
            />
            {description}
            <p className="m-0 text-body-sm text-ink-muted">
              {sourceSentence(body.connector)} After it is deployed, connect it under{" "}
              <Link to={`${link}/sources`} className="text-action">
                Data sources
              </Link>
              .
            </p>
          </>
        ) : null}
        {kind === "variable" ? (
          <>
            {description}
            <VariableValueField
              name="default"
              label="Value when a workspace sets none (optional)"
              rows={2}
              value={text("default")}
              required={false}
              disabled={readOnly}
              onChange={(value) => change({ default: value })}
            />
          </>
        ) : null}
        {kind === "event" ? (
          <>
            {description}
            {jsonField(
              "payload",
              "What it carries, as JSON Schema",
              "Every published payload must match. A payload that does not is refused.",
              10,
            )}
          </>
        ) : null}
        {kind === "schedule" ? (
          <ScheduleFields
            root={root}
            body={body}
            change={change}
            readOnly={readOnly}
            sources={ofKind("trigger_source", "poll")}
            onProblems={setScheduleProblems}
            fresh={state === "new"}
          />
        ) : null}
        {kind === "trigger" ? (
          <>
            <SelectField
              name="trigger-type"
              label="It starts the script"
              value={text("type") || "webhook"}
              disabled={readOnly || state !== "new"}
              options={[
                { value: "webhook", label: "When its address is called" },
                { value: "event", label: "When an event is published" },
                { value: "form", label: "When someone fills in its form" },
              ]}
              {...(state === "new"
                ? {}
                : { hint: "What a trigger is cannot be changed once it is saved. Make another." })}
              onChange={(type) => {
                const kept = { script: text("script"), description: text("description") };
                // What the trigger was set to returns if it is changed back.
                const { script: _s, description: _d, ...own } = body as StartSettings;
                const made = switchStart(
                  startShelf.current,
                  { ...own, type: text("type") || "webhook" },
                  type,
                  () => freshStart(type),
                );
                edit({ body: { ...made, ...kept } });
              }}
            />
            {script}
            <FieldAbout path="trigger.description" name="what it is for">
              <TextField
                name="description"
                label="What it is for"
                value={text("description")}
                required={false}
                maxLength={500}
                disabled={readOnly}
                onChange={(value) => change({ description: value })}
              />
            </FieldAbout>
            {body.type === "webhook" ? (
              <WebhookSettings
                canRespond={false}
                trigger={body as unknown as WebhookTrigger}
                sources={ofKind("trigger_source", "webhook")}
                secrets={(secrets.data?.items ?? []).map((one) => ({
                  value: one.name,
                  label: one.name,
                }))}
                onChange={(trigger) => {
                  edit({
                    body: tidy({
                      ...trigger,
                      script: text("script"),
                      enabled: body.enabled,
                      description: text("description"),
                    }),
                  });
                }}
              />
            ) : null}
            {body.type === "event" ? (
              <>
                <EventStartFields
                  events={listenChoices(ofKind("event"))}
                  event={text("event")}
                  filter={text("filter") || undefined}
                  readOnly={readOnly}
                  onEvent={(event) => change({ event })}
                  onFilter={(filter) => change({ filter })}
                />
                <TagsField
                  value={body.tags as string[] | undefined}
                  readOnly={readOnly}
                  given="the event's payload"
                  onChange={(tags) => change({ tags })}
                />
              </>
            ) : null}
            {body.type === "form" ? (
              <FormDesigner
                trigger={body as unknown as FormTrigger}
                onChange={(trigger) => {
                  edit({
                    body: tidy({
                      ...trigger,
                      script: text("script"),
                      enabled: body.enabled,
                      description: text("description"),
                    }),
                  });
                }}
              />
            ) : null}
            {enabled}
          </>
        ) : null}
      </Panel>
      {found.length > 0 && tried ? (
        <Notice tone="attention">
          <ul className="m-0 pl-5">
            {found.map((one) => (
              <li key={one}>{one}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
    </section>
  );
}
