import { Button, CheckboxField, Notice, RadioCards, SelectField, TextField } from "@volvel/ui";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, type Loaded, useLoad } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { openHelp } from "../help/store.ts";
import { fieldsSavedUnlessChanged } from "../kit/afterSave.ts";
import { NotAllowed, useCan, useKnownAtTenant } from "../kit/Can.tsx";
import { ago, count, counted, type TokensUsed, tokensUsed } from "../kit/format.ts";
import { ErrorState, Loading, Pending } from "../kit/LoadState.tsx";
import { SectionLabel } from "../kit/layout.tsx";
import { SaveBar } from "../kit/SaveBar.tsx";
import { SecretField } from "../kit/SecretField.tsx";
import { Page } from "../ListScreen.tsx";
import { Link } from "../router.tsx";
import { GiveAccess } from "./GiveAccess.tsx";

type Provider = "anthropic" | "openai" | "gemini" | "scripted";

/** What each provider is called in the list, with the product people know it by. */
const PROVIDER_LABEL: Record<Provider, string> = {
  anthropic: "Anthropic (Claude)",
  openai: "OpenAI (ChatGPT)",
  gemini: "Google Gemini",
  scripted: "Scripted, for tests",
};
/** What a provider is called in a sentence. */
const PROVIDER_NAME: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
  scripted: "the scripted provider",
};

interface Settings {
  provider: Provider | null;
  model: string | null;
  enabled: boolean;
  monthlyCapTokens: number | null;
  keySet: boolean;
  keySetAt: string | null;
  keySetBy: string | null;
  lastCheck: { result: CheckResult; at: string; words: string } | null;
  blockedByOperator: boolean;
  offByInstance: boolean;
  providers: Provider[];
  /** Members who may use it: given `assistant:write` at the tenant. */
  members: number;
  autoAllowed: boolean;
  thinking: Thinking;
  runWithoutAsking: Unasked[];
}

type Thinking = "light" | "standard" | "thorough";

/** Each thinking setting, and what it costs, in the words of the screen (#375). */
const THINKING: readonly { value: Thinking; title: string; line: string }[] = [
  {
    value: "light",
    title: "Light",
    line: "Thinks briefly. The fewest tokens and the quickest replies, for questions and small changes. It may miss a step in a long task.",
  },
  {
    value: "standard",
    title: "Standard",
    line: "Thinks as much as most tasks need. The default.",
  },
  {
    value: "thorough",
    title: "Thorough",
    line: "Thinks longest before each step, for long or tricky tasks. Replies are slower, and each step can write several times the tokens.",
  },
];
const THINKING_NAME: Record<Thinking, string> = {
  light: "Light",
  standard: "Standard",
  thorough: "Thorough",
};

interface UnaskedWorkspace {
  id: string;
  slug: string;
  name: string;
}
/**
 * What the assistant may start without asking: a deployed flow, script or model, by its id, or a
 * pipeline, which covers each model in it and in the pipelines inside it (#497). The API keeps its
 * stored kind, `model_folder`; the screen says "Pipeline" (#686, decision 8 of #687).
 */
type Unasked =
  | {
      resourceId: string;
      kind: "flow" | "script" | "model";
      path: string;
      title: string | null;
      workspace: UnaskedWorkspace;
    }
  | { kind: "model_folder"; path: string; models: number; workspace: UnaskedWorkspace };

/** One listed run's key: its resource, or its pipeline in its workspace. */
const unaskedKey = (one: Unasked) =>
  "resourceId" in one ? one.resourceId : `${one.workspace.id}:${one.path}/`;
/** How the route takes a listed run: a resource by its id, a pipeline by workspace and path. */
const unaskedSent = (one: Unasked) =>
  "resourceId" in one ? one.resourceId : { workspaceId: one.workspace.id, folder: one.path };
const KIND_NAME: Record<Unasked["kind"], string> = {
  flow: "Flow",
  script: "Script",
  model: "Model",
  model_folder: "Pipeline",
};
/** A listed run's path as the list shows it. */
const shownPath = (one: Unasked) => one.path;

interface Usage {
  month: string;
  total: TokensUsed;
  /** The total by the thinking setting it was used with; only the settings used. */
  thinking?: Partial<Record<Thinking, { input: number; output: number }>>;
  conversations: number;
  people: ({
    memberId: string;
    name: string | null;
    email: string | null;
  } & TokensUsed)[];
}

type CheckResult = "ok" | "refused" | "unreachable";
interface Model {
  id: string;
  name: string;
  suggested: boolean;
}
/** A test of a key: what the provider said, for which provider and key ("" for the saved one). */
interface Tested {
  result: CheckResult | "failed";
  words: string;
  models: Model[];
  provider: Provider;
  key: string;
}

