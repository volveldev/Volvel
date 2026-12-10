/**
 * The model editor's Access tab (#684, board 13): who sees the rows of its table. The ways as
 * cards and each rule as a sentence with blanks (the shared `RowRulesEditor`, which a table's
 * policy on Data uses too), then Check as a person against the draft's rules (#670), then a
 * warning only when an input has rules this table would otherwise expose, then the foot.
 */

import {
  type RowCondition,
  rulesExposure,
  showsEveryRow,
  type TablePolicy,
} from "@volvel/manifest";
import { Button } from "@volvel/ui";
import { Eye, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ApiError, api, apiFetch, read } from "../api.ts";
import { useMayOn } from "../kit/Can.tsx";
import { count } from "../kit/format.ts";
import {
  type Policy,
  RowRulesEditor,
  type Rule,
  SeeAsField,
  type SeenAs,
} from "../screens/RowRules.tsx";
import { PART_KEYS, type SettingsProps, WritesKeys } from "./ModelEditors.tsx";
import { readersSentence } from "./ModelRail.tsx";
import { settingOf } from "./model.ts";

/** What `POST …/models/check-as` answers (#670). */
interface CheckAnswer {
  seen: number;
  total: number;
  column?: { name: string; seen: number; total: number };
  builtAt: string;
}

/** "clinics": a column's name as a plural noun, for "1 of 3 clinics". */
const plural = (name: string) => {
  const words = name.replaceAll("_", " ");
  if (/(s|x|z|ch|sh)$/.test(words)) return `${words}es`;
  if (/[^aeiou]y$/.test(words)) return `${words.slice(0, -1)}ies`;
  return `${words}s`;
};

/** "invoices'" or "clinic's". */
const possessive = (name: string) => (name.endsWith("s") ? `${name}'` : `${name}'s`);

/** The first column of the row's own that a rule compares: the one Check as counts. */
const ruleColumn = (policy: Policy): string | undefined => {
  if (policy.type === "owner") return policy.column;
  if (policy.type !== "rules") return undefined;
  for (const rule of policy.rules) {
    if ("column" in rule.when && !rule.when.column.includes(".")) return rule.when.column;
  }
  return undefined;
};

/**
 * Check as a person: what someone would see by the draft's rules, asked again a moment after a
 * rule changes (#670). Not drawn for someone without the all-rows permission, who could not ask.
 */
