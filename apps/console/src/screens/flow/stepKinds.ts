import {
  ClipboardCheck,
  ClipboardList,
  Clock,
  GitBranch,
  Globe,
  Hand,
  Hourglass,
  type LucideIcon,
  Merge,
  OctagonX,
  Repeat,
  Reply,
  Braces as SetValues,
  Workflow,
  Zap,
} from "lucide-react";
import type { GraphNode } from "../../flowCanvas.ts";
import { newForm } from "../FlowSteps.tsx";
import { type KindFamily, kindFamily } from "./kindFamily.ts";

/** A step as the flow's manifest holds it. */
export type StepMade = GraphNode & Record<string, unknown>;

/**
 * The groups of the add-step picker, in the order it shows them (board 6). "Built in" holds the
 * steps Volvel comes with (HTTP request, Send email, the tables, events), listed in full.
 */
export const PICKER_GROUPS = ["Your scripts", "Built in", "Flow", "Logic", "Starts"] as const;
export type PickerGroup = (typeof PICKER_GROUPS)[number];

export * from "./kindFamily.ts";

/** The family of a kind the picker offers: the one of the step it makes. */
export const familyOfKind = (kind: Pick<StepKind, "make">): KindFamily | undefined =>
  kindFamily(String(kind.make().type));

/** A kind of step that can be put on the canvas, apart from a script. */
export interface StepKind {
  group: Exclude<PickerGroup, "Your scripts" | "Built in">;
  label: string;
  hint: string;
  /** What its name starts from; the flow makes it free. */
  base: string;
  icon: LucideIcon;
  make: () => StepMade;
}

/**
 * The kinds of step, one table: the add-step picker draws its Flow, Logic and Starts groups from
 * it, in this order, and anything else that offers "add a step" reads it too.
 */
export const STEP_KINDS: StepKind[] = [
  {
    group: "Flow",
    label: "Approval",
    hint: "Waits for someone to decide",
    base: "approve",
    icon: ClipboardCheck,
    make: () => ({ type: "approval", title: "Approve" }),
  },
  {
    group: "Flow",
    label: "Run a flow",
    hint: "Waits for another flow",
    base: "subflow",
    icon: Workflow,
    make: () => ({ type: "subflow", flow: "" }),
  },
  {
    group: "Flow",
    label: "Wait",
    hint: "For a time, or until a date",
    base: "wait",
    icon: Hourglass,
    make: () => ({ type: "delay", seconds: 60 }),
  },
  {
    group: "Flow",
    label: "Answer the request",
    hint: "Replies to the webhook",
    base: "answer",
    icon: Reply,
    make: () => ({ type: "respond", body: "{'ok': true}" }),
  },
  {
    group: "Logic",
    label: "Branch",
    hint: "Goes one way or another",
    base: "branch",
    icon: GitBranch,
    make: () => ({ type: "branch", cases: [{ name: "yes", when: "true" }] }),
  },
  {
    group: "Logic",
    label: "For each",
    hint: "Repeats for every item in a list",
    base: "each",
    icon: Repeat,
    make: () => ({ type: "foreach", items: "trigger.items" }),
  },
  {
    group: "Logic",
    label: "Set values",
    hint: "Works values out and names them",
    base: "set",
    icon: SetValues,
    make: () => ({ type: "set", values: { value: "trigger" } }),
  },
  {
    group: "Logic",
    label: "Join",
    hint: "Waits for every path into it",
    base: "join",
    icon: Merge,
    make: () => ({ type: "join" }),
  },
  {
    group: "Logic",
    label: "Fail",
    hint: "Ends the flow as failed",
    base: "fail",
    icon: OctagonX,
    make: () => ({ type: "fail", message: "'Stopped'" }),
  },
  {
    group: "Starts",
    label: "On an event",
    hint: "When an event is published",
    base: "on_event",
    icon: Zap,
    make: () => ({ type: "trigger", trigger: { type: "event", event: "" } }),
  },
  {
    group: "Starts",
    label: "On a schedule",
    hint: "Every day at 8:00, and so on",
    base: "schedule",
    icon: Clock,
    make: () => ({ type: "trigger", trigger: { type: "schedule", cron: "0 8 * * *" } }),
  },
  {
    group: "Starts",
    label: "On a webhook",
    hint: "When its address is called",
    base: "webhook",
    icon: Globe,
    make: () => ({ type: "trigger", trigger: { type: "webhook" } }),
  },
  {
    group: "Starts",
    label: "By hand",
    hint: "Someone starts it, or another flow does",
    base: "start",
    icon: Hand,
    make: () => ({ type: "trigger", trigger: { type: "manual" } }),
  },
  {
    group: "Starts",
    label: "On a form",
    hint: "When someone fills in a page Volvel serves",
    base: "form",
    icon: ClipboardList,
    make: () => ({ type: "trigger", trigger: newForm() }),
  },
];