/** What was changed and not saved. Undefined: as saved. */
interface Draft {
  provider?: Provider | undefined;
  key: string;
  keyRemoved: boolean;
  /** Null: chosen to be cleared, with a change of provider. */
  model?: string | null | undefined;
  enabled?: boolean | undefined;
  cap?: string | undefined;
  autoAllowed?: boolean | undefined;
  thinking?: Thinking | undefined;
  /** The whole list as it would be saved. Undefined: as saved. */
  runs?: Unasked[] | undefined;
}
const NOTHING: Draft = { key: "", keyRemoved: false };

const MAX_CAP = 1_000_000_000_000;
/** The people listed by what they used; the rest are counted. */
const TOP = 5;

/** The 1st of the month after `month` (`YYYY-MM`, in UTC), as a day: "2027-01-01". */
function nextMonthStarts(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
}

/**
 * The words of a check as this screen says them: a sentence that sends the reader to this screen
 * is left out, and so is one that only says again what the line already says.
 */
function here(words: string, said?: string): string {
  return words
    .split(/(?<=\.)\s+/)
    .filter((one) => !one.includes("Governance › AI assistant") && one !== said)
    .join(" ");
}

/** A cap as typed, without the separators a person may put in a long number. */
const capOf = (text: string) => text.replace(/[\s,._]/g, "");

/**
 * The assistant's settings for one tenant (#267): the provider, its key and the model, on or off,
 * a monthly cap, what it has used this month, and who can use it. Each tenant brings its own key.
 */
