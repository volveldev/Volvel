/**
 * The summary sentence at the top of a step's drawer (board 8, rule 2): what the step runs, what
 * it takes, what it gives and where it goes, written from its settings. One pure function for
 * every kind, so that the sentence changes as the settings do and each kind's words are tested.
 *
 * A sentence is a list of parts. Text is text; an expression is drawn as the same chips its field
 * draws; a step is a step's chip; a name (a script, a flow, a field) is set in code.
 */

import { caseParts } from "../CaseSentence.ts";

export type SentencePart =
  | { text: string }
  /** An expression, drawn as the chips its field shows at rest. */
  | { expr: string }
  /** A step of the flow. */
  | { step: string }
  /** A name in code: a script, a flow, an event, a field. */
  | { code: string }
  /** What is not set yet, said in red where it would go: "no script yet" (board 10). */
  | { gap: string };

export interface SentenceContext {
  /** The steps the step's next leads to. */
  next: readonly string[];
  /** The names of what the step gives, where its output is typed as an object. */
  gives?: readonly string[] | undefined;
  /** A branch's ways out: the steps each case (`case:<name>`) leads to. */
  ways?: ((handle: string) => readonly string[]) | undefined;
  /** How many connections come into the step: a join with fewer than two says so. */
  arrivals?: number | undefined;
}

import { timeWords } from "../scheduleWords.ts";

type Settings = Record<string, unknown> & { type: string };

const t = (text: string): SentencePart => ({ text });
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** "a, b and c", with each item its own parts. */
export function listed(items: SentencePart[][], last = "and"): SentencePart[] {
  const out: SentencePart[] = [];
  items.forEach((item, at) => {
    if (at > 0) out.push(t(at === items.length - 1 ? ` ${last} ` : ", "));
    out.push(...item);
  });
  return out;
}

const WAIT_UNITS: [number, string][] = [
  [86400, "day"],
  [3600, "hour"],
  [60, "minute"],
  [1, "second"],
];

