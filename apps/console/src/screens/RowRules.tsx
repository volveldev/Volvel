import { Button, ComboboxField, SelectField, showValue, TextField } from "@volvel/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, useLoad } from "../api.ts";
import { AttributeNameField, attributeReach, useAttributeNames } from "../kit/attributeNames.tsx";
import { DataTable } from "../kit/DataTable.tsx";
import { count } from "../kit/format.ts";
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

/** A field of a rule: wide enough for its longest choice, sharing what room the row has. */
const FIELD = "min-w-[14.5rem] flex-1";
/** What a rule lets a person do: its longest choice is shorter. */
const MAY = "min-w-[11rem] flex-1 sm:max-w-[16rem]";

/** The kinds of column each kind of rule compares, as the server allows them. */
const COMPARES: Record<Exclude<Kind, "everyone">, string[]> = {
  // What can hold a person's or a group's ID or name.
  principal: ["uuid", "text"],
  // A group's key may be one of an enum's values: an enum is held as text.
  groups: ["uuid", "text", "enum"],
  attribute: ["uuid", "text", "integer", "enum"],
};

interface RuleColumn {
  name: string;
  type: string;
  /** For a reference: the table it points to. */
  references?: string | null;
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

/**
 * Chooses who sees and changes a table's rows: everyone with access, each
 * person their own, or rules that compare a column with the person. Nothing
 * is saved until Save is pressed, so a half-written rule never applies.
 */
export function RowRulesEditor({
  policy,
  columns,
  root,
  onSave,
  onChange,
  readsOnly = false,
  readOnly = false,
}: {
  policy: Policy;
  /** The table's active columns. */
  columns: RuleColumn[];
  /** The workspace's address, to read the columns of the tables its references point to. */
  root?: string;
  /** Saves the rules by themselves, with a button of their own. */
  onSave?: (policy: Policy) => Promise<unknown>;
  /**
   * Told each change instead, for an editor that saves the rules with the rest of what it edits
   * (a model's draft): there is no button of its own. Told nothing while a rule is half-written.
   */
  onChange?: (policy: Policy) => void;
  /** Rules only let people read: a derived table's rows are written by its model alone. */
  readsOnly?: boolean;
  readOnly?: boolean;
}) {
  const [mode, setMode] = useState(policy.type);
  const [owner, setOwner] = useState(policy.type === "owner" ? policy.column : "");
  const [rules, setRules] = useState<Rule[]>(
    policy.type === "rules" ? policy.rules : [{ allow: "read", when: { everyone: true } }],
  );
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const identifying = columns.filter((column) => COMPARES.principal.includes(column.type));
  // The attribute names people carry, read only once a rule matches an attribute.
  const matchesAttribute = mode === "rules" && rules.some((rule) => "equals" in rule.when);
  const namesPath = root ? `${root}/attribute-names` : null;
  const names = {
    path: namesPath,
    ...useAttributeNames(matchesAttribute ? namesPath : null),
  };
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
   * The columns a kind of rule can compare: the row's own, then, under each reference, the
   * columns of the row it points to, then, under each reference of that row, the columns of the
   * row that one points to. A column a rule names that is not offered is kept, so the select
   * shows what is saved.
   */
  const options = (kind: Exclude<Kind, "everyone">, current: string) => {
    const fits = (column: RuleColumn) => COMPARES[kind].includes(column.type);
    const own = columns.filter(fits).map((column) => ({ value: column.name, label: column.name }));
    const read = (table: string) => {
      const found = referenced.tables[table];
      return !found || found === "failed" ? [] : found;
    };
    const through = columns
      .filter((column) => column.type === "reference" && column.references)
      .flatMap((column) => {
        const target = column.references as string;
        const once = read(target)
          .filter(fits)
          .map((one) => ({
            value: `${column.name}.${one.name}`,
            label: `${column.name}.${one.name}`,
            group: `Through ${column.name}, a row of ${target}`,
          }));
        const twice = read(target)
          .filter((one) => one.type === "reference" && one.references)
          .flatMap((one) =>
            read(one.references as string)
              .filter(fits)
              .map((last) => ({
                value: `${column.name}.${one.name}.${last.name}`,
                label: `${column.name}.${one.name}.${last.name}`,
                group: `Through ${column.name}, then its ${one.name}, a row of ${one.references}`,
              })),
          );
        return [...once, ...twice];
      });
    const all = [...own, ...through];
    return current && !all.some((one) => one.value === current)
      ? [{ value: current, label: current }, ...all]
      : all;
  };
  const unread = Object.entries(referenced.tables)
    .filter(([, found]) => found === "failed")
    .map(([name]) => name);
  const columnHint = referenced.loading
    ? "Loading the columns of the tables its references point to…"
    : unread.length > 0
      ? `The columns of ${unread.join(", ")} could not be read, so none of them is offered.`
      : columns.some((column) => column.type === "reference")
        ? "A column under a reference is read from the row it points to."
        : undefined;
  const edit = (index: number, next: Rule) => {
    setRules((before) => before.map((rule, each) => (each === index ? next : rule)));
    setSaved(false);
  };
  const first = identifying[0]?.name ?? "";

  const wanted: Policy | undefined =
    mode === "open"
      ? { type: "open" }
      : mode === "owner"
        ? owner
          ? { type: "owner", column: owner }
          : undefined
        : rules.length > 0 &&
            rules.every(
              (rule) =>
                "everyone" in rule.when ||
                (rule.when.column !== "" &&
                  (!("equals" in rule.when) || rule.when.equals.attribute !== "")),
            )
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

  return (
    <fieldset
      disabled={readOnly}
      className="m-0 flex min-w-0 max-w-4xl flex-col gap-3 border-0 p-0"
    >
      <div className="max-w-sm">
        <SelectField
          name="mode"
          label="Who sees rows"
          value={mode}
          options={[
            { value: "open", label: "Everyone with access sees every row" },
            { value: "owner", label: "Each person sees their own rows" },
            { value: "rules", label: "Rules decide" },
          ]}
          onChange={(value) => {
            setMode(value as Policy["type"]);
            setSaved(false);
          }}
        />
      </div>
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
              setSaved(false);
            }}
          />
        </div>
      ) : null}
      {mode === "rules" ? (
        <>
          <p className="m-0 text-ink-muted">
            {readsOnly
              ? "A person sees a row when any rule lets them. Nobody changes the rows but the model."
              : 'A person sees a row when any rule lets them, and changes it when a rule that says "read and change" does.'}{" "}
            People who hold the "all rows" permission see every row.
            {columnHint ? ` ${columnHint}` : ""}
          </p>
          {rules.map((rule, index) => {
            const kind = kindOf(rule.when);
            const column = "column" in rule.when ? rule.when.column : "";
            const reach =
              "equals" in rule.when && names.path
                ? attributeReach(names, rule.when.equals.attribute)
                : undefined;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a rule has no identity but its place while it is being written
              <fieldset key={index} className="m-0 rounded-control border border-line p-3">
                <legend className="px-1 text-meta text-ink-muted">{ruleText(rule)}</legend>
                {/* Each field keeps room for its words, and the row wraps where they do not fit side by side. */}
                <div className="flex flex-wrap items-end gap-2">
                  <div className={FIELD}>
                    <SelectField
                      name={`who-${index}`}
                      label="Who"
                      value={kind}
                      options={[
                        { value: "everyone", label: "Everyone with access" },
                        { value: "principal", label: "The person named in a column" },
                        { value: "groups", label: "A group named in a column" },
                        { value: "attribute", label: "People with a matching attribute" },
                      ]}
                      onChange={(value) =>
                        edit(index, {
                          allow: rule.allow,
                          when:
                            value === "everyone"
                              ? { everyone: true }
                              : value === "principal"
                                ? { column: column || first, is: "principal" }
                                : value === "groups"
                                  ? { column: column || first, in: "groups" }
                                  : { column: column || first, equals: { attribute: "" } },
                        })
                      }
                    />
                  </div>
                  {kind === "everyone" ? null : (
                    <div className={FIELD}>
                      <SelectField
                        name={`column-${index}`}
                        label="Column"
                        value={column}
                        options={[{ value: "", label: "Choose" }, ...options(kind, column)]}
                        onChange={(value) =>
                          edit(index, {
                            ...rule,
                            when: { ...rule.when, column: value } as Condition,
                          })
                        }
                      />
                    </div>
                  )}
                  {"equals" in rule.when ? (
                    <div className={FIELD}>
                      {names.path ? (
                        <AttributeNameField
                          path={names.path}
                          id={`attribute-${index}`}
                          label="Attribute"
                          value={rule.when.equals.attribute}
                          onChange={(attribute) =>
                            edit(index, { ...rule, when: { column, equals: { attribute } } })
                          }
                        />
                      ) : (
                        <TextField
                          name={`attribute-${index}`}
                          label="Attribute"
                          value={rule.when.equals.attribute}
                          placeholder="customer_id"
                          onChange={(attribute) =>
                            edit(index, { ...rule, when: { column, equals: { attribute } } })
                          }
                        />
                      )}
                    </div>
                  ) : null}
                  {readsOnly ? null : (
                    <div className={MAY}>
                      <SelectField
                        name={`allow-${index}`}
                        label="May"
                        value={rule.allow === "read" ? "read" : "all"}
                        options={[
                          { value: "read", label: "Read" },
                          { value: "all", label: "Read and change" },
                        ]}
                        onChange={(value) =>
                          edit(index, { ...rule, allow: value as Rule["allow"] })
                        }
                      />
                    </div>
                  )}
                  <Button
                    variant="quiet"
                    aria-label={`Remove rule ${index + 1}`}
                    disabled={rules.length === 1}
                    onClick={() => {
                      setRules((before) => before.filter((_, each) => each !== index));
                      setSaved(false);
                    }}
                  >
                    Remove
                  </Button>
                </div>
                {reach ? (
                  // Under the row, not the field: the fields beside it keep their line.
                  <p
                    className={`mt-2 mb-0 text-body-sm ${reach.tone === "warn" ? "text-attention" : "text-ink-muted"}`}
                  >
                    {reach.text}
                  </p>
                ) : null}
              </fieldset>
            );
          })}
          <div>
            <Button
              size="small"
              onClick={() => {
                setRules((before) => [
                  ...before,
                  { allow: "read", when: { column: first, in: "groups" } },
                ]);
                setSaved(false);
              }}
            >
              Add a rule
            </Button>
          </div>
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

interface GroupChoice {
  id: string;
  name: string;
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
  const [typed, setTyped] = useState("");
  // The server searches, so an end user past the first page is found by typing.
  const users = usePagedList<{ id: string; email: string; groups: string[] }>(usersPath, {
    search: typed,
  });
  // The person chosen stays in the list when a search no longer finds them.
  const [picked, setPicked] = useState<{ id: string; email: string; groups: string[] }>();
  // One list until the people change: a new one each time would have the field reset what is typed.
  const options = useMemo(
    () =>
      [
        ...(picked && !(users.items ?? []).some((user) => user.id === picked.id) ? [picked] : []),
        ...(users.items ?? []),
      ].map((user) => ({
        value: user.id,
        label: user.email,
        ...(user.groups.length > 0 ? { hint: `In ${user.groups.join(", ")}` } : {}),
      })),
    [picked, users.items],
  );
  const typeOf = (name: string) => columns?.find((column) => column.name === name)?.type ?? "text";
  // A reference reads as the row it points to, and an enum by its label, as the grid shows them.
  const expand = (columns ?? [])
    .filter((column) => column.type === "reference" && column.references)
    .slice(0, 5)
    .map((column) => column.name);
  const endUserGroups = useLoad<{ items: GroupChoice[] }>(groupsPaths?.endUsers ?? null);
  const memberGroups = useLoad<{ items: GroupChoice[] }>(groupsPaths?.members ?? null);
  // One person or one group at a time: choosing one lets go of the other.
  const [as, setAs] = useState<string>();
  const [group, setGroup] = useState<string>();
  const seen = as ? `as=${as}` : group ? `asGroup=${group}` : undefined;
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
  const groups = [
    ...(endUserGroups.data?.items ?? []).map((one) => ({
      value: one.id,
      label: one.name,
      hint: "Group of end users",
    })),
    ...(memberGroups.data?.items ?? []).map((one) => ({
      value: one.id,
      label: one.name,
      hint: "Group of members",
    })),
  ];
  const shown = rows.data?.items ?? [];
  const names = Object.keys(shown[0] ?? {}).filter(
    (name) => !["id", "created_at", "updated_at"].includes(name),
  );
  const counted = total.data?.items[0]?.values.count;
  return (
    <div className="flex max-w-3xl flex-col gap-2">
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 max-w-sm flex-1">
          <ComboboxField
            label="See it as"
            options={options}
            value={as}
            placeholder="Search by email"
            hint={
              users.hasMore && !typed
                ? "Type to find others: the list shows the first of them."
                : "The rows this person would be given, by what is saved now."
            }
            empty={
              users.loading || users.hasMore
                ? "Loading…"
                : typed
                  ? "No end user matches that."
                  : "This tenant has no end users yet."
            }
            onChange={(next) => {
              setAs(next);
              setPicked((users.items ?? []).find((user) => user.id === next) ?? picked);
              if (next) setGroup(undefined);
            }}
            onSearch={setTyped}
          />
        </div>
        {groupsPaths ? (
          <div className="min-w-0 max-w-sm flex-1">
            <ComboboxField
              label="See it as a group"
              options={groups}
              value={group}
              placeholder="Choose a group"
              empty={
                endUserGroups.data || memberGroups.data
                  ? "No group to choose."
                  : (endUserGroups.error ?? memberGroups.error)
                    ? "The groups could not be read. Asking for access to read groups lets you check one here."
                    : "Loading…"
              }
              hint="Someone in this group who owns no row, by what is saved now."
              onChange={(next) => {
                setGroup(next);
                if (next) setAs(undefined);
              }}
            />
          </div>
        ) : null}
      </div>
      {group && typeof counted === "number" ? (
        <p className="m-0 text-body-sm text-ink-muted">
          Someone in this group would see {count(counted)} {counted === 1 ? "row" : "rows"} in all.
          {shown.length === 20 && counted > 20 ? " The first 20 are listed." : ""}
        </p>
      ) : null}
      {users.error ? <ErrorState error={users.error} onRetry={users.reload} /> : null}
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