export function AssistantSettings({ base, tenantId }: { base: string; tenantId: string }) {
  const loaded = useLoad<Settings>(`${base}/assistant/settings`);
  const usage = useLoad<Usage>(loaded.data ? `${base}/assistant/usage` : null);
  const known = useKnownAtTenant(base)("assistant_settings:write");
  const mayGive = useCan(base, "binding:write");
  const [draft, setDraft] = useState<Draft>(NOTHING);
  const [tested, setTested] = useState<Tested>();
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  /** What the last save was refused for, said in the bar with Save. */
  const [refused, setRefused] = useState<string>();
  const [giving, setGiving] = useState(false);
  const data = loaded.data;
  const killed = data ? data.offByInstance || data.blockedByOperator : false;
  const editable = known !== false && !killed;

  const testWith = async (provider: Provider, key: string) => {
    setTesting(true);
    try {
      const answer = await api.post<Omit<Tested, "provider" | "key">>(
        `${base}/assistant/settings/check`,
        key ? { provider, key } : { provider },
      );
      setTested({ ...answer, provider, key });
      return answer;
    } catch (error) {
      setTested({ result: "failed", words: failureText(error), models: [], provider, key });
      return undefined;
    } finally {
      setTesting(false);
    }
  };

  // The saved key's models are read once the screen knows the person may ask: the picker is
  // filled from what the key can use now, and a refused key shows as one.
  const listedFor = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again only for another saved key
  useEffect(() => {
    if (!data?.provider || !data.keySet || killed || known !== true) return;
    const of = `${data.provider} ${data.keySetAt ?? ""}`;
    if (listedFor.current === of) return;
    listedFor.current = of;
    void testWith(data.provider, "");
  }, [data?.provider, data?.keySet, data?.keySetAt, killed, known]);

  if (loaded.error) return <ErrorState error={loaded.error} onRetry={loaded.reload} />;
  if (!data) return <Pending of={loaded} />;

  const provider = draft.provider ?? data.provider;
  const providerChanged = draft.provider !== undefined && draft.provider !== data.provider;
  const name = provider ? PROVIDER_NAME[provider] : "";
  /** The provider at the start of a sentence. */
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  const keyStored = data.keySet && !providerChanged;
  const typed = draft.key.trim();
  const keyAfter = typed !== "" ? true : draft.keyRemoved ? false : keyStored;
  const model = draft.model !== undefined ? draft.model : providerChanged ? null : data.model;
  const autoAllowed = draft.autoAllowed ?? data.autoAllowed;
  const thinking = draft.thinking ?? data.thinking;
  const runs = draft.runs ?? data.runWithoutAsking;
  const enabled = draft.keyRemoved ? false : (draft.enabled ?? data.enabled);
  const capText =
    draft.cap ?? (data.monthlyCapTokens === null ? "" : String(data.monthlyCapTokens));

  // What is known of the key that would be saved: the typed one's test, or the saved one's.
  const check =
    tested && tested.provider === provider && tested.key === typed && (typed !== "" || keyStored)
      ? tested
      : undefined;
  const keyRefused = check?.result === "refused";
  const models = check?.result === "ok" ? check.models : undefined;
  const offered = models?.some((one) => one.id === model) ?? true;

  const capProblem = (() => {
    const text = capOf(capText);
    if (text === "") return undefined;
    const n = Number(text);
    return Number.isInteger(n) && n >= 1 && n <= MAX_CAP
      ? undefined
      : `A whole number of tokens from 1 to ${count(MAX_CAP)}, or empty for no cap.`;
  })();
  const missing = [
    !keyAfter || keyRefused ? "a working key" : null,
    model ? null : "a model",
  ].filter(Boolean);
  const enabledProblem =
    enabled && missing.length > 0 ? `Turning it on needs ${missing.join(" and ")}.` : undefined;

  const dirty =
    draft.provider !== undefined ||
    typed !== "" ||
    draft.keyRemoved ||
    draft.model !== undefined ||
    draft.enabled !== undefined ||
    draft.cap !== undefined ||
    draft.autoAllowed !== undefined ||
    draft.thinking !== undefined ||
    draft.runs !== undefined;

  const change = (next: Partial<Draft>) => {
    setRefused(undefined);
    setDraft((was) => ({ ...was, ...next }));
  };

  const test = async () => {
    if (!provider) return;
    setRefused(undefined);
    const answer = await testWith(provider, typed);
    // The suggested model is offered first, when none is chosen yet.
    const suggested = answer?.models.find((one) => one.suggested);
    if (answer?.result === "ok" && !model && suggested) change({ model: suggested.id });
  };

  /** Said in the bar, away from the key: so it names the key. */
  const keyRefusal = (words: string) =>
    `${Name} refused the key, so nothing was saved. ${here(words, "The provider refused the key.")}`.trim();
  const save = async () => {
    if (!dirty || busy || !provider) return;
    if (providerChanged && data.keySet && typed === "") {
      setRefused(`A key for ${name} is needed: a key is never sent to another provider.`);
      return;
    }
    if (typed !== "" && keyRefused && check) {
      setRefused(keyRefusal(check.words));
      return;
    }
    if (capProblem || enabledProblem) return;

    // What reaches other people is said before it is saved.
    const wasOn = data.enabled;
    const said: string[] = [];
    if (providerChanged && data.provider) {
      said.push(
        data.keySet
          ? `The stored key for ${PROVIDER_NAME[data.provider]} is removed, and ${name} is used from now on with the key you gave.`
          : `${Name} is used from now on in place of ${PROVIDER_NAME[data.provider]}.`,
      );
    }
    if (draft.keyRemoved) {
      said.push(
        `The stored key for ${PROVIDER_NAME[data.provider ?? provider]} is removed, and the assistant is turned off.`,
      );
    }
    if (wasOn && !enabled) {
      said.push(
        `${counted(data.members, "member")} ${data.members === 1 ? "loses" : "lose"} the assistant until it is turned on again. Their conversations are kept.`,
      );
    } else if (wasOn && providerChanged) {
      said.push(
        `${counted(data.members, "member")} who use the assistant go on with ${name} from their next message. Their conversations are kept.`,
      );
    }
    if (said.length > 0) {
      const title =
        said.length > 1
          ? "Save these changes to the assistant?"
          : draft.keyRemoved
            ? "Remove the key?"
            : wasOn && !enabled
              ? "Turn the assistant off?"
              : `Change the provider to ${name}?`;
      const sure = await ask.confirm({
        title,
        text: (
          <ul className="m-0 flex flex-col gap-1 pl-5">
            {said.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ),
        action: "Save",
        danger: true,
      });
      if (!sure) return;
    }

    const body: Record<string, unknown> = {};
    if (draft.provider !== undefined && draft.provider !== data.provider) body.provider = provider;
    if (typed !== "") body.key = typed;
    else if (draft.keyRemoved) body.key = null;
    if (model !== data.model) body.model = model;
    if (enabled !== data.enabled && !draft.keyRemoved) body.enabled = enabled;
    if (draft.cap !== undefined) {
      const text = capOf(draft.cap);
      const cap = text === "" ? null : Number(text);
      if (cap !== data.monthlyCapTokens) body.monthlyCapTokens = cap;
    }
    if (draft.autoAllowed !== undefined && draft.autoAllowed !== data.autoAllowed) {
      body.autoAllowed = draft.autoAllowed;
    }
    if (draft.thinking !== undefined && draft.thinking !== data.thinking) {
      body.thinking = draft.thinking;
    }
    if (draft.runs !== undefined) body.runWithoutAsking = draft.runs.map(unaskedSent);
    if (Object.keys(body).length === 0) {
      setDraft(NOTHING);
      return;
    }
    setBusy(true);
    try {
      await api.put(`${base}/assistant/settings`, body);
      // The key just tested is the saved one now: its models stay in the picker.
      if (tested && typed !== "" && tested.key === typed) setTested({ ...tested, key: "" });
      listedFor.current = null;
      await loaded.reload();
      setDraft(fieldsSavedUnlessChanged(draft, NOTHING));
      void usage.reload();
      notify.success("The assistant's settings are saved.");
    } catch (error) {
      if (error instanceof ApiError && error.code === "assistant_key_refused") {
        setRefused(keyRefusal(error.message));
      } else if (error instanceof ApiError && error.code === "assistant_provider_unreachable") {
        setRefused(
          `${Name} didn't answer, so the key could not be tested. Nothing was saved; try again. ${here(error.message)}`,
        );
      } else {
        notify.error(error);
      }
    } finally {
      setBusy(false);
    }
  };

  /** What is known of the key, in a line under it: the test just made, or the saved key's last. */
  const keyLine = (() => {
    if (!provider || draft.keyRemoved) return null;
    // The save's own refusal is said in the bar with Save.
    if (refused) return null;
    if (testing) {
      return (
        <p role="status" className="m-0 text-body-sm text-ink-muted">
          Testing the key with {name}…
        </p>
      );
    }
    const saved = !check && keyStored && typed === "" ? data.lastCheck : null;
    const last = check ?? saved;
    if (!last) return null;
    const when = saved ? ` (tested ${ago(saved.at)})` : "";
    if (last.result === "ok") {
      return (
        <Notice tone="success">
          {last.words}
          {when}
        </Notice>
      );
    }
    if (last.result === "refused") {
      return (
        <Notice tone="danger">
          {Name} refused the key{when}. {here(last.words, "The provider refused the key.")} Replace
          it with one that works.
        </Notice>
      );
    }
    if (last.result === "unreachable") {
      return (
        <Notice tone="attention">
          {Name} didn't answer.{" "}
          {keyStored && typed === ""
            ? "The settings are saved; try Test key again."
            : "Try Test key again."}{" "}
          {here(last.words)}
        </Notice>
      );
    }
    return <Notice tone="attention">The key could not be tested. {here(last.words)}</Notice>;
  })();

  /** The model picker: what the key can use, with what is chosen kept whatever the list says. */
  const modelField = (() => {
    const chosen = model ?? "";
    const keep = chosen ? [{ value: chosen, label: chosen }] : [];
    if (!provider) {
      return {
        options: [{ value: "", label: "Select a provider first" }],
        hint: "The models come from the provider, for the key you give it.",
        disabled: true,
      };
    }
    if (testing) {
      return {
        options: [...keep, ...(chosen ? [] : [{ value: "", label: "Loading the models…" }])],
        hint: `Reading the models this key can use from ${name}…`,
        disabled: true,
      };
    }
    if (models) {
      const list = models.map((one) => ({
        value: one.id,
        label: one.suggested ? `${one.name} (Suggested)` : one.name,
      }));
      return {
        options: [
          ...(chosen ? [] : [{ value: "", label: "Select a model" }]),
          ...(chosen && !offered ? [{ value: chosen, label: `${chosen} (not offered)` }] : []),
          ...list,
        ],
        hint: chosen
          ? `${Name}'s id for it: ${chosen}.`
          : "Read from the provider for this key, so new models appear without an update.",
        error:
          chosen && !offered ? `This key can no longer use ${chosen}. Choose another.` : undefined,
        disabled: false,
      };
    }
    if (check && check.result !== "ok") {
      return {
        options: chosen ? keep : [{ value: "", label: "No models to choose from" }],
        hint: `The list of models could not be read, so the saved model is kept. ${here(check.words)}`,
        disabled: !chosen,
      };
    }
    if (!keyAfter) {
      return {
        options: chosen ? keep : [{ value: "", label: "Give a key first" }],
        hint: "Give a key and test it to see the models it can use.",
        disabled: true,
      };
    }
    return {
      options: chosen ? keep : [{ value: "", label: "Test the key first" }],
      hint: "Press Test key to see the models this key can use.",
      disabled: !chosen,
    };
  })();

  const providers = [
    ...data.providers,
    ...(data.provider && !data.providers.includes(data.provider) ? [data.provider] : []),
  ];

  const status = killed ? (
    <Notice tone="attention">
      {data.offByInstance
        ? "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF."
        : "An operator of this instance turned the assistant off for this tenant."}{" "}
      Only an operator can turn it on again. Nobody can use it, and these settings can't be changed
      until it is back.
    </Notice>
  ) : !data.provider ? (
    <Notice tone="info">
      The assistant isn't set up yet. Choose a provider, paste its key and test it, then choose a
      model and turn it on.
    </Notice>
  ) : data.enabled ? (
    <Notice tone="success">
      On, with {PROVIDER_NAME[data.provider]}
      {data.model ? ` and ${data.model}` : ""}. {counted(data.members, "member")} can use it.
    </Notice>
  ) : (
    <Notice tone="plain">
      Set up, and turned off. Nobody can use the assistant until it is turned on.
    </Notice>
  );

  return (
    <Page
      title="AI assistant"
      description="Choose the provider, give its key and choose a model, turn the assistant on, and set a monthly cap if you want one. The tenant uses its own key, and pays its own provider."
    >
      <div className="flex max-w-2xl flex-col gap-6">
        {status}
        {known === false ? (
          <NotAllowed permission="assistant_settings:write" what="the assistant's settings" />
        ) : null}
        <form
          className="flex max-w-xl flex-col gap-4"
          aria-label="The assistant's settings"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={!editable} className="contents">
            <SelectField
              name="provider"
              label="Provider"
              value={provider ?? ""}
              options={[
                ...(provider ? [] : [{ value: "", label: "Select a provider" }]),
                ...providers.map((one) => ({ value: one, label: PROVIDER_LABEL[one] })),
              ]}
              hint={
                providerChanged && data.keySet && data.provider
                  ? `The stored key for ${PROVIDER_NAME[data.provider]} is removed when you save. Give ${name}'s key below.`
                  : "Whose models the assistant uses. Each tenant brings its own key."
              }
              onChange={(next) => {
                const chosen = (next || undefined) as Provider | undefined;
                change({
                  provider: chosen === data.provider ? undefined : chosen,
                  model: chosen === data.provider ? undefined : null,
                  key: "",
                  keyRemoved: false,
                });
              }}
            />
            <div className="flex flex-col gap-2">
              <SecretField
                label="Key"
                name="assistantKey"
                stored={keyStored}
                setAt={keyStored ? data.keySetAt : null}
                setBy={keyStored ? data.keySetBy : null}
                value={draft.key}
                onChange={(next) => change({ key: next })}
                removed={draft.keyRemoved}
                {...(editable
                  ? { onRemove: (removed: boolean) => change({ keyRemoved: removed }) }
                  : {})}
                disabled={!editable || !provider}
                hint={
                  provider
                    ? `${Name}'s API key. It is tested with ${name} before it is saved, stored encrypted, and never shown again.`
                    : "Choose a provider first."
                }
              />
              {editable && provider && !draft.keyRemoved && (typed !== "" || keyStored) ? (
                <span>
                  <Button size="small" loading={testing} onClick={() => void test()}>
                    Test key
                  </Button>
                </span>
              ) : null}
              <div aria-live="polite">{keyLine}</div>
            </div>
            <SelectField
              name="model"
              label="Model"
              value={model ?? ""}
              options={modelField.options}
              hint={modelField.hint}
              {...(modelField.error ? { error: modelField.error } : {})}
              disabled={modelField.disabled}
              onChange={(next) =>
                change({
                  model: next === (data.model ?? "") && !providerChanged ? undefined : next || null,
                })
              }
            />
            <div className="flex flex-col gap-1">
              <span aria-hidden="true" className="text-body-sm font-medium text-ink">
                Thinking
              </span>
              <RadioCards
                label="Thinking"
                options={THINKING}
                value={thinking}
                onChange={(next) => change({ thinking: next === data.thinking ? undefined : next })}
              />
              <p className="m-0 text-body-sm text-ink-muted">
                How long the model thinks before each answer and each step of a task. Providers bill
                thinking as tokens written, so it counts toward the cap. A model that doesn&apos;t
                think is not affected.
              </p>
            </div>
            <CheckboxField
              name="enabled"
              label="Turned on"
              checked={enabled}
              disabled={draft.keyRemoved}
              hint={
                draft.keyRemoved
                  ? "Removing the key turns it off."
                  : "While it is on, members given the assistant can use it."
              }
              {...(enabledProblem ? { error: enabledProblem } : {})}
              onChange={(next) => change({ enabled: next === data.enabled ? undefined : next })}
            />
            <CheckboxField
              name="autoAllowed"
              label="Auto allowed"
              checked={autoAllowed}
              hint="In Auto the assistant works through a task by itself. It runs what can be undone, such as reads, drafts and changes to a person's own dashboards, and still asks before running anything else, saving a script or a code model, pausing or canceling, deciding an approval, sharing, binding or removing anything. Turning this off turns Auto off in every chat."
              onChange={(next) =>
                change({ autoAllowed: next === data.autoAllowed ? undefined : next })
              }
            />
            <RunsWithoutAsking
              base={base}
              runs={runs}
              autoAllowed={autoAllowed}
              editable={editable}
              onChange={(next) =>
                change({ runs: sameRuns(next, data.runWithoutAsking) ? undefined : next })
              }
            />
            <TextField
              name="monthlyCapTokens"
              label="Monthly cap (tokens)"
              value={capText}
              placeholder="No cap"
              required={false}
              hint="Tokens a month, sent and written together. Empty means no cap. Past it, the assistant says so and stops until the 1st (UTC)."
              {...(capProblem ? { error: capProblem } : {})}
              onChange={(next) =>
                change({
                  cap:
                    capOf(next) ===
                    (data.monthlyCapTokens === null ? "" : String(data.monthlyCapTokens))
                      ? undefined
                      : next,
                })
              }
            />
          </fieldset>
        </form>

        <UsageThisMonth usage={usage} cap={data.monthlyCapTokens} tenantId={tenantId} />

        <section aria-label="Who can use it" className="flex flex-col gap-2">
          <SectionLabel>Who can use it</SectionLabel>
          <p className="m-0">
            {counted(data.members, "member")} can use the assistant
            {data.enabled && !killed ? "." : " when it is on."}
          </p>
          <p className="m-0 text-body-sm text-ink-muted">
            Using the assistant is its own permission. A tenant admin doesn't have it until they
            give it to themselves: the role <code className="font-mono">assistant_user</code>, or a
            role that names <code className="font-mono">assistant:write</code>.
          </p>
          <span className="flex flex-wrap items-center gap-3">
            {mayGive ? (
              <Button size="small" onClick={() => setGiving(true)}>
                Give it to someone
              </Button>
            ) : null}
            <Link to={`/t/${tenantId}/members`} className="text-body-sm text-action">
              Members &amp; access
            </Link>
          </span>
        </section>

        <p className="m-0">
          <Button
            size="small"
            variant="quiet"
            className="-ml-2"
            onClick={() =>
              openHelp("volvel-tenant-assistant#what-the-assistant-sends-to-the-provider")
            }
          >
            What the assistant sends to the provider
          </Button>
        </p>
      </div>
      {editable ? (
        <SaveBar
          dirty={dirty}
          saving={busy}
          onSave={() => void save()}
          onDiscard={() => {
            setRefused(undefined);
            setDraft(NOTHING);
          }}
          what="the assistant's settings"
          problem={refused}
        />
      ) : null}
      <GiveAccess
        base={base}
        open={giving}
        startRole="assistant_user"
        onClose={() => setGiving(false)}
        onGiven={() => void loaded.reload()}
      />
    </Page>
  );
}

/** Tokens in and out this month against the cap, the conversations, and who used the most. */
const sameRuns = (a: Unasked[], b: Unasked[]) =>
  a.length === b.length && a.every((one, at) => b[at] && unaskedKey(one) === unaskedKey(b[at]));

/**
 * The flows, scripts, models and pipelines the assistant may start in Auto without asking
 * (#497): a list to remove from, and a picker to add to. The change is kept in the form and saved
 * with the rest.
 */
function RunsWithoutAsking({
  base,
  runs,
  autoAllowed,
  editable,
  onChange,
}: {
  base: string;
  runs: Unasked[];
  autoAllowed: boolean;
  editable: boolean;
  onChange: (next: Unasked[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="p-0 font-medium">Runs the assistant may start without asking</legend>
      <p className="m-0 text-body-sm text-ink-muted">
        {autoAllowed
          ? "In Auto, the assistant starts these flows, scripts and models without waiting for a person. A pipeline covers every model in it, and in the pipelines inside it. A run of several models, such as a model with what reads it, goes without asking only when each model is listed. Every other run waits for a person."
          : "This applies only while Auto is allowed. Auto is turned off, so every run waits for a person."}
      </p>
      {runs.length === 0 ? (
        <p className="m-0 text-body-sm text-ink-muted">
          None are listed, so every run waits for a person.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {runs.map((run) => (
            <li
              key={unaskedKey(run)}
              className="flex flex-wrap items-center justify-between gap-2 rounded-inner border border-line px-3 py-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 flex-wrap items-baseline gap-2">
                  <span className="text-meta text-ink-muted">{KIND_NAME[run.kind]}</span>
                  <code className="min-w-0 break-all font-mono text-code">{shownPath(run)}</code>
                </span>
                {"title" in run && run.title ? (
                  <span className="text-meta text-ink-muted">{run.title}</span>
                ) : null}
                {run.kind === "model_folder" ? (
                  <span className="text-meta text-ink-muted">
                    {run.models === 0
                      ? "No model is deployed in it now"
                      : `${counted(run.models, "model")} in it now`}
                  </span>
                ) : null}
                <span className="text-meta text-ink-muted">in {run.workspace.name}</span>
              </span>
              <Button
                size="small"
                variant="quiet"
                aria-label={`Remove ${shownPath(run)}`}
                onClick={() => onChange(runs.filter((one) => unaskedKey(one) !== unaskedKey(run)))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <AddRun
          base={base}
          runs={runs}
          onAdd={(run) => {
            onChange([...runs, run]);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : editable ? (
        <span>
          <Button size="small" onClick={() => setAdding(true)}>
            Add a flow, script or model
          </Button>
        </span>
      ) : null}
    </fieldset>
  );
}

interface Deployed {
  id: string;
  kind: "flow" | "script" | "model";
  path: string;
  title?: string | null;
}

/** Every pipeline a model path is in, the outermost first: `a/b/m` is in `a` and `a/b`. */
const foldersOf = (path: string): string[] =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, at, parts) => parts.slice(0, at + 1).join("/"));

/**
 * Choose a workspace, then one of its deployed flows, scripts or models, or one of its pipelines,
 * that is not listed yet.
 */
function AddRun({
  base,
  runs,
  onAdd,
  onCancel,
}: {
  base: string;
  runs: Unasked[];
  onAdd: (run: Unasked) => void;
  onCancel: () => void;
}) {
  const workspaces = useLoad<{ items: { id: string; slug: string; name: string }[] }>(
    `${base}/workspaces`,
  );
  const [workspaceId, setWorkspaceId] = useState("");
  const [resourceId, setResourceId] = useState("");
  const flows = useLoad<{ items: Deployed[] }>(
    workspaceId ? `${base}/workspaces/${workspaceId}/resources?kind=flow` : null,
  );
  const scripts = useLoad<{ items: Deployed[] }>(
    workspaceId ? `${base}/workspaces/${workspaceId}/resources?kind=script` : null,
  );
  const models = useLoad<{ items: Deployed[] }>(
    workspaceId ? `${base}/workspaces/${workspaceId}/resources?kind=model` : null,
  );
  const workspace = workspaces.data?.items.find((one) => one.id === workspaceId);
  const listed = new Set(runs.map(unaskedKey));
  const ofKind = (loaded: typeof flows, kind: Deployed["kind"]) =>
    (loaded.data?.items ?? []).filter((one) => one.kind === kind);
  const deployedModels = ofKind(models, "model");
  // Each pipeline a deployed model is in, with how many models are under it.
  const folders = new Map<string, number>();
  for (const model of deployedModels) {
    for (const folder of foldersOf(model.path)) folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const offered: { value: string; label: string; run: Unasked }[] = workspace
    ? [
        ...[...ofKind(flows, "flow"), ...ofKind(scripts, "script"), ...deployedModels].map(
          (one) => ({
            value: one.id,
            label: `${KIND_NAME[one.kind]} ${one.path}${one.title ? ` (${one.title})` : ""}`,
            run: {
              resourceId: one.id,
              kind: one.kind,
              path: one.path,
              title: one.title ?? null,
              workspace,
            } as Unasked,
          }),
        ),
        ...[...folders]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([path, count]) => ({
            value: `folder:${path}`,
            label: `Pipeline ${path} (${counted(count, "model")})`,
            run: { kind: "model_folder", path, models: count, workspace } as Unasked,
          })),
      ].filter((one) => !listed.has(unaskedKey(one.run)))
    : [];
  const failed = workspaces.error ?? flows.error ?? scripts.error ?? models.error;
  const loading =
    workspaceId !== "" && (flows.loading || scripts.loading || models.loading) && !failed;
  const chosen = offered.find((one) => one.value === resourceId);
  return (
    <div className="flex flex-col gap-3 rounded-inner border border-line p-3">
      <SelectField
        name="unasked-workspace"
        label="Workspace"
        value={workspaceId}
        disabled={workspaces.loading || workspaces.error !== undefined}
        options={[
          {
            value: "",
            label: workspaces.loading ? "Loading the workspaces" : "Select a workspace",
          },
          ...(workspaces.data?.items ?? []).map((one) => ({ value: one.id, label: one.name })),
        ]}
        onChange={(next) => {
          setWorkspaceId(next);
          setResourceId("");
        }}
      />
      {workspaceId ? (
        <SelectField
          name="unasked-resource"
          label="Flow, script or model"
          value={resourceId}
          disabled={loading || failed !== undefined}
          {...(loading || (!failed && offered.length === 0)
            ? {
                hint: loading
                  ? "Loading what is deployed."
                  : "Nothing deployed here is left to add: no flows, scripts or models, or all are listed already.",
              }
            : {})}
          options={[
            { value: "", label: loading ? "Loading" : "Select a flow, script or model" },
            ...offered.map(({ value, label }) => ({ value, label })),
          ]}
          onChange={setResourceId}
        />
      ) : null}
      {failed ? (
        <Notice tone="danger">
          Could not read the list: {failed.message} Close this and try again.
        </Notice>
      ) : null}
      <span className="flex flex-wrap items-center gap-2">
        <Button
          size="small"
          variant="primary"
          disabled={!chosen}
          onClick={() => {
            if (chosen) onAdd(chosen.run);
          }}
        >
          Add
        </Button>
        <Button size="small" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </div>
  );
}

function UsageThisMonth({
  usage,
  cap,
  tenantId,
}: {
  usage: Loaded<Usage>;
  cap: number | null;
  tenantId: string;
}) {
  const body = (() => {
    if (usage.error) {
      return (
        <ErrorState error={usage.error} what="what the assistant used" onRetry={usage.reload} />
      );
    }
    const data = usage.data;
    if (!data) return <Loading what="what the assistant used" />;
    const used = data.total.input + data.total.output;
    const over = cap !== null && used >= cap;
    const top = data.people.slice(0, TOP);
    const byThinking = THINKING.flatMap(({ value }) => {
      const used = data.thinking?.[value];
      return used && used.input + used.output > 0 ? [[value, used] as const] : [];
    });
    return (
      <>
        <p className="m-0">
          {count(used)} tokens{cap !== null ? ` of a cap of ${count(cap)}` : ", with no cap"}:{" "}
          {data.total.cached === null
            ? `${count(data.total.input)} sent and ${count(data.total.output)} written.`
            : `${count(data.total.input)} sent, ${count(data.total.cached)} of them from the provider's cache, and ${count(data.total.output)} written.`}{" "}
          {counted(data.conversations, "conversation")} started this month.
        </p>
        {data.total.cached !== null ? (
          <p className="m-0 text-body-sm text-ink-muted">
            Cached tokens are sent again on each step of a conversation, and the provider reads them
            from its cache. Each provider bills them at a fraction of the price of other tokens
            sent. They count toward the cap like any other.
          </p>
        ) : null}
        {byThinking.length > 0 ? (
          <p className="m-0 text-body-sm text-ink-muted">
            By thinking:{" "}
            {byThinking
              .map(
                ([level, used]) =>
                  `${THINKING_NAME[level]} ${count(used.input + used.output)} tokens, ${count(used.output)} written`,
              )
              .join("; ")}
            .
          </p>
        ) : null}
        {over ? (
          <Notice tone="attention">
            Stopped for this month. The assistant starts again on {nextMonthStarts(data.month)}{" "}
            (UTC), or when the cap is raised.
          </Notice>
        ) : null}
        {top.length === 0 ? (
          <p className="m-0 text-body-sm text-ink-muted">Nobody has used it this month.</p>
        ) : (
          <ul aria-label="Who used the most" className="m-0 flex list-none flex-col gap-1 p-0">
            {top.map((one) => (
              <li
                key={one.memberId}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-line border-b py-1 last:border-b-0 max-sm:flex-col"
              >
                {one.name !== null || one.email !== null ? (
                  <Link
                    to={`/t/${tenantId}/members/${one.memberId}`}
                    className="min-w-0 break-words text-action"
                  >
                    {one.name ?? one.email}
                  </Link>
                ) : (
                  <span className="text-ink-muted">Someone no longer on the instance</span>
                )}
                <span className="text-body-sm tabular-nums text-ink-muted">{tokensUsed(one)}</span>
              </li>
            ))}
          </ul>
        )}
        {data.people.length > TOP ? (
          <p className="m-0 text-body-sm text-ink-muted">
            And {counted(data.people.length - TOP, "other person", "other people")}.
          </p>
        ) : null}
      </>
    );
  })();
  return (
    <section aria-label="Usage this month" className="flex flex-col gap-2">
      <SectionLabel>Usage this month</SectionLabel>
      {body}
    </section>
  );
}
