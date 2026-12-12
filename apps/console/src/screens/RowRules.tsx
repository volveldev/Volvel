import * as fuzzy from "@volvel/markup/fuzzy";
import {
  AddChip,
  Button,
  ComboboxField,
  Menu,
  RadioCards,
  SelectField,
  showValue,
} from "@volvel/ui";
import { ChevronDown, Ellipsis, Lock } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api, useLoad } from "../api.ts";
import { AttributeNameField, attributeReach, useAttributeNames } from "../kit/attributeNames.tsx";
import { DataTable } from "../kit/DataTable.tsx";
import { count, counted } from "../kit/format.ts";
import { ErrorState } from "../kit/LoadState.tsx";
import { usePagedList } from "../kit/paged.tsx";

type Condition =
  | { everyone: true }
  | { column: string; is: "principal" }
  | { column: string; in: "groups" }
  | { column: string; equals: { attribute: string } };
export interface Rule {
  allow: "read" | "write" | "all";
  when: Condition;
}
export type Policy =
  | { type: "open" }
  | { type: "owner"; column: string }
  | { type: "rules"; rules: Rule[] };

type Kind = "everyone" | "principal" | "groups" | "attribute";
const kindOf = (when: Condition): Kind =>
  "everyone" in when
    ? "everyone"
    : "is" in when
      ? "principal"
      : "in" in when
        ? "groups"
        : "attribute";

/** What a policy means, in a sentence, for the list of tables and the top of this section. */
export function policyText(policy: { type: string; column?: string; rules?: Rule[] }): string {
  if (policy.type === "owner") return `Each person sees their own rows (${policy.column})`;
  if (policy.type === "rules") {
    const count = policy.rules?.length ?? 0;
    // A model's table may have no rule at all: only the all-rows permission reads it (#684).
    if (count === 0) return "Only the all-rows permission";
    return `By ${count} ${count === 1 ? "rule" : "rules"}`;
  }
  return "Everyone with access";
}

/**
 * A rule's column in words. One of the row's own is its name; one read through a reference,
 * `client.code`, is "the code of its client", and through two, `pet.client.code`, "the code of
 * the client of its pet".
 */
export function columnWords(column: string): string {
  const steps = column.split(".");
  if (steps.length < 2) return column;
  const [reference, ...rest] = steps;
  return `${rest
    .reverse()
    .map((step) => `the ${step} of `)
    .join("")}its ${reference}`;
}

/** One rule in words: "People in the group named in team may read". */
export function ruleText(rule: Rule): string {
  const when = rule.when;
  const column = "column" in when ? columnWords(when.column) : "";
  const who =
    "everyone" in when
      ? "Everyone with access"
      : "is" in when
        ? `The person named in ${column}`
        : "in" in when
          ? `People in the group named in ${column}`
          : `People whose ${when.equals.attribute} is in ${column}`;
  return `${who} may ${rule.allow === "read" ? "read" : "read and change"} the row.`;
}

/** The kinds of column each kind of rule compares, as the server allows them (`ruleColumnTypes`). */
const COMPARES: Record<Exclude<Kind, "everyone">, string[]> = {
  // What can hold a person's or a group's ID or name.
  principal: ["uuid", "text"],
  // A group's key may be one of an enum's values: an enum is held as text.
  groups: ["uuid", "text", "enum"],
  attribute: ["uuid", "text", "integer", "enum"],
};

/** The kinds of rule that can compare a column of a type, the likeliest first. */
const kindsFor = (type: string): Exclude<Kind, "everyone">[] =>
  (["groups", "attribute", "principal"] as const).filter((kind) => COMPARES[kind].includes(type));

const TYPE_WORDS: Record<string, string> = {
  timestamp: "time",
  date: "date",
  boolean: "yes-or-no",
  number: "decimal number",
  json: "JSON",
  list: "list",
  file: "file",
  enum_list: "list of choices",
};

/**
 * Why no rule can test a column, or nothing when one can (F12): a rule compares a column with the
 * person reading, as text.
 */
export function untestable(type: string): string | undefined {
  if (kindsFor(type).length > 0) return undefined;
  if (type === "reference") return "a reference: choose a column of the row it points to";
  return `a ${TYPE_WORDS[type] ?? type}: a rule tests text, IDs, whole numbers or choices`;
}

export interface RuleColumn {
  name: string;
  type: string;
  /** For a reference: the table it points to. */
  references?: string | null;
}

/** A column a rule may name, as its blank offers it: the row's own, or one under a reference. */
interface Choice {
  value: string;
  type: string;
  group?: string;
  /** Why no rule can test it, for a column offered grayed. */
  reason?: string;
}

/** The tables a table's references point to, each once. */
const pointedTo = (columns: RuleColumn[]) =>
  columns.flatMap((column) =>
    column.type === "reference" && column.references ? [column.references] : [],
  );

/**
 * The active columns of each table named, read when the editor opens, so a rule can read a
 * column of the row a reference leads to: `clinic.code`.
 */