/** A number of seconds in the largest unit it divides into: "3 days", "90 seconds". */
export function durationWords(seconds: number): string {
  for (const [size, unit] of WAIT_UNITS) {
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return `${seconds} seconds`;
}

const START_WORDS: Record<string, string> = {
  manual: "Starts when someone presses Start, or when an agent, the API or another flow starts it",
  schedule: "Starts the flow on a schedule",
  webhook: "Starts the flow when a request comes to its address",
  form: "Starts the flow when its form is sent",
};

/** What the step does, before where it goes. */
function body(id: string, node: Settings, context: SentenceContext): SentencePart[] {
  const { gives, ways } = context;
  const givesFields = (): SentencePart[] =>
    gives && gives.length > 0
      ? [t(" Gives "), ...listed(gives.map((name) => [{ code: name }])), t(".")]
      : [];
  switch (node.type) {
    case "trigger": {
      const trigger = (node.trigger ?? {}) as Record<string, unknown>;
      const type = String(trigger.type ?? "manual");
      if (type === "event") {
        const event = str(trigger.event);
        const filter = str(trigger.filter);
        return event
          ? [
              t("Starts the flow when "),
              { code: event },
              t(" is published"),
              ...(filter ? [t(" and "), { expr: filter }, t(" holds")] : []),
              t("."),
            ]
          : [t("Starts the flow when an event, not chosen yet, is published.")];
      }
      if (type === "schedule") {
        const cron = str(trigger.cron);
        const words = cron ? timeWords(cron) : undefined;
        const zone = str(trigger.timezone);
        // "America/Denver" is "Denver time"; a zone of no city is said as it is.
        const city = zone?.includes("/") ? zone.split("/").pop()?.replace(/_/g, " ") : zone;
        if (words) return [t(`Starts ${words}, ${city ?? "UTC"} time.`)];
        return cron
          ? [t("Starts the flow on the schedule "), { code: cron }, t(".")]
          : [t(`${START_WORDS.schedule}.`)];
      }
      if (type === "manual") {
        const input = trigger.input as { properties?: Record<string, unknown> } | undefined;
        const count = Object.keys(input?.properties ?? {}).length;
        return [
          t(
            `${START_WORDS.manual}.${count > 0 ? ` Asks for ${count} field${count === 1 ? "" : "s"}.` : ""}`,
          ),
        ];
      }
      return [t(`${START_WORDS[type] ?? "Starts the flow"}.`)];
    }
    case "script": {
      const script = str(node.script);
      if (!script) return [t("Runs "), { gap: "no script yet" }, t(".")];
      const input = str(node.input);
      const inputs = Object.values((node.inputs as Record<string, string> | undefined) ?? {})
        .map(str)
        .filter((one): one is string => one !== undefined);
      return [
        t("Runs "),
        { code: script },
        ...(input
          ? [t(" with "), { expr: input }]
          : inputs.length > 0
            ? [t(" with "), ...listed(inputs.map((one) => [{ expr: one }]))]
            : []),
        t("."),
        ...givesFields(),
      ];
    }
    case "foreach": {
      const script = str(node.script);
      const flow = str(node.flow);
      const flowFrom = str(node.flowFrom);
      const items = str(node.items);
      const atOnce = typeof node.concurrency === "number" ? node.concurrency : 1;
      return [
        t("Runs "),
        ...(script
          ? [{ code: script }]
          : flow
            ? [t("the flow "), { code: flow }]
            : flowFrom
              ? [t("the flow "), { expr: flowFrom }]
              : node.flow !== undefined || node.flowFrom !== undefined
                ? [{ gap: "no flow yet" }]
                : [{ gap: "no script yet" }]),
        t(" once for each item of "),
        ...(items ? [{ expr: items }] : [{ gap: "a list not chosen yet" }]),
        t(atOnce > 1 ? `, ${atOnce} at a time.` : ", one at a time."),
        t(" Gives a list of what each run gave."),
      ];
    }
    case "subflow": {
      const flow = str(node.flow);
      const flowFrom = str(node.flowFrom);
      const input = str(node.input);
      if (!flow && !flowFrom) return [t("Runs no flow yet.")];
      return [
        t("Runs the flow "),
        flow ? { code: flow } : { expr: flowFrom as string },
        ...(input ? [t(" with "), { expr: input }] : []),
        t(" and waits for it to end."),
        ...givesFields(),
      ];
    }
    case "set": {
      const names = Object.keys((node.values as Record<string, string> | undefined) ?? {});
      return names.length === 0
        ? [t("Sets no values yet.")]
        : [t("Sets "), ...listed(names.map((name) => [{ code: name }])), t(".")];
    }
    case "branch": {
      const cases = ((node.cases as { name: string; when?: string }[] | undefined) ?? []).filter(
        (one) => one.name,
      );
      const to = (handle: string): SentencePart[] => {
        const steps = ways?.(handle) ?? [];
        return steps.length === 0
          ? [t("to the end of the flow")]
          : [t("to "), ...listed(steps.map((step) => [{ step }]))];
      };
      if (cases.length === 0)
        return [t("Has no cases yet, so every run goes "), ...to("case:otherwise"), t(".")];
      const out: SentencePart[] = [t("Goes ")];
      cases.forEach((one, at) => {
        if (at > 0) out.push(t(", "));
        const said = caseParts(one.when ?? "");
        out.push(
          ...to(`case:${one.name}`),
          ...(said.length > 0
            ? [t(" when "), ...said]
            : [t(" when "), { code: one.name }, t(" holds, not written yet")]),
        );
      });
      return [...out, t(", otherwise "), ...to("case:otherwise"), t(".")];
    }
    case "join":
      return [
        t("Waits for every path into it, then goes on with what each gave."),
        ...(context.arrivals === undefined || context.arrivals >= 2
          ? []
          : [
              t(" "),
              {
                gap: context.arrivals === 1 ? "Only one path comes in." : "No path comes in yet.",
              },
            ]),
      ];
    case "delay": {
      const until = str(node.until);
      if (until) return [t("Waits until "), { expr: until }, t(".")];
      if (typeof node.seconds === "number" && node.seconds > 0)
        return [t(`Waits ${durationWords(node.seconds)}.`)];
      return [t("Waits for a time not set yet.")];
    }
    case "approval": {
      const title = str(node.title);
      const approvers =
        (node.approvers as { groups?: string[]; roles?: string[] } | undefined) ?? {};
      const who = [...(approvers.groups ?? []), ...(approvers.roles ?? [])];
      return [
        t("Asks "),
        ...(who.length > 0
          ? listed(
              who.map((one) => [{ code: one }]),
              "or",
            )
          : [t("anyone who may decide approvals")]),
        t(" to decide"),
        ...(title ? [t(` on “${title}”`)] : []),
        t("."),
      ];
    }
    case "respond": {
      const status = typeof node.status === "number" ? node.status : 200;
      const answer = str(node.body);
      return [
        t(`Answers the request with ${status}`),
        ...(answer ? [t(" and "), { expr: answer }] : []),
        t("."),
      ];
    }
    case "fail": {
      const message = str(node.message);
      return message
        ? [t("Ends the run as failed, with "), { expr: message }, t(".")]
        : [t("Ends the run as failed.")];
    }
    default:
      return [t(`${id} is a step of a kind this console does not know.`)];
  }
}

/** Where it goes on: only the next port, as the cases are said by the step's own words. */
function then(node: Settings, next: readonly string[]): SentencePart[] {
  if (node.type === "fail") return [];
  // A branch says its ways out in its own words, and a join says that it goes on.
  if (node.type === "branch" || node.type === "approval" || node.type === "join") return [];
  if (next.length === 0) return [t(" Then the flow ends.")];
  return [
    t(" Then goes to "),
    ...listed(
      next.map((step) => [{ step }]),
      "and",
    ),
    t("."),
  ];
}

/** The sentence for a step: what it does, what it gives, then where it goes. */
export function stepSentence(id: string, node: Settings, context: SentenceContext): SentencePart[] {
  return merge([...body(id, node, context), ...then(node, context.next)]);
}

/** Neighbouring text parts joined, so the sentence reads (and is tested) as plain text. */
function merge(parts: SentencePart[]): SentencePart[] {
  const out: SentencePart[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if ("text" in part && last && "text" in last) last.text += part.text;
    else out.push("text" in part ? { text: part.text } : part);
  }
  return out;
}

/** The sentence as plain text, chips written as they read: for tests and for a screen reader. */
export function sentenceText(parts: readonly SentencePart[]): string {
  return parts
    .map((part) =>
      "text" in part
        ? part.text
        : "expr" in part
          ? part.expr
          : "step" in part
            ? part.step
            : "gap" in part
              ? part.gap
              : part.code,
    )
    .join("");
}
