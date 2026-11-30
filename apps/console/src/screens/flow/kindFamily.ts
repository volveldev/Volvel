import type { FlowNode } from "@volvel/manifest";
import {
  Braces,
  ClipboardCheck,
  GitBranch,
  Hourglass,
  type LucideIcon,
  Merge,
  OctagonX,
  Repeat,
  Reply,
  SlidersHorizontal,
  Workflow,
  Zap,
} from "lucide-react";

/*
 * The colour of each kind of step, one table shared by the canvas, the step's drawer, the
 * data chips, the add-step picker and the minimap. It has no imports of the editor's, so any of
 * them can read it; `stepKinds.ts` gives it out with the kinds themselves.
 */

/**
 * The colour families of the kinds of step, as the design draws them: starts green,
 * scripts blue, logic violet, waiting amber, another flow or an answer indigo, a failure red.
 * The colours are the kit's `--vx-kind-<family>` tokens.
 */
export const KIND_FAMILIES = ["start", "script", "logic", "wait", "flow", "fail"] as const;
export type KindFamily = (typeof KIND_FAMILIES)[number];

/** Which family each type of step is in: the one place that decides a kind's colour. */
export const FAMILY_OF_TYPE: Record<FlowNode["type"], KindFamily> = {
  trigger: "start",
  script: "script",
  branch: "logic",
  join: "logic",
  foreach: "logic",
  set: "logic",
  approval: "wait",
  delay: "wait",
  subflow: "flow",
  respond: "flow",
  fail: "fail",
};

/** The family of a type of step, or undefined for one not known (drawn neutral). */
export function kindFamily(type: string | undefined): KindFamily | undefined {
  return type === undefined ? undefined : (FAMILY_OF_TYPE as Record<string, KindFamily>)[type];
}

/**
 * The family of where a data chip's value comes from: `trigger` is the start's, a step's name is
 * its kind's (`typeOf` gives a step's type by name). Anything else (`item`, a set value) is
 * neutral.
 */
export function chipFamily(
  root: string,
  typeOf: (step: string) => string | undefined,
): KindFamily | undefined {
  return root === "trigger" ? "start" : kindFamily(typeOf(root));
}

/**
 * What marks an element as a step of a kind, for the quiet-at-rest colour: spread it on the
 * element that is hovered or focused (a node's card, a drawer, a row, a chip). Inside it,
 * `text-kind`, `bg-kind` and `bg-kind-soft` are neutral at rest and the family's while the
 * pointer is on it, while it or its parent has the keyboard's focus, and while `lit` (the chosen
 * step) or inside something lit. Use `KIND_MOTION` beside them.
 */
export function kindScope(
  family: KindFamily | undefined,
  lit = false,
): { "data-vx-kind"?: KindFamily; "data-vx-lit"?: "" } {
  return {
    ...(family ? { "data-vx-kind": family } : {}),
    ...(lit ? { "data-vx-lit": "" as const } : {}),
  };
}
/** Marks everything inside as lit: the chosen step's drawer. */
export const LIT = { "data-vx-lit": "" } as const;

/** The colour change uses the kit's motion (POLISH-008), and none under reduced motion. */
export const KIND_MOTION = "transition-colors motion-fast";

/** A family's ink as a class, always coloured: the add-step picker. */
export const KIND_INK: Record<KindFamily, string> = {
  start: "text-kind-start",
  script: "text-kind-script",
  logic: "text-kind-logic",
  wait: "text-kind-wait",
  flow: "text-kind-flow",
  fail: "text-kind-fail",
};
/** A family's soft fill as a class, always coloured. */
export const KIND_SOFT: Record<KindFamily, string> = {
  start: "bg-kind-start-soft",
  script: "bg-kind-script-soft",
  logic: "bg-kind-logic-soft",
  wait: "bg-kind-wait-soft",
  flow: "bg-kind-flow-soft",
  fail: "bg-kind-fail-soft",
};
/** A family's colours as CSS values, for what is painted from a style (the minimap). */
export function kindColor(family: KindFamily): { ink: string; soft: string } {
  return { ink: `var(--vx-kind-${family})`, soft: `var(--vx-kind-${family}-soft)` };
}

/** What each kind of step is drawn with: the canvas's cards, the step's drawer and its sentence. */
export const KIND_ICONS: Record<string, LucideIcon> = {
  trigger: Zap,
  script: Braces,
  set: SlidersHorizontal,
  branch: GitBranch,
  foreach: Repeat,
  join: Merge,
  delay: Hourglass,
  approval: ClipboardCheck,
  subflow: Workflow,
  respond: Reply,
  fail: OctagonX,
};