function useReferenced(root: string | undefined, wanted: string[]) {
  const key = [...new Set(wanted)].sort().join("\n");
  const [found, setFound] = useState<{
    key: string;
    tables: Record<string, RuleColumn[] | "failed">;
  }>();
  useEffect(() => {
    if (!root || key === "") return;
    let current = true;
    const names = key.split("\n");
    void Promise.allSettled(
      names.map((name) =>
        api.get<{ columns: (RuleColumn & { status: string })[] }>(`${root}/tables/${name}`),
      ),
    ).then((answers) => {
      if (!current) return;
      const tables: Record<string, RuleColumn[] | "failed"> = {};
      answers.forEach((answer, index) => {
        tables[names[index] as string] =
          answer.status === "fulfilled"
            ? answer.value.columns.filter((column) => column.status === "active")
            : "failed";
      });
      setFound({ key, tables });
    });
    return () => {
      current = false;
    };
  }, [root, key]);
  const loading = Boolean(root) && key !== "" && found?.key !== key;
  return { loading, tables: found?.key === key ? found.tables : {} };
}

/** Two conditions are the same when they say the same, in whatever order the store kept their keys. */
const sameWhen = (a: Condition, b: Condition) =>
  kindOf(a) === kindOf(b) &&
  ("column" in a ? a.column : "") === ("column" in b ? b.column : "") &&
  ("equals" in a ? a.equals.attribute : "") === ("equals" in b ? b.equals.attribute : "");

/** A start for a new rule, in the words its chip says. */
export interface RuleStart {
  label: string;
  rule: Rule;
}

const EMAIL_LIKE = /mail/;
const GROUP_LIKE =
  /(^|_|\.)(group|groups|team|clinic|department|dept|region|branch|site|office|location|division|store|unit)(_|\.|$)/;
const PERSON_LIKE = /(^|_)(owner|assignee|user|person|created_by)(_id)?$/;

/**
 * Up to three rules to start from, each built from this table's columns and each one that can
 * work here (F12): an email column gives "… is their email", a group-like column "… is one of
 * their groups", a column naming a person "… is them". A rule the table already has is not offered.
 */
export function ruleStarts(columns: readonly Choice[], rules: readonly Rule[]): RuleStart[] {
  const fits = columns.filter((one) => !one.reason);
  const name = (one: Choice) => one.value.split(".").slice(-2).join(".");
  const found: RuleStart[] = [];
  const add = (column: Choice | undefined, when: Condition, words: string) => {
    if (!column || rules.some((rule) => sameWhen(rule.when, when))) return;
    found.push({ label: `${column.value} ${words}`, rule: { allow: "read", when } });
  };
  const email = fits.find(
    (one) => COMPARES.attribute.includes(one.type) && EMAIL_LIKE.test(name(one)),
  );
  if (email) add(email, { column: email.value, equals: { attribute: "email" } }, "is their email");
  const group = fits.find(
    (one) => COMPARES.groups.includes(one.type) && GROUP_LIKE.test(name(one)),
  );
  if (group) add(group, { column: group.value, in: "groups" }, "is one of their groups");
  const person = fits.find(
    (one) => COMPARES.principal.includes(one.type) && PERSON_LIKE.test(name(one)),
  );
  if (person) add(person, { column: person.value, is: "principal" }, "is them");
  return found.slice(0, 3);
}

/** The closest of some names to one not found, for "Did you mean": one or two letters apart. */
function closest(name: string, names: readonly string[]): string | undefined {
  const distance = (a: string, b: string) => {
    const row = Array.from({ length: b.length + 1 }, (_, at) => at);
    for (let i = 1; i <= a.length; i += 1) {
      let before = row[0] as number;
      row[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const kept = row[j] as number;
        row[j] = Math.min(
          (row[j] as number) + 1,
          (row[j - 1] as number) + 1,
          before + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        before = kept;
      }
    }
    return row[b.length] as number;
  };
  const ranked = names
    .map((one) => ({ one, far: distance(name, one) }))
    .filter((one) => one.far <= 2)
    .sort((a, b) => a.far - b.far);
  return ranked[0]?.one;
}

/** A blank of a rule's sentence: a native select, drawn as a chip in the line of words. */
function Blank({
  label,
  value,
  onChange,
  children,
  mono = false,
  pick,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  mono?: boolean;
  /** Set to put the cursor in the blank, for a fix that asks to choose. */
  pick?: (element: HTMLSelectElement | null) => void;
}) {
  return (
    <span className="relative inline-flex max-w-full">
      <select
        ref={pick}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className={`h-7 max-w-full min-w-0 cursor-pointer [field-sizing:content] appearance-none truncate rounded-control border border-line-control bg-field pr-6 pl-2 text-ink outline-offset-2 hover:border-line-strong focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-default disabled:opacity-60 ${
          mono ? "font-mono text-code-sm" : "text-body-sm"
        }`}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        size={14}
        className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 text-ink-muted"
      />
    </span>
  );
}

/** Words of a rule's sentence, kept on one line; at a phone's width each piece is a line. */
const Words = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">{children}</span>
);

/** What a value blank holds: "groups", "principal", or "attr:<name>"; "attr:" is another attribute. */
const blankOf = (when: Condition): string =>
  "in" in when
    ? "groups"
    : "is" in when
      ? "principal"
      : "equals" in when
        ? `attr:${when.equals.attribute}`
        : "";

