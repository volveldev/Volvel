import {
  beautifyExpression,
  type CheckOptions,
  type ScopeKind,
  type ScopeType,
} from "@volvel/manifest";
import * as fuzzy from "@volvel/markup/fuzzy";
import { Dialog } from "@volvel/ui";
import { ChevronRight } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { CelSource } from "../editor/celCompletion.ts";
import { BeautifyButton, beautifyRefusal } from "../kit/Beautify.tsx";
import { describeType, sampleText, valueAtPath } from "../kit/celScope.ts";
import { CelEditor, type CelEditorHandle } from "./CelEditor.tsx";
import { type Answer, Preview } from "./CelPreview.tsx";

/** What one name in "Data you can use here" is. */
interface Entry {
  /** The path as the editor writes it: `quote.amount`. */
  path: string;
  name: string;
  type: ScopeType;
  optional: boolean;
  description?: string | undefined;
  /** The names under it, when it is an object or a list of objects. */
  children: () => Entry[];
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function entriesOf(type: ScopeType, parent: string, parentOptional: boolean): Entry[] {
  const object = type.kind === "list" ? undefined : type.kind === "object" ? type : undefined;
  if (!object) return [];
  return Object.entries(object.fields).map(([name, field]) => {
    const dot = field.optional && !parentOptional ? ".?" : ".";
    const path = PLAIN_NAME.test(name) ? `${parent}${dot}${name}` : `${parent}['${name}']`;
    return {
      path,
      name,
      type: field.type,
      optional: field.optional,
      description: field.description,
      children: () => entriesOf(field.type, path, parentOptional || field.optional),
    };
  });
}

/** The roots of the scope as entries. `steps` is the long way of writing what the short names already give. */
export function dataEntries(source: CelSource): Entry[] {
  return Object.entries(source.scope.roots)
    .filter(([name]) => name !== "steps")
    .map(([name, root]) => ({
      path: name,
      name,
      type: root.type,
      optional: root.presence === "maybe",
      children: () => entriesOf(root.type, name, root.presence === "maybe"),
    }));
}

/** Every entry whose path has the words in it, to a few levels down, for the search box. */
function search(entries: Entry[], words: string, depth = 0): Entry[] {
  const found: Entry[] = [];
  for (const one of entries) {
    if (fuzzy.matches(words, one.path)) found.push(one);
    if (depth < 3) found.push(...search(one.children(), words, depth + 1));
  }
  return found;
}

function Row({
  entry,
  source,
  depth,
  onPick,
  flat,
}: {
  entry: Entry;
  source: CelSource;
  depth: number;
  onPick: (path: string) => void;
  flat?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const children = useMemo(() => (expanded ? entry.children() : []), [expanded, entry]);
  const expandable = !flat && (entry.type.kind === "object" || entry.type.kind === "list");
  const found = valueAtPath(entry.path, source.samples);
  // An object's values are under it, one by one.
  const sample = typeof found === "object" && found !== null ? undefined : found;
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-start" style={{ paddingLeft: depth * 12 }}>
        {expandable && entry.children().length > 0 ? (
          <button
            type="button"
            aria-label={`${expanded ? "Hide" : "Show"} what is in ${entry.path}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="border border-line-control flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover"
          >
            <ChevronRight
              size={14}
              aria-hidden
              className={
                expanded
                  ? "rotate-90 transition-transform motion-base"
                  : "transition-transform motion-base"
              }
            />
          </button>
        ) : (
          <span className="size-8 shrink-0" aria-hidden />
        )}
        <button /* button-look: a row of a list of choices */
          type="button"
          onClick={() => onPick(entry.path)}
          title={entry.description}
          className="flex min-w-0 flex-1 flex-col items-start rounded-control px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-2">
            <span className="break-all font-mono text-code-sm text-ink">
              {flat ? entry.path : entry.name}
            </span>
            <span className="text-meta text-ink-muted">
              {describeType(entry.type).replace(/ \(.*\)$/, "")}
              {entry.optional ? ", optional" : ""}
            </span>
          </span>
          {sample !== undefined ? (
            <span className="max-w-full break-all font-mono text-meta text-ink-subtle">
              {sampleText(sample, 90)}
            </span>
          ) : null}
        </button>
      </div>
      {expanded && children.length > 0 ? (
        <ul className="m-0 list-none p-0">
          {children.map((one) => (
            <Row key={one.path} entry={one} source={source} depth={depth + 1} onPick={onPick} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * "Open editor": the expression at full size, with what the step can use on one side (each name
 * with its type and a sample; a click writes its path at the cursor) and what the expression
 * gives with the test run's data under it. Changes save as they are typed; Esc closes.
 */
export function CelOpenEditor({
  label,
  name,
  value,
  onChange,
  source,
  expect,
  check,
  answer,
  open,
  onClose,
  onClosed,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  source: CelSource;
  expect: ScopeKind | undefined;
  check: CheckOptions | undefined;
  items?: string | undefined;
  answer: Answer | undefined;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}) {
  const handle = useRef<CelEditorHandle | null>(null);
  const [words, setWords] = useState("");
  const entries = useMemo(() => dataEntries(source), [source]);
  const wanted = words.trim().toLowerCase();
  const shown = wanted ? search(entries, wanted) : entries;
  const from = source.samples?.from;
  const refusal = useMemo(
    () => beautifyRefusal(value, beautifyExpression(value), "expression"),
    [value],
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      onClosed={onClosed}
      title={label}
      description="Write the expression, or click a name to put it in."
      size="table"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <div className="flex shrink-0 items-center justify-end gap-2">
            <BeautifyButton refusal={refusal} onBeautify={() => handle.current?.beautify()} />
          </div>
          <div className="min-h-48 flex-1">
            <CelEditor
              big
              value={value}
              onChange={onChange}
              label={label}
              name={`${name}-large`}
              source={source}
              check={check}
              handle={handle}
            />
          </div>
          <section
            aria-label="What it gives"
            className="flex min-w-0 shrink-0 flex-col gap-1 rounded-control border border-line bg-raised p-3"
          >
            <h3 className="m-0 text-body-sm font-medium">With the test run's data, this gives</h3>
            {from ? null : (
              <p className="m-0 text-meta text-ink-subtle">
                Types only, no sample yet: run a test, or keep a sample of the start, to see values.
              </p>
            )}
            <Preview answer={answer} condition={expect === "bool"} empty={value.trim() === ""} />
            {answer && "value" in answer && expect ? (
              <p className="m-0 text-meta text-ink-muted">
                {matches(answer.value, expect)
                  ? `That is what this field needs: ${expectWords(expect)}.`
                  : `This field needs ${expectWords(expect)}.`}
              </p>
            ) : null}
          </section>
        </div>
        <section
          aria-label="Data you can use here"
          className="flex min-h-0 w-full shrink-0 flex-col gap-2 md:w-80"
        >
          <h3 className="m-0 text-body-sm font-medium">Data you can use here</h3>
          <input
            type="search"
            aria-label="Search the data"
            placeholder="Search"
            value={words}
            onChange={(event) => setWords(event.currentTarget.value)}
            className="h-9 w-full rounded-control border border-line-control bg-field px-3 text-body-sm text-ink outline-none focus:border-action focus-visible:ring-2 focus-visible:ring-ring"
          />
          {from ? <p className="m-0 text-meta text-ink-subtle">Values from {from}.</p> : null}
          <ul className="m-0 min-h-0 max-h-64 flex-1 list-none overflow-y-auto p-0 md:max-h-none">
            {shown.length === 0 ? (
              <li className="px-2 py-1 text-body-sm text-ink-muted">Nothing matches "{words}".</li>
            ) : (
              shown.map((one) => (
                <Row
                  key={one.path}
                  entry={one}
                  source={source}
                  depth={0}
                  flat={wanted !== ""}
                  onPick={(path) => handle.current?.insert(path)}
                />
              ))
            )}
          </ul>
        </section>
      </div>
    </Dialog>
  );
}

const EXPECT_WORDS: Record<string, string> = {
  bool: "true or false",
  list: "a list",
  string: "text",
  double: "a number",
  timestamp: "a date and time",
  object: "an object",
  any: "any value",
};
const expectWords = (kind: ScopeKind) => EXPECT_WORDS[kind] ?? kind;

function matches(value: unknown, kind: ScopeKind): boolean {
  switch (kind) {
    case "bool":
      return typeof value === "boolean";
    case "list":
      return Array.isArray(value);
    case "string":
    case "timestamp":
      return typeof value === "string";
    case "double":
      return typeof value === "number";
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return true;
  }
}