function CheckAs({
  root,
  path,
  policy,
  deployed,
}: {
  root: string;
  path: string;
  policy: Policy;
  /** Whether the model is deployed: a draft-only one is deployed, then run, before it can be checked. */
  deployed: boolean;
}) {
  const may = useMayOn(root, { kind: "model", path }, "data_all:read");
  const tenant = root.split("/workspaces/")[0] as string;
  const [who, setWho] = useState<SeenAs>();
  const [asked, setAsked] = useState(0);
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "answer"; answer: CheckAnswer; label: string }
    | { kind: "failed"; words: string; retry: boolean }
  >({ kind: "idle" });
  const key = JSON.stringify(policy);
  const column = ruleColumn(policy);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` is Retry: it asks again
  useEffect(() => {
    if (!who) {
      setState({ kind: "idle" });
      return;
    }
    let current = true;
    setState((before) => (before.kind === "answer" ? before : { kind: "loading" }));
    // A moment after the last change, so typing through a rule asks once.
    const timer = setTimeout(() => {
      setState({ kind: "loading" });
      // Read directly: a check changes nothing, so nothing else on the page is read again.
      void apiFetch(`${root}/models/check-as`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path,
          rules: JSON.parse(key),
          ...("as" in who ? { as: who.as } : { asGroup: who.asGroup }),
          ...(column ? { column } : {}),
        }),
      })
        .then((response) => read<CheckAnswer>(response))
        .then((answer) => {
          if (current) setState({ kind: "answer", answer, label: who.label });
        })
        .catch((error: unknown) => {
          if (!current) return;
          const code = error instanceof ApiError ? error.code : undefined;
          setState(
            code === "not_built"
              ? {
                  kind: "failed",
                  words: deployed
                    ? "Run it once to check who sees which rows."
                    : "Deploy it, and run it once, to check who sees which rows.",
                  retry: false,
                }
              : code === "validation_failed"
                ? { kind: "failed", words: "Fix the rule above to check it.", retry: false }
                : {
                    kind: "failed",
                    words: `The check failed${error instanceof Error && error.message ? `: ${error.message}` : "."}`,
                    retry: true,
                  },
          );
        });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [root, path, key, column, who, deployed, asked]);

  if (!may("data_all:read")) {
    return (
      <p className="m-0 text-body-sm text-ink-muted" data-check-as="">
        Checking who sees which rows needs the data_all:read permission.
      </p>
    );
  }
  const answer = state.kind === "answer" ? state.answer : undefined;
  return (
    <div
      className="flex min-w-0 flex-col items-start gap-2 text-body-sm sm:flex-row sm:flex-wrap sm:items-center"
      data-check-as=""
    >
      <span className="inline-flex items-center gap-1.5 text-ink">
        <Eye aria-hidden="true" size={14} className="text-ink-muted" />
        Check as
      </span>
      <div className="w-full min-w-0 sm:w-72">
        <SeeAsField
          label="Check as"
          labelHidden
          usersPath={`${tenant}/end-users`}
          groupsPaths={{ endUsers: `${tenant}/end-user-groups`, members: `${tenant}/groups` }}
          value={who}
          onChange={setWho}
        />
      </div>
      <span aria-live="polite" className="min-w-0 text-ink-muted">
        {state.kind === "idle" ? (
          "Choose a person or a group to see what they would see by these rules."
        ) : state.kind === "loading" ? (
          "Checking…"
        ) : state.kind === "failed" ? (
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className={state.retry ? "text-danger" : ""}>{state.words}</span>
            {state.retry ? (
              <Button size="small" onClick={() => setAsked((n) => n + 1)}>
                Retry
              </Button>
            ) : null}
          </span>
        ) : answer ? (
          <span data-check-answer="">
            sees{" "}
            {answer.column && answer.column.total > 0 ? (
              <>
                <strong className="font-semibold text-ink">
                  {count(answer.column.seen)} of {count(answer.column.total)}
                </strong>{" "}
                {answer.column.total === 1
                  ? answer.column.name.replaceAll("_", " ")
                  : plural(answer.column.name)}
                , {count(answer.seen)} of {count(answer.total)}{" "}
                {answer.total === 1 ? "row" : "rows"}.
              </>
            ) : (
              <>
                <strong className="font-semibold text-ink">
                  {count(answer.seen)} of {count(answer.total)}
                </strong>{" "}
                {answer.total === 1 ? "row" : "rows"}.
              </>
            )}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/** An input's policy and columns, as its table's page reads them. */
interface InputTable {
  name: string;
  policy: TablePolicy;
  columns: { name: string; status?: string }[];
}

/**
 * The inputs a model reads whose rules its table would expose (the deploy review's test,
 * `rulesExposure`, POLISH-013), each said once with its fix: start from that input's rules when
 * they name columns this table has (F6).
 */
function ExposedInputs({
  root,
  inputs,
  policy,
  columns,
  readOnly,
  onStartFrom,
}: {
  root: string;
  inputs: readonly string[];
  policy: Policy;
  columns: readonly string[];
  readOnly: boolean;
  onStartFrom: (rules: Rule[]) => void;
}) {
  const key = [...new Set(inputs)].sort().join("\n");
  const [tables, setTables] = useState<{ key: string; found: InputTable[] }>();
  useEffect(() => {
    if (key === "") return;
    let current = true;
    void Promise.allSettled(
      key.split("\n").map((name) => api.get<InputTable>(`${root}/tables/${name}`)),
    ).then((answers) => {
      if (!current) return;
      setTables({
        key,
        found: answers.flatMap((answer, at) =>
          answer.status === "fulfilled"
            ? [{ ...answer.value, name: key.split("\n")[at] as string }]
            : [],
        ),
      });
    });
    return () => {
      current = false;
    };
  }, [root, key]);
  const exposed = (tables?.key === key ? tables.found : []).flatMap((input) => {
    const exposure = rulesExposure(policy as TablePolicy, input.policy);
    return exposure ? [{ input, exposure }] : [];
  });
  if (exposed.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-access-warning="">
      {exposed.map(({ input }) => {
        const own = input.policy.type === "owner";
        const everyRow = showsEveryRow(policy as TablePolicy);
        const fits =
          input.policy.type === "rules" &&
          input.policy.rules.every(
            (rule) =>
              "everyone" in rule.when || columns.includes((rule.when as { column: string }).column),
          );
        return (
          <div
            key={input.name}
            className="flex flex-wrap items-start gap-2 text-body-sm text-attention"
          >
            <TriangleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
            <p className="m-0 min-w-0 flex-1">
              <span className="font-mono text-code-sm">{input.name}</span>{" "}
              {own ? "shows each person only their own rows" : "has its own rules"}, but this table
              keeps every row it builds.{" "}
              {everyRow
                ? "Here everyone who can read data sees every one of them."
                : "These rules are what protect them here."}
            </p>
            {fits && !readOnly && input.policy.type === "rules" ? (
              <Button
                size="small"
                onClick={() =>
                  onStartFrom(
                    (input.policy as { rules: { when: RowCondition }[] }).rules.map((rule) => ({
                      allow: "read",
                      when: rule.when as Rule["when"],
                    })),
                  )
                }
              >
                Start from {possessive(input.name)} rules
              </Button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The models whose Access tab is on Rules decide, by `root|path`, kept until the console is
 * reloaded: Rules decide with no rule is written `rules: []`, as Only the all-rows permission is,
 * so the tab opening again (another tab and back, Undo, the draft read again) keeps the card the
 * person chose (#714). A reload opens it as Only the all-rows permission, which the card says.
 */
const onRules = new Set<string>();

/** The Access tab: the model's `rules`, as board 13 draws them. */
export function ModelAccess({ settings }: { settings: SettingsProps }) {
  const { root, path, body, deployed, change, readOnly, columns, problems, version } = settings;
  // Started again from a policy put in from outside: an input's rules.
  const [fresh, setFresh] = useState(0);
  const policy = (body.rules ?? { type: "open" }) as Policy;
  const ofRules = problems.filter((problem) => settingOf(problem) === "rules");
  const at = (problem: (typeof ofRules)[number]) =>
    problem.field?.match(/^(?:\/body)?\/rules\/rules\/(\d+)/)?.[1];
  const general = ofRules.filter((problem) => at(problem) === undefined);
  const inputs = useMemo(
    () =>
      settings.extract
        ? []
        : settings.code
          ? (body.reads ?? [])
          : (settings.inputs ?? []).filter((one) => one.kind !== "unknown").map((one) => one.name),
    [settings.extract, settings.code, body.reads, settings.inputs],
  );
  const deployedPolicy = deployed ? ((deployed.rules ?? { type: "open" }) as Policy) : undefined;
  const changed =
    deployedPolicy !== undefined && JSON.stringify(deployedPolicy) !== JSON.stringify(policy);
  const names = (columns ?? []).map((column) => column.name);
  const chosen = `${root}|${path}`;
  return (
    <div className="flex max-w-5xl flex-col gap-3 px-3 py-3" data-settings-part="access">
      {general.map((problem) => (
        <p
          key={`${problem.field}:${problem.message}`}
          role="alert"
          className="m-0 text-body-sm text-danger"
        >
          {problem.sentence ?? problem.message}
        </p>
      ))}
      <RowRulesEditor
        key={`${version}:${fresh}`}
        policy={policy}
        columns={(columns ?? []).map((column) => ({
          name: column.name,
          // Until a preview says, a column may be compared as text: the check says if it cannot.
          type: column.type === "number" ? "integer" : (column.type ?? "text"),
        }))}
        root={root}
        table={deployed ? path : undefined}
        readsOnly
        readOnly={readOnly}
        problemsAt={(index) =>
          ofRules
            .filter((problem) => at(problem) === String(index))
            .map((problem) => problem.sentence ?? problem.message)
        }
        onChange={(next) => change({ rules: next }, "the change to who sees rows")}
        noRulesAs={onRules.has(chosen) ? "rules" : "none"}
        onWay={(way) => {
          if (way === "rules") onRules.add(chosen);
          else onRules.delete(chosen);
        }}
      />
      {changed ? (
        <p className="m-0 text-body-sm text-ink-muted" data-access-deployed="">
          Changed in the draft. Deployed: {readersSentence(deployedPolicy)}
        </p>
      ) : null}
      <CheckAs root={root} path={path} policy={policy} deployed={deployed !== undefined} />
      <ExposedInputs
        root={root}
        inputs={inputs}
        policy={policy}
        columns={names}
        readOnly={readOnly}
        onStartFrom={(rules) => {
          change({ rules: { type: "rules", rules } }, "starting from an input's rules");
          setFresh((n) => n + 1);
        }}
      />
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-line border-t pt-2">
        <p className="m-0 text-body-sm text-ink-muted">
          Nobody writes to it but the model. People with the all-rows permission see every row.
        </p>
        <WritesKeys keys={PART_KEYS.access({ code: false, extract: false })} />
      </div>
    </div>
  );
}