/** One rule as a sentence with blanks (board 13): "A reader sees a row when its [clinic] is [one of] [their groups]". */
function RuleSentence({
  rule,
  index,
  lead,
  choices,
  readsOnly,
  readOnly,
  names,
  namesPath,
  valuesOf,
  problems,
  checked,
  onChange,
  onDuplicate,
  onRemove,
}: {
  rule: Rule;
  index: number;
  lead: string;
  choices: Choice[];
  readsOnly: boolean;
  readOnly: boolean;
  names: ReturnType<typeof useAttributeNames>;
  namesPath: string | null;
  /** Where a column's values are read, with how many rows have each, or nothing. */
  valuesOf: ((column: string) => string) | undefined;
  /** What the check found wrong with this rule, in its words. */
  problems: readonly string[];
  /** Whether the columns a rule can name are all known, so a name not among them is wrong. */
  checked: boolean;
  onChange: (next: Rule) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const columnBlank = useRef<HTMLSelectElement | null>(null);
  const when = rule.when;
  const column = "column" in when ? when.column : "";
  const choice = choices.find((one) => one.value === column);
  const attribute = "equals" in when ? when.equals.attribute : undefined;
  const [typing, setTyping] = useState(attribute === "");
  const values = useLoad<{ values: { value: string; count: number; label?: string }[] }>(
    // A text or choice column's: what a group's key or an attribute would have to match.
    valuesOf && choice && !column.includes(".") && ["text", "enum"].includes(choice.type)
      ? valuesOf(column)
      : null,
  );
  const more = (
    <Menu
      label={<Ellipsis aria-hidden="true" size={16} />}
      ariaLabel={`More for rule ${index + 1}`}
      align="end"
      triggerClassName="border border-line-control grid size-7 shrink-0 place-items-center rounded-control text-ink-muted hover:bg-hover hover:text-ink disabled:opacity-60"
      items={[
        { label: "Duplicate", onSelect: onDuplicate },
        { label: "Remove", danger: true, onSelect: onRemove },
      ]}
    />
  );
  const frame = (sentence: ReactNode, under?: ReactNode) => (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-control border border-line bg-surface px-3 py-2"
      data-rule={index}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Lock aria-hidden="true" size={14} className="mt-2 shrink-0 text-ink-muted" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5 text-body-sm text-ink sm:flex-row sm:flex-wrap sm:items-center">
          {sentence}
        </div>
        {readOnly ? null : more}
      </div>
      {under}
      {problems.map((problem) => (
        <p key={problem} role="alert" className="m-0 text-body-sm text-danger">
          {problem}
        </p>
      ))}
    </div>
  );
  if ("everyone" in when) {
    return frame(<span>{lead} sees every row.</span>);
  }
  const type = choice?.type;
  const kind = kindOf(when);
  // What the column's type lets a rule do: "one of" a person's groups, or "equal to" one of theirs.
  const kinds: readonly Exclude<Kind, "everyone">[] = type
    ? kindsFor(type)
    : ["groups", "attribute", "principal"];
  const equalKinds = kinds.filter((one) => one !== "groups");
  const op = kind === "groups" ? "one" : "equal";
  const known = names.known ?? [];
  const otherAttribute =
    attribute !== undefined &&
    attribute !== "" &&
    attribute !== "email" &&
    names.known !== undefined &&
    !known.some((one) => one.name === attribute);
  const withColumn = (next: string) => {
    const nextType = choices.find((one) => one.value === next)?.type;
    const fits = nextType ? kindsFor(nextType) : [];
    // The comparison is kept when the new column can make it, and else the first it can.
    const nextKind = fits.includes(kind as Exclude<Kind, "everyone">) ? kind : fits[0];
    onChange({
      ...rule,
      when:
        nextKind === "groups"
          ? { column: next, in: "groups" }
          : nextKind === "principal"
            ? { column: next, is: "principal" }
            : { column: next, equals: { attribute: attribute ?? "email" } },
    });
  };
  const withOp = (next: string) => {
    if (next === "one") onChange({ ...rule, when: { column, in: "groups" } });
    else if (equalKinds.includes("attribute"))
      onChange({ ...rule, when: { column, equals: { attribute: "email" } } });
    else onChange({ ...rule, when: { column, is: "principal" } });
  };
  const withValue = (next: string) => {
    if (next === "groups") onChange({ ...rule, when: { column, in: "groups" } });
    else if (next === "principal") onChange({ ...rule, when: { column, is: "principal" } });
    else if (next === "attr:") {
      setTyping(true);
      onChange({ ...rule, when: { column, equals: { attribute: "" } } });
    } else {
      setTyping(false);
      onChange({ ...rule, when: { column, equals: { attribute: next.slice(5) } } });
    }
  };

  // What is wrong with the rule against these columns, on its row, with its fix (F6).
  let wrong: { words: string; fix?: { label: string; apply: () => void } } | undefined;
  if (checked && !choice) {
    const near = closest(
      column,
      choices.filter((one) => !one.reason).map((one) => one.value),
    );
    wrong = {
      words: `${column} is not a column of this table${near ? `. Did you mean ${near}?` : "."}`,
      fix: near
        ? { label: `Use ${near}`, apply: () => withColumn(near) }
        : { label: "Choose a column", apply: () => columnBlank.current?.focus() },
    };
  } else if (choice && type && !kindsFor(type).includes(kind as Exclude<Kind, "everyone">)) {
    const other = kindsFor(type)[0];
    wrong = {
      words: choice.reason
        ? `A rule cannot test ${column}: ${choice.reason}.`
        : `${column} is ${TYPE_WORDS[type] ? `a ${TYPE_WORDS[type]}` : `an ${type}`} column, which cannot be ${kind === "groups" ? "one of their groups" : kind === "principal" ? "them" : "compared that way"}.`,
      fix: other
        ? {
            label:
              other === "groups"
                ? "Make it one of their groups"
                : other === "attribute"
                  ? "Make it equal to their email"
                  : "Make it equal to them",
            apply: () =>
              onChange({
                ...rule,
                when:
                  other === "groups"
                    ? { column, in: "groups" }
                    : other === "attribute"
                      ? { column, equals: { attribute: "email" } }
                      : { column, is: "principal" },
              }),
          }
        : { label: "Choose another column", apply: () => columnBlank.current?.focus() },
    };
  }
  const groups = [...new Set(choices.flatMap((one) => (one.group ? [one.group] : [])))];
  const columnOption = (one: Choice) => (
    <option key={one.value} value={one.value} disabled={Boolean(one.reason)}>
      {one.reason ? `${one.value} — ${one.reason}` : one.value}
    </option>
  );
  const reach =
    attribute !== undefined && namesPath && attribute !== "email"
      ? attributeReach(names, attribute)
      : undefined;
  const sampled = values.data?.values ?? [];

  return frame(
    <>
      <Words>{lead} sees a row when its</Words>
      <Blank
        label={`Rule ${index + 1}: column`}
        value={column}
        onChange={withColumn}
        mono
        pick={(element) => {
          columnBlank.current = element;
        }}
      >
        {choice ? null : <option value={column}>{column || "Choose"}</option>}
        {choices.filter((one) => !one.group).map(columnOption)}
        {groups.map((group) => (
          <optgroup key={group} label={group}>
            {choices.filter((one) => one.group === group).map(columnOption)}
          </optgroup>
        ))}
      </Blank>
      <Words>
        is
        {kinds.includes("groups") && equalKinds.length > 0 ? (
          <Blank label={`Rule ${index + 1}: how it compares`} value={op} onChange={withOp}>
            <option value="one">one of</option>
            <option value="equal">equal to</option>
          </Blank>
        ) : (
          <span>{op === "one" ? "one of" : "equal to"}</span>
        )}
      </Words>
      <Blank
        label={`Rule ${index + 1}: what it compares with`}
        value={typing ? "attr:" : blankOf(when)}
        onChange={withValue}
      >
        {op === "one" ? (
          <option value="groups">their groups</option>
        ) : (
          <>
            {equalKinds.includes("attribute") ? (
              <>
                <option value="attr:email">their email</option>
                {known
                  .filter((one) => !one.builtIn && one.name !== "email")
                  .map((one) => (
                    <option key={one.name} value={`attr:${one.name}`}>
                      their {one.name}
                    </option>
                  ))}
                {attribute &&
                attribute !== "email" &&
                !known.some((one) => one.name === attribute) ? (
                  <option value={`attr:${attribute}`}>their {attribute}</option>
                ) : null}
                <option value="attr:">another attribute…</option>
              </>
            ) : null}
            {equalKinds.includes("principal") ? <option value="principal">them</option> : null}
          </>
        )}
        {sampled.length > 0 ? (
          // Its values, with how many rows have each (F5), to read: a rule compares the column
          // with the person reading, never with a value of its own.
          <optgroup label={`In ${column} now: a rule compares it with the reader, not a value`}>
            {sampled.slice(0, 12).map((one) => (
              <option key={one.value} value={`value:${one.value}`} disabled>
                {one.label ?? one.value} · {counted(one.count, "row")}
              </option>
            ))}
          </optgroup>
        ) : null}
      </Blank>
      {readsOnly ? null : (
        <Words>
          and may
          <Blank
            label={`Rule ${index + 1}: what it lets them do`}
            value={rule.allow === "read" ? "read" : "all"}
            onChange={(next) => onChange({ ...rule, allow: next as Rule["allow"] })}
          >
            <option value="read">read it</option>
            <option value="all">read and change it</option>
          </Blank>
        </Words>
      )}
    </>,
    <>
      {(typing || otherAttribute) && namesPath && attribute !== undefined ? (
        <div className="max-w-xs">
          <AttributeNameField
            path={namesPath}
            id={`attribute-${index}`}
            label="Attribute"
            value={attribute}
            onChange={(next) =>
              onChange({ ...rule, when: { column, equals: { attribute: next } } })
            }
          />
        </div>
      ) : null}
      {reach ? (
        <p
          className={`m-0 text-body-sm ${reach.tone === "warn" ? "text-attention" : "text-ink-muted"}`}
        >
          {reach.text}
        </p>
      ) : null}
      {wrong ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="m-0 text-body-sm text-danger">{wrong.words}</p>
          {wrong.fix && !readOnly ? (
            <Button size="small" onClick={wrong.fix.apply}>
              {wrong.fix.label}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>,
  );
}

export type Mode = Policy["type"] | "none";

/**
 * Chooses who sees and changes a table's rows (board 13): the ways as cards, then, under Rules
 * decide, each rule as one sentence with blanks, new rules from examples that read as sentences,
 * and what is wrong with a rule on its row. One editor for a table's policy (Data) and a model's
 * rules (the Access tab): a model's rules only let people read, and may be none at all.
 */
export function RowRulesEditor({
  policy,
  columns,
  root,
  table,
  onSave,
  onChange,
  readsOnly = false,
  readOnly = false,
  problemsAt,
  noRulesAs = "none",
  onWay,
}: {
  policy: Policy;
  /** The table's active columns. */
  columns: RuleColumn[];
  /** The workspace's address, to read the columns of the tables its references point to. */
  root?: string;
  /** The table, once it has rows: each column's values are listed, with their counts, beside a rule. */
  table?: string | undefined;
  /** Saves the rules by themselves, with a button of their own. */
  onSave?: (policy: Policy) => Promise<unknown>;
  /**
   * Told each change instead, for an editor that saves the rules with the rest of what it edits
   * (a model's draft): there is no button of its own. Told nothing while a rule is half-written.
   */
  onChange?: (policy: Policy) => void;
  /**
   * A derived table's rules: they only let people read (its rows are written by its model alone),
   * and there may be none, so only the all-rows permission sees a row.
   */
  readsOnly?: boolean;
  readOnly?: boolean;
  /** What the check found wrong with the rule at each place, in its words. */
  problemsAt?: (index: number) => readonly string[];
  /**
   * The card a derived table's policy of no rules opens on. Rules decide with none and Only the
   * all-rows permission are both written `rules: []` (#684), so an editor that remembers which one
   * the person chose says it here (#714); otherwise it opens as Only the all-rows permission.
   */
  noRulesAs?: "rules" | "none";
  /** Told the card chosen, when the editor opens and each time it changes. */
  onWay?: (way: Mode) => void;
}) {
  const allRowsOnly = readsOnly;
  const [mode, setMode] = useState<Mode>(
    policy.type === "rules" && policy.rules.length === 0 && allRowsOnly ? noRulesAs : policy.type,
  );
  const toldWay = useRef(onWay);
  toldWay.current = onWay;
  useEffect(() => {
    toldWay.current?.(mode);
  }, [mode]);
  const [owner, setOwner] = useState(policy.type === "owner" ? policy.column : "");
  const [rules, setRules] = useState<Rule[]>(policy.type === "rules" ? policy.rules : []);
  const [removed, setRemoved] = useState<{ rule: Rule; at: number }>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const identifying = columns.filter((column) => COMPARES.principal.includes(column.type));
  // The attribute names people carry, read once a rule may compare with one.
  const namesPath = root ? `${root}/attribute-names` : null;
  const names = useAttributeNames(
    mode === "rules" && rules.some((rule) => !("everyone" in rule.when)) ? namesPath : null,
  );
  // The tables the references point to, then the ones their references point to: a rule follows
  // at most two references (`pet.client.code`).
  const near = useReferenced(root, pointedTo(columns));
  const far = useReferenced(
    root,
    Object.values(near.tables).flatMap((found) =>
      found === "failed" ? [] : pointedTo(found).filter((name) => !(name in near.tables)),
    ),
  );
  const referenced = {
    loading: near.loading || far.loading,
    tables: { ...far.tables, ...near.tables },
  };
  /**
   * The columns a rule can name: the row's own, then, under each reference, the columns of the
   * row it points to, then, under each reference of that row, the columns of the row that one
   * points to. A column no rule can test is offered grayed, with why (F12).
   */
  const choices: Choice[] = useMemo(() => {
    const read = (name: string) => {
      const found = referenced.tables[name];
      return !found || found === "failed" ? [] : found;
    };
    const as = (column: RuleColumn, value: string, group?: string): Choice => {
      const reason = untestable(column.type);
      return {
        value,
        type: column.type,
        ...(group ? { group } : {}),
        ...(reason ? { reason } : {}),
      };
    };
    const own = columns.map((column) => as(column, column.name));
    const through = columns
      .filter((column) => column.type === "reference" && column.references)
      .flatMap((column) => {
        const target = column.references as string;
        const once = read(target)
          .filter((one) => one.type !== "reference")
          .map((one) =>
            as(one, `${column.name}.${one.name}`, `Through ${column.name}, a row of ${target}`),
          );
        const twice = read(target)
          .filter((one) => one.type === "reference" && one.references)
          .flatMap((one) =>
            read(one.references as string)
              .filter((last) => last.type !== "reference")
              .map((last) =>
                as(
                  last,
                  `${column.name}.${one.name}.${last.name}`,
                  `Through ${column.name}, then its ${one.name}, a row of ${one.references}`,
                ),
              ),
          );
        return [...once, ...twice];
      });
    // The columns that can be tested first, so the list reads as what can be chosen.
    return [...own, ...through].sort(
      (a, b) => Number(Boolean(a.reason)) - Number(Boolean(b.reason)),
    );
  }, [columns, referenced.tables]);
  const unread = Object.entries(referenced.tables)
    .filter(([, found]) => found === "failed")
    .map(([name]) => name);
  const columnHint = referenced.loading
    ? "Loading the columns of the tables its references point to…"
    : unread.length > 0
      ? `The columns of ${unread.join(", ")} could not be read, so none of them is offered.`
      : undefined;
  const touched = () => {
    setSaved(false);
    setRemoved(undefined);
  };
  const edit = (index: number, next: Rule) => {
    setRules((before) => before.map((rule, each) => (each === index ? next : rule)));
    touched();
  };
  const add = (rule: Rule) => {
    setRules((before) => [...before, rule]);
    setMode("rules");
    touched();
  };
  const firstFit = (kind: Exclude<Kind, "everyone">) =>
    choices.find((one) => !one.reason && !one.group && COMPARES[kind].includes(one.type));
  const starts = ruleStarts(choices, rules);
  // A new rule is the likeliest start, else the first column a group can be named in.
  const newRule = (): Rule => {
    if (starts[0]) return starts[0].rule;
    const group = firstFit("groups");
    if (group) return { allow: "read", when: { column: group.value, in: "groups" } };
    const other = firstFit("attribute");
    return { allow: "read", when: { column: other?.value ?? "", equals: { attribute: "email" } } };
  };
  const lead = readsOnly ? "A reader" : "A person";

  const whole = rules.every(
    (rule) =>
      "everyone" in rule.when ||
      (rule.when.column !== "" && (!("equals" in rule.when) || rule.when.equals.attribute !== "")),
  );
  const wanted: Policy | undefined =
    mode === "open"
      ? { type: "open" }
      : mode === "none"
        ? { type: "rules", rules: [] }
        : mode === "owner"
          ? owner
            ? { type: "owner", column: owner }
            : undefined
          : whole && (rules.length > 0 || allRowsOnly)
            ? { type: "rules", rules }
            : undefined;

  // An editor that saves the rules with the rest is told of each whole change.
  const told = useRef(JSON.stringify(policy));
  useEffect(() => {
    if (!onChange || !wanted) return;
    const now = JSON.stringify(wanted);
    if (now === told.current) return;
    told.current = now;
    onChange(wanted);
  });

  const cards = readsOnly
    ? [
        {
          value: "open" as Mode,
          title: "Anyone who can read data",
          line: "Every row, to everyone with data:read.",
        },
        ...(mode === "owner" || policy.type === "owner"
          ? [
              {
                value: "owner" as Mode,
                title: "Each reader their own rows",
                line: "A column names who sees each row.",
              },
            ]
          : []),
        {
          value: "rules" as Mode,
          title: "Rules decide",
          // Chosen with no rule, it means what the next card means, and is saved as it (#714).
          line:
            mode === "rules" && rules.length === 0
              ? "With no rule, the same as Only the all-rows permission."
              : "A reader sees the rows a rule lets them.",
        },
        {
          value: "none" as Mode,
          title: "Only the all-rows permission",
          line: "Nobody else sees any row.",
        },
      ]
    : [
        {
          value: "open" as Mode,
          title: "Anyone who can read data",
          line: "Every row, to everyone with data:read.",
        },
        {
          value: "owner" as Mode,
          title: "Each person their own rows",
          line: "A column names who owns each row.",
        },
        {
          value: "rules" as Mode,
          title: "Rules decide",
          line: "A person sees and changes the rows a rule lets them.",
        },
      ];
  // Leaving Rules decide keeps the rules here until saved, and says they go (POLISH-012).
  const dropped = mode !== "rules" && rules.length > 0 ? rules.length : 0;

  return (
    <fieldset
      disabled={readOnly}
      className="m-0 flex min-w-0 max-w-5xl flex-col gap-3 border-0 p-0"
      data-row-rules=""
    >
      <RadioCards<Mode>
        label="Who sees rows"
        across
        options={cards}
        value={mode}
        onChange={(value) => {
          setMode(value);
          touched();
        }}
      />
      {dropped > 0 ? (
        <p className="m-0 text-body-sm text-attention" role="status">
          {onSave
            ? `Its ${counted(dropped, "rule")} ${dropped === 1 ? "is" : "are"} dropped when this is saved. Choose Rules decide to keep ${dropped === 1 ? "it" : "them"}.`
            : `Its ${counted(dropped, "rule")} ${dropped === 1 ? "is" : "are"} left out of the draft. Choose Rules decide to put ${dropped === 1 ? "it" : "them"} back.`}
        </p>
      ) : null}
      {mode === "owner" ? (
        <div className="max-w-sm">
          <SelectField
            name="owner"
            label="The column that holds each row's owner"
            value={owner}
            options={[
              { value: "", label: "Choose a column" },
              ...identifying.map((column) => ({ value: column.name, label: column.name })),
            ]}
            hint="It holds the person's ID. A row added with none is given to whoever added it."
            onChange={(value) => {
              setOwner(value);
              touched();
            }}
          />
        </div>
      ) : null}
      {mode === "rules" ? (
        <>
          {rules.length === 0 ? (
            <p className="m-0 text-body-sm text-ink-muted" data-rules-empty="">
              {allRowsOnly
                ? "No rule yet: nobody but the all-rows permission sees a row. Kept with no rule, it is saved as Only the all-rows permission, and opens as that next time."
                : "No rule yet. Add one to save: until then the rows stay as they are."}
            </p>
          ) : null}
          {rules.map((rule, index) => (
            <RuleSentence
              // biome-ignore lint/suspicious/noArrayIndexKey: a rule has no identity but its place while it is being written
              key={index}
              rule={rule}
              index={index}
              lead={lead}
              choices={choices}
              readsOnly={readsOnly}
              readOnly={readOnly}
              names={names}
              namesPath={namesPath}
              valuesOf={
                root && table
                  ? (column) =>
                      `${root}/column-values?table=${encodeURIComponent(table)}&column=${encodeURIComponent(column)}`
                  : undefined
              }
              problems={problemsAt?.(index) ?? []}
              checked={!referenced.loading}
              onChange={(next) => edit(index, next)}
              onDuplicate={() => {
                setRules((before) => [
                  ...before.slice(0, index + 1),
                  rule,
                  ...before.slice(index + 1),
                ]);
                touched();
              }}
              onRemove={() => {
                setRules((before) => before.filter((_, each) => each !== index));
                setSaved(false);
                setRemoved({ rule, at: index });
              }}
            />
          ))}
          {removed ? (
            <p className="m-0 flex items-center gap-2 text-body-sm text-ink-muted" role="status">
              Rule removed.
              <Button
                size="small"
                variant="quiet"
                onClick={() => {
                  setRules((before) => [
                    ...before.slice(0, removed.at),
                    removed.rule,
                    ...before.slice(removed.at),
                  ]);
                  setRemoved(undefined);
                }}
              >
                Undo
              </Button>
            </p>
          ) : null}
          {readOnly ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <AddChip onClick={() => add(newRule())} disabled={rules.length >= 20}>
                Rule
              </AddChip>
              {starts.length > 0 ? (
                <>
                  <span className="text-body-sm text-ink-muted">or start from</span>
                  {starts.map((start) => (
                    <button
                      key={start.label}
                      type="button"
                      onClick={() => add(start.rule)}
                      className="inline-flex h-7 cursor-pointer items-center rounded-control border border-line-control px-3 text-body-sm text-ink-muted outline-offset-2 hover:border-line-button hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      {start.label}
                    </button>
                  ))}
                </>
              ) : null}
            </div>
          )}
          {columnHint ? <p className="m-0 text-body-sm text-ink-muted">{columnHint}</p> : null}
        </>
      ) : null}
      {onSave ? (
        <div className="flex items-center gap-3">
          <Button
            variant="primary"
            loading={busy}
            disabled={wanted === undefined}
            onClick={async () => {
              if (!wanted) return;
              setBusy(true);
              try {
                await onSave(wanted);
                setSaved(true);
              } catch {
                // The screen around this shows why.
              } finally {
                setBusy(false);
              }
            }}
          >
            Save who sees rows
          </Button>
          {saved ? (
            <span className="text-success">Saved. It applies from the next request.</span>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}

/** "Dana Ruiz · northside": a person as the picker lists them. */
const personLabel = (user: { email: string; name?: string; groups: string[] }) =>
  `${user.name?.trim() || user.email}${user.groups.length > 0 ? ` · ${user.groups.join(", ")}` : ""}`;

interface GroupChoice {
  id: string;
  name: string;
}

/** Who to see a table as: an end user, or someone in a group. */
export type SeenAs = { as: string; label: string } | { asGroup: string; label: string };

/**
 * The one picker of who to see rows as (POLISH-002): the tenant's end users, searched on the
 * server, then its groups, in one list. Used by See it as on a table's page and by Check as on a
 * model's Access tab.
 */
export function SeeAsField({
  label,
  labelHidden = false,
  usersPath,
  groupsPaths,
  value,
  onChange,
  hint,
}: {
  label: string;
  labelHidden?: boolean;
  /** The tenant's end users, a page at a time and searched on the server. */
  usersPath: string;
  /** The tenant's lists of groups, of end users and of members: the ones the person may read are offered. */
  groupsPaths?: { endUsers: string; members: string } | undefined;
  value: SeenAs | undefined;
  onChange: (next: SeenAs | undefined) => void;
  hint?: string;
}) {
  const [typed, setTyped] = useState("");
  // The server searches, so an end user past the first page is found by typing.
  const users = usePagedList<{ id: string; email: string; name?: string; groups: string[] }>(
    usersPath,
    { search: typed },
  );
  // The person chosen stays in the list when a search no longer finds them.
  const [picked, setPicked] = useState<{
    id: string;
    email: string;
    name?: string;
    groups: string[];
  }>();
  const endUserGroups = useLoad<{ items: GroupChoice[] }>(groupsPaths?.endUsers ?? null);
  const memberGroups = useLoad<{ items: GroupChoice[] }>(groupsPaths?.members ?? null);
  // Groups are narrowed a moment after the last key, as the people are: a list that changed with
  // each key would have the field put back what is typed.
  const [found, setFound] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setFound(typed.trim().toLowerCase()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  // One list until the people change: a new one each time would have the field reset what is typed.
  const options = useMemo(() => {
    return [
      ...[
        ...(picked && !(users.items ?? []).some((user) => user.id === picked.id) ? [picked] : []),
        ...(users.items ?? []),
      ].map((user) => ({
        value: `user:${user.id}`,
        label: personLabel(user),
        hint: user.email,
      })),
      ...fuzzy
        .rank(
          found,
          [
            ...(endUserGroups.data?.items ?? []).map((one) => ({
              ...one,
              hint: "Group of end users",
            })),
            ...(memberGroups.data?.items ?? []).map((one) => ({
              ...one,
              hint: "Group of members",
            })),
          ],
          ["name"],
        )
        .map((one) => ({ value: `group:${one.id}`, label: one.name, hint: one.hint })),
    ];
  }, [picked, users.items, endUserGroups.data, memberGroups.data, found]);
  const chosen = value
    ? "as" in value
      ? `user:${value.as}`
      : `group:${value.asGroup}`
    : undefined;
  if (users.error && !users.items) return <ErrorState error={users.error} onRetry={users.reload} />;
  return (
    <ComboboxField
      label={label}
      labelHidden={labelHidden}
      options={options}
      value={chosen}
      placeholder={groupsPaths ? "Search people or choose a group" : "Search by email"}
      {...(hint ? { hint } : {})}
      status={
        users.hasMore && !typed
          ? "Type to find others: the list shows the first of them."
          : undefined
      }
      empty={
        users.loading || users.hasMore
          ? "Loading…"
          : typed
            ? "No end user or group matches that."
            : "This tenant has no end users yet."
      }
      onChange={(next) => {
        if (!next) return onChange(undefined);
        const option = options.find((one) => one.value === next);
        if (next.startsWith("user:")) {
          const id = next.slice(5);
          setPicked((users.items ?? []).find((user) => user.id === id) ?? picked);
          onChange({ as: id, label: option?.label ?? id });
        } else {
          onChange({ asGroup: next.slice(6), label: option?.label ?? next.slice(6) });
        }
      }}
      onSearch={setTyped}
    />
  );
}

/** Shows which rows of a table one end user, or someone in a group, would be given, to check a policy before trusting it. */
export function SeeItAs({
  root,
  table,
  usersPath,
  groupsPaths,
  columns,
}: {
  root: string;
  table: string;
  /** The tenant's end users, a page at a time and searched on the server. */
  usersPath: string;
  /** The table's columns, so a value is shown as its type shows it. */
  columns?: {
    name: string;
    type: string;
    references?: string | null;
    values?: { value: string; label?: string }[];
  }[];
  /** The tenant's lists of groups, of end users and of members: the ones the person may read are offered. */
  groupsPaths?: { endUsers: string; members: string };
}) {
  const typeOf = (name: string) => columns?.find((column) => column.name === name)?.type ?? "text";
  // A reference reads as the row it points to, and an enum by its label, as the grid shows them.
  const expand = (columns ?? [])
    .filter((column) => column.type === "reference" && column.references)
    .slice(0, 5)
    .map((column) => column.name);
  // One person or one group at a time.
  const [who, setWho] = useState<SeenAs>();
  const group = who && "asGroup" in who ? who.asGroup : undefined;
  const seen = who ? ("as" in who ? `as=${who.as}` : `asGroup=${who.asGroup}`) : undefined;
  const rows = useLoad<{
    items: Record<string, unknown>[];
    expanded?: Record<string, Record<string, unknown>>;
  }>(
    seen
      ? `${root}/rows/${table}?limit=20&${seen}${expand.length > 0 ? `&expand=${expand.join(",")}` : ""}`
      : null,
  );
  const shownAs = (name: string, value: unknown) => {
    const column = columns?.find((one) => one.name === name);
    const named = rows.data?.expanded?.[name]?.[String(value)];
    if (column?.type === "reference" && named !== null && named !== undefined) return String(named);
    const label = column?.values?.find((one) => one.value === value)?.label;
    return label ?? showValue(typeOf(name), value);
  };
  const total = useLoad<{ items: { values: { count?: number } }[] }>(
    group ? `${root}/aggregate/${table}?asGroup=${group}` : null,
  );
  const shown = rows.data?.items ?? [];
  const names = Object.keys(shown[0] ?? {}).filter(
    (name) => !["id", "created_at", "updated_at"].includes(name),
  );
  const counted = total.data?.items[0]?.values.count;
  return (
    <div className="flex max-w-3xl flex-col gap-2">
      <div className="min-w-0 max-w-sm">
        <SeeAsField
          label="See it as"
          usersPath={usersPath}
          groupsPaths={groupsPaths}
          value={who}
          onChange={setWho}
          hint="The rows this person, or someone in this group who owns no row, would be given, by what is saved now."
        />
      </div>
      {group && typeof counted === "number" ? (
        <p className="m-0 text-body-sm text-ink-muted">
          Someone in this group would see {count(counted)} {counted === 1 ? "row" : "rows"} in all.
          {shown.length === 20 && counted > 20 ? " The first 20 are listed." : ""}
        </p>
      ) : null}
      {rows.error ? <ErrorState error={rows.error} onRetry={rows.reload} /> : null}
      {seen && rows.data ? (
        shown.length === 0 ? (
          <p className="m-0 text-ink-muted">
            {group ? "Someone in this group would see no rows." : "This person would see no rows."}
          </p>
        ) : (
          <DataTable<(typeof shown)[number]>
            variant="static"
            framed
            density="compact"
            label={group ? "Rows this group would see" : "Rows this person would see"}
            rows={shown}
            rowKey={(row) => String(row.id)}
            empty={null}
            columns={names.map((name) => ({
              header: name,
              truncate: true,
              cell: (row) => shownAs(name, row[name]),
            }))}
            footer={
              // For a group the count above says it, with the same words once.
              shown.length === 20 && !(group && typeof counted === "number") ? (
                <p className="m-0 text-meta text-ink-muted">The first 20 rows.</p>
              ) : null
            }
          />
        )
      ) : null}
    </div>
  );
}
