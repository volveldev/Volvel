import {
  checkFlow,
  FLOW_STEPS,
  FORM_RESERVED_NAMES,
  type FlowBody as ManifestFlow,
  stepOutputSchema,
} from "@volvel/manifest";
import {
  Appear,
  Button,
  ComboboxField,
  ContextMenu,
  type MenuItem,
  MoveButtons,
  Notice,
  type Option,
  Popover,
  TextField,
  useFlip,
  useKeys,
} from "@volvel/ui";
import {
  addEdge,
  Background,
  type Connection,
  Controls,
  type Edge,
  ReactFlow,
  type ReactFlowInstance,
  useEdgesState,
  useNodesState,
  type Viewport,
} from "@xyflow/react";
import { contextFromContracts } from "../kit/celScope.ts";
import { ago } from "../kit/format.ts";
import { useGroupKeys } from "../kit/inspector/groupChoices.tsx";
import { glide } from "../kit/motion.ts";
import { takeOverNotice } from "../kit/ownership.ts";
import "@xyflow/react/dist/style.css";
import { Ellipsis, Play, Plus, Redo2, TriangleAlert, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ApiError, api, useLoad } from "../api.ts";
import { ask, failureText, notify, takenText } from "../ask.tsx";
import {
  autoLayout,
  directionOf,
  type FlowDirection,
  firstOf,
  fitAcross,
  type GraphEdge,
  type GraphNode,
  NEW_FLOW_DIRECTION,
  OTHERWISE,
  portsOf,
  TOUCH_ZOOM,
} from "../flowCanvas.ts";
import {
  type Clip,
  type ClipStep,
  copySteps,
  pasteSteps,
  readClipReport,
} from "../flowClipboard.ts";
import { freeStepName, renameInNode, stepNameProblem } from "../flowRename.ts";
import { BottomSheet, type SheetSize } from "../kit/BottomSheet.tsx";
import { useCan, useMay } from "../kit/Can.tsx";
import { DeployMenu } from "../kit/DeployMenu.tsx";
import { DraftClash } from "../kit/DraftClash.tsx";
import { putDraft } from "../kit/draftApi.ts";
import { useDraftSave } from "../kit/draftSave.ts";
import { useFlowContracts } from "../kit/flowContracts.ts";
import { type RefusalItem, refusedCount, splitRefusal } from "../kit/flowRefusal.ts";
import { useHistory } from "../kit/history.ts";
import { formatCombo, isTyping, keysOf, useShortcut } from "../kit/keys.ts";
import { Loading } from "../kit/LoadState.tsx";
import { useWide } from "../kit/layout.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { inWords } from "../kit/refusalWords.ts";
import { retryAfter } from "../kit/retry.ts";
import { SplitPane } from "../kit/SplitPane.tsx";
import { StatePill, stateLabel } from "../kit/status.tsx";
import { navigate, useNavigationGuard, useUrlParam } from "../router.tsx";
import { useLook } from "../theme.ts";
import { CaseRunNote, CaseSentenceEditor } from "./CaseSentenceEditor.tsx";
import { CelField, ExpressionPreview } from "./CelField.tsx";
import {
  APPROVAL_FAILS_NOTE,
  ApprovalInput,
  ApprovalOutcomesNote,
  ApprovalWho,
  describeOutcome,
  detailProblems,
  MAX_TITLE,
} from "./FlowApproval.tsx";
import {
  CANVAS_COLORS,
  CanvasDirection,
  type CanvasNode,
  cardName,
  EdgeActions,
  edgeTypes,
  KeyConnect,
  NodeLooks,
  NodeProblems,
  NodeRuns,
  NodeUnreached,
  nodeTypes,
  subtitleOf,
} from "./FlowCanvasParts.tsx";
import {
  ConnectionsBody,
  InspectorHeader,
  problemCount,
  RunsNote,
  StepSections,
  ThisFlow,
} from "./FlowInspector.tsx";
import { FlowScopeContext, useFlowScopeSource } from "./FlowScope.tsx";
import { StartPanel } from "./FlowStart.tsx";
import { AnswerInput, AnswerRunsNote } from "./FlowStepAnswer.tsx";
import { FailInput } from "./FlowStepFail.tsx";
import { MAX_TAGS, ReachesFields, type StartSettings } from "./FlowStepFields.tsx";
import {
  ForeachFailsWords,
  ForeachGivesWords,
  ForeachInput,
  ForeachRuns,
  MAX_AT_ONCE,
  runsWhat,
} from "./FlowStepForeach.tsx";
import { JoinArrivals } from "./FlowStepJoin.tsx";
import {
  ChildInput,
  childFlowProblems,
  GivesNote,
  SubflowRuns,
  useChildFlow,
} from "./FlowStepRunFlow.tsx";
import { SetValues } from "./FlowStepSet.tsx";
import {
  missingInputs,
  type PickableNode,
  type Picked,
  ScriptInputs,
  updateGrants,
} from "./FlowSteps.tsx";
import { WaitInput } from "./FlowStepWait.tsx";
import { useFlowRunLive } from "./Flows.tsx";
import { FlowTestPanel, took } from "./FlowTestPanel.tsx";
import { drawnEdges, lookOf, toCanvasEdge, toFlowEdge } from "./flow/canvasEdges.ts";
import {
  type Connecting,
  connectingWords,
  connectKey,
  portWords,
  startConnecting,
  stepToward,
  wayOf,
} from "./flow/canvasKeys.ts";
import { FlowMiniMap, MiniMapToggle, miniMapClass, useMiniMapShown } from "./flow/FlowMiniMap.tsx";
import { LIT } from "./flow/kindFamily.ts";
import { makeScriptDraft } from "./flow/newScript.ts";
import { RunBanner } from "./flow/RunBanner.tsx";
import { mergeProblems, refusalProblems, settleKinds } from "./flow/refusalProblems.ts";
import { readRun } from "./flow/runState.ts";
import { StepOptionsRow, scriptLimitsOf } from "./flow/StepOptions.tsx";
import { type Place, type ScriptEntry, StepPicker } from "./flow/StepPicker.tsx";
import { StepRun } from "./flow/StepRun.tsx";
import { type FlowSample, sameValue, sampleOf, useFlowSamples } from "./flow/samples.ts";
import type { StepOptionsSettings } from "./flow/stepOptionsWords.ts";
import { ResourceIdentity } from "./ResourceIdentity.tsx";
import { FLOW_STARTERS } from "./starters.ts";

/** A node as the flow's manifest holds it. */
type FlowNode = GraphNode & Record<string, unknown>;
interface FlowBody {
  description?: string;
  direction?: FlowDirection;
  nodes: Record<string, FlowNode>;
  edges: GraphEdge[];
  layout?: Record<string, { x: number; y: number }>;
}

const NODE_ID = /^[a-z][a-z0-9_]*$/;
const PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

/** The name a script's step starts with: its last word, in what a step's name may hold. */
export function stepNameFor(path: string): string {
  const name = (path.split("/").at(-1) ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const base = /^[a-z]/.test(name) ? name.slice(0, 55) : `step_${name}`.slice(0, 55);
  // A script called `list` is a step named `list_step`: an expression keeps `list`.
  return freeStepName(base, new Set());
}

/** What the flow kind's schema allows in a step's text. */
const MAX_EXPRESSION = 2000; // said as "2,000" in the problem below
const MAX_APPROVAL_TITLE = MAX_TITLE;
const MAX_CASES = 20;
export const MAX_DESCRIPTION = 500;

/**
 * What a script step becomes when it runs another script: the fields the new script
 * has keep what was written, and what the old script's picks handed over is taken back
 * while the new script's picks hand over theirs. A grant written by hand stays.
 */
export function changedScript(
  node: FlowNode,
  script: string,
  specs: ReadonlyMap<string, PickableNode>,
): Partial<FlowNode> {
  const before = specs.get(String(node.script));
  const after = specs.get(script);
  const inputs = node.inputs as Record<string, string> | undefined;
  if (node.input !== undefined || !inputs) return { script };
  const known = after ? Object.keys(after.input.properties ?? {}) : undefined;
  const kept = Object.fromEntries(
    Object.entries(inputs).filter(([name]) => known === undefined || known.includes(name)),
  );
  let grants = node.with;
  if (before) grants = updateGrants(before, grants, inputs, {});
  if (after) grants = updateGrants(after, grants, {}, kept);
  return { script, inputs: kept, with: grants };
}

/** The ports of a step for connections leaving it, from the canvas's port model. */
const outputs = (node: FlowNode) => portsOf(node);

/** The whole flow in view, but never smaller than text can be read at: a long flow is panned, not shrunk. */
// Padding is a share of the canvas (xyflow 13 reads a bare number as pixels): 10% is what 0.25 was.
export const FIT = { maxZoom: 1, minZoom: 0.7, padding: "10%" } as const;
/** How long steps take to glide to their places after a tidy: `motion-slow` (tokens.css). */
const TIDY_MS = 240;
/**
 * Whether a flow of this size fits a canvas of that size whole, at a zoom text can be read at.
 * It is the arithmetic of `fitView` with `FIT`'s padding (a share of the canvas on each side).
 */
export function fitsWhole(
  flow: { width: number; height: number },
  canvas: { width: number; height: number },
): boolean {
  if (flow.width <= 0 || flow.height <= 0 || canvas.width <= 0 || canvas.height <= 0) return true;
  const share = 1 + 2 * 0.1;
  return (
    Math.min(canvas.width / (flow.width * share), canvas.height / (flow.height * share)) >=
    FIT.minZoom
  );
}
/**
 * The step a flow reads from: the one with nothing leading to it that is furthest left, then
 * highest, or, drawn top to bottom, highest, then furthest left.
 */
export const firstStepOf = (
  steps: { id: string; position: { x: number; y: number } }[],
  edges: { target: string }[],
  direction?: FlowDirection,
): string | undefined => firstOf(steps, edges, direction);
/** "1 step", "3 steps". */
const plural = (count: number) => `${count} step${count === 1 ? "" : "s"}`;

/** Where a flow's canvas was left, for this browser tab's session. */
function viewportOf(path: string | undefined): Viewport | undefined {
  if (!path) return undefined;
  try {
    const kept = JSON.parse(sessionStorage.getItem(`vx-viewport:${path}`) ?? "null");
    return kept && Number.isFinite(kept.x) && Number.isFinite(kept.y) && Number.isFinite(kept.zoom)
      ? kept
      : undefined;
  } catch {
    return undefined;
  }
}
/** How far apart two steps one after the other are placed, and how near is too near, by direction. */
const SPACING = {
  vertical: { along: 150, nearAlong: 100, nearAcross: 240, step: 272 },
  horizontal: { along: 280, nearAlong: 200, nearAcross: 90, step: 120 },
} as const;

type Placed = { id: string; position: { x: number; y: number } };
const alongOf = (point: { x: number; y: number }, direction: FlowDirection) =>
  direction === "vertical" ? point.y : point.x;
const acrossOf = (point: { x: number; y: number }, direction: FlowDirection) =>
  direction === "vertical" ? point.x : point.y;
const pointAt = (along: number, across: number, direction: FlowDirection) =>
  direction === "vertical" ? { x: across, y: along } : { x: along, y: across };

/** Moves `position` across the flow until no step in `others` is too near it. */
function clearOf(
  position: { x: number; y: number },
  others: Placed[],
  direction: FlowDirection,
): { x: number; y: number } {
  const space = SPACING[direction];
  let across = acrossOf(position, direction);
  const along = alongOf(position, direction);
  while (
    others.some(
      (node) =>
        Math.abs(alongOf(node.position, direction) - along) < space.nearAlong &&
        Math.abs(acrossOf(node.position, direction) - across) < space.nearAcross,
    )
  ) {
    across += space.step;
  }
  return pointAt(along, across, direction);
}

/** Where a connection goes on from a step just made: its first way on, if it has one. */
const onwardOf = (made?: FlowNode): string | undefined =>
  made ? outputs(made).find((output) => output.id !== "error")?.id : "next";

/**
 * Where a new step goes, and the edges once it is in: after the step `after`,
 * below it when the flow is drawn top to bottom and to its right otherwise, clear
 * of any other, joined to it and taking over where it went next. With nothing to
 * follow, past everything, unjoined.
 */
export function insertAfter(
  nodes: Placed[],
  edges: Edge[],
  after: string | undefined,
  id: string,
  /** The new step, which says where a connection onward leaves it. */
  made?: FlowNode,
  direction: FlowDirection = "horizontal",
): { position: { x: number; y: number }; edges: Edge[] } {
  const space = SPACING[direction];
  const from = nodes.find((node) => node.id === after);
  const last = nodes.reduce<Placed | undefined>(
    (furthest, node) =>
      !furthest || alongOf(node.position, direction) > alongOf(furthest.position, direction)
        ? node
        : furthest,
    undefined,
  );
  const position = clearOf(
    from
      ? pointAt(
          alongOf(from.position, direction) + space.along,
          acrossOf(from.position, direction),
          direction,
        )
      : pointAt(
          (last ? alongOf(last.position, direction) : -space.along) + space.along,
          last ? acrossOf(last.position, direction) : 0,
          direction,
        ),
    nodes,
    direction,
  );
  if (!from) return { position, edges };
  const onward = (edge: Edge) =>
    edge.source === from.id && (edge.sourceHandle ?? "next") === "next";
  // Where the new step goes on: its "next", the first case of a branch, or nowhere (a fail step).
  const leaves = onwardOf(made);
  const handed = (edge: Edge): Edge[] => {
    if (!onward(edge)) return [edge];
    if (!leaves) return [];
    const label = leaves.startsWith("case:") ? { label: leaves.slice(5) } : {};
    return [{ ...edge, id: `${id}->${edge.target}`, source: id, sourceHandle: leaves, ...label }];
  };
  return {
    position,
    edges: [
      ...edges.flatMap(handed),
      { id: `${from.id}->${id}`, source: from.id, target: id, sourceHandle: "next" },
    ],
  };
}

/**
 * A new step put on a connection: the connection now ends at it, and a new one leaves it for
 * where the old one went, by its first way on. The step goes between the two ends along the
 * flow; where they are too near for it, everything from the old end on is moved along to make
 * room, so no step lies on another.
 */
export function insertBetween(
  nodes: Placed[],
  edges: Edge[],
  edgeId: string,
  id: string,
  made: FlowNode,
  direction: FlowDirection = "horizontal",
):
  | {
      position: { x: number; y: number };
      edges: Edge[];
      moved: Record<string, { x: number; y: number }>;
    }
  | undefined {
  const edge = edges.find((one) => one.id === edgeId);
  const from = nodes.find((node) => node.id === edge?.source);
  const to = nodes.find((node) => node.id === edge?.target);
  if (!edge || !from || !to) return undefined;
  const space = SPACING[direction];
  const along = alongOf(from.position, direction) + space.along;
  // Everything that follows the old end, itself included, moves along by what is missing.
  const shift = Math.max(0, along + space.along - alongOf(to.position, direction));
  const after = new Set<string>();
  if (shift > 0) {
    const queue = [to.id];
    while (queue.length > 0) {
      const next = queue.pop() as string;
      if (after.has(next) || next === from.id) continue;
      after.add(next);
      for (const onward of edges) if (onward.source === next) queue.push(onward.target);
    }
  }
  const moved = Object.fromEntries(
    nodes
      .filter((node) => after.has(node.id))
      .map((node) => [
        node.id,
        pointAt(
          alongOf(node.position, direction) + shift,
          acrossOf(node.position, direction),
          direction,
        ),
      ]),
  );
  const across = Math.round(
    (acrossOf(from.position, direction) + acrossOf(to.position, direction)) / 2,
  );
  const position = clearOf(
    pointAt(along, across, direction),
    nodes
      .filter((node) => node.id !== from.id)
      .map((node) => ({ id: node.id, position: moved[node.id] ?? node.position })),
    direction,
  );
  const leaves = onwardOf(made);
  const label = leaves?.startsWith("case:") ? { label: leaves.slice(5) } : {};
  return {
    position,
    moved,
    edges: [
      ...edges.map((one) => (one.id === edge.id ? { ...one, target: id } : one)),
      ...(leaves
        ? [{ id: `${id}->${to.id}`, source: id, target: to.id, sourceHandle: leaves, ...label }]
        : []),
    ],
  };
}

/**
 * The edges that still lead somewhere after a branch's cases changed: a case that
 * was renamed keeps its connection under the new name, and a case that is gone
 * takes its connection with it.
 */
export function followCases(
  edges: Edge[],
  branch: string,
  cases: { name: string }[],
  renamed?: { from: string; to: string },
): Edge[] {
  const named = new Set([...cases.map((one) => one.name), OTHERWISE]);
  return edges.flatMap((edge) => {
    if (edge.source !== branch || !edge.sourceHandle?.startsWith("case:")) return [edge];
    const was = edge.sourceHandle.slice(5);
    const now = renamed && was === renamed.from ? renamed.to : was;
    if (!named.has(now)) return [];
    return now === was ? [edge] : [{ ...edge, sourceHandle: `case:${now}`, label: now }];
  });
}

/** Whether a step is a start with an address of its own, and no key to keep it by yet. */
export const keepsAddress = (node: FlowNode): boolean => {
  if (node.type !== "trigger" || node.key) return false;
  const type = (node.trigger as { type?: string } | undefined)?.type;
  return type === "webhook" || type === "form";
};

/** The ids that were added from the palette, with a step's new name added when it is renamed. */
export const carryName = (ids: ReadonlySet<string>, from: string, to: string): Set<string> =>
  new Set(ids.has(from) ? [...ids, to] : ids);

/** One thing wrong with a flow: what, and which step and field it is in, to go to it. */
export interface Problem {
  message: string;
  node?: string;
  /** The inspector field it is about: `script`, `title`, `inputs/<name>`… */
  field?: string;
  /** A flow other than this one that a refusal named: it is said, with a link to it. */
  flow?: string;
}

/**
 * What the build and a deploy check about a flow's graph that the editor's own list did not
 * name, in words. A step the editor already names is left to it, so one fault is said once.
 */
export function manifestProblems(
  nodes: Record<string, FlowNode>,
  edges: GraphEdge[],
  named: Problem[],
): Problem[] {
  let issues: { path: string; message: string }[];
  try {
    issues = checkFlow({ nodes, edges } as unknown as ManifestFlow);
  } catch {
    return [];
  }
  const seen = new Set(named.map((one) => one.node).filter(Boolean));
  const out: Problem[] = [];
  for (const issue of issues) {
    const node = /^\/body\/nodes\/([^/]+)/.exec(issue.path)?.[1];
    if (node && seen.has(node)) continue;
    // A fault of the flow as a whole is said once, and only when nothing else is.
    if (!node && named.length > 0) continue;
    out.push({ message: inWords(`${issue.path} ${issue.message}`), ...(node ? { node } : {}) });
  }
  return out;
}

/** The expressions a step holds, to measure against the longest the kind takes. */
function expressionsOf(node: FlowNode): string[] {
  const out: string[] = [];
  for (const key of ["items", "input", "flowFrom", "message", "detail", "with"]) {
    const value = (node as Record<string, unknown>)[key];
    if (typeof value === "string") out.push(value);
  }
  for (const key of ["values", "inputs", "headers"]) {
    const map = (node as Record<string, unknown>)[key];
    if (map && typeof map === "object")
      for (const value of Object.values(map)) if (typeof value === "string") out.push(value);
  }
  for (const one of (node as { cases?: { when?: unknown }[] }).cases ?? [])
    if (typeof one.when === "string") out.push(one.when);
  return out;
}

/** What is wrong with a flow that can be seen without asking the server, as words. */
export const problemsOf = (...args: Parameters<typeof problemsAt>): string[] =>
  problemsAt(...args).map((one) => one.message);

/** What is wrong with a flow that can be seen without asking the server, each with its place. */
export function problemsAt(
  nodes: Record<string, FlowNode>,
  edges: GraphEdge[],
  /** The scripts that are nodes with a form of their own, by path. */
  specs: ReadonlyMap<string, PickableNode> = new Map(),
  /** The keys of the tenant's groups of members, once read: an approval's group is checked against them. */
  groups?: ReadonlySet<string>,
  /** The workspace's flows by path, once read: a step's flow is checked to be one that can be started. */
  flows?: ReadonlyMap<string, { starts: string[] }>,
): Problem[] {
  const problems: Problem[] = [];
  const ids = Object.keys(nodes);
  const answers = ids.some((id) => nodes[id]?.type === "respond");
  if (!ids.some((id) => nodes[id]?.type === "trigger"))
    problems.push({ message: "Add a way for the flow to start." });
  const reached = new Set(edges.map((edge) => edge.to));
  for (const edge of edges) {
    const from = nodes[edge.from];
    if (!from) continue;
    if (from.type === "fail") {
      problems.push({
        message: `${edge.from} ends the flow, so nothing can follow it.`,
        node: edge.from,
      });
    } else if (from.type === "branch") {
      const cases = ((from.cases as { name: string }[] | undefined) ?? []).map((one) => one.name);
      if (edge.output === undefined && !edge.error) {
        problems.push({
          message: `A connection leaves ${edge.from} to ${edge.to} without saying which case it follows.`,
          node: edge.from,
        });
      } else if (
        edge.output !== undefined &&
        edge.output !== OTHERWISE &&
        !cases.includes(edge.output)
      ) {
        problems.push({
          message: `${edge.from} has no case "${edge.output}", and a connection leaves by it to ${edge.to}.`,
          node: edge.from,
        });
      }
    }
  }
  for (const id of ids) {
    const node = nodes[id] as FlowNode;
    if (node.type === "branch") {
      const names = ((node.cases as { name: string }[] | undefined) ?? []).map((one) => one.name);
      if (new Set(names).size !== names.length || names.includes(OTHERWISE)) {
        problems.push({
          message: `${id} needs a different name for each case, and "${OTHERWISE}" is taken.`,
          node: id,
          field: "cases",
        });
      }
    }
    if (node.type !== "trigger" && !reached.has(id))
      problems.push({ message: `Nothing leads to ${id}.`, node: id });
    if (node.type === "script" && !node.script)
      problems.push({ message: `${id} has no script chosen.`, node: id, field: "script" });
    const spec = node.type === "script" ? specs.get(String(node.script)) : undefined;
    for (const missing of spec ? missingInputs(spec, node) : []) {
      problems.push({ message: `${id} needs: ${missing}.`, node: id, field: "inputs" });
    }
    if (node.type === "trigger") {
      const trigger = node.trigger as {
        type: string;
        respond?: string;
        title?: string;
        verify?: { header?: string; secret?: string; signed?: string; timestampHeader?: string };
        tags?: string[];
        fields?: { name: string; label: string; type: string; options?: string[] }[];
      };
      if (trigger.type === "webhook" && trigger.respond === "flow" && !answers) {
        problems.push({
          message: `${id} waits for the flow to answer. Add an Answer step.`,
          node: id,
        });
      }
      if (trigger.type === "webhook" && trigger.verify && !trigger.verify.secret) {
        problems.push({
          message: `${id} checks a signature and has no secret chosen.`,
          node: id,
          field: "secret",
        });
      }
      if (
        trigger.type === "webhook" &&
        trigger.verify?.signed?.includes("{timestamp}") &&
        !trigger.verify.timestampHeader
      ) {
        problems.push({
          message: `${id} signs the timestamp and names no header it is sent in.`,
          node: id,
          field: "verify-timestamp-header",
        });
      }
      if ((trigger.tags ?? []).length > MAX_TAGS) {
        problems.push({
          message: `${id} gives more than ${MAX_TAGS} tags.`,
          node: id,
          field: "tags",
        });
      }
      if (trigger.type === "form") {
        if (!trigger.title)
          problems.push({ message: `${id} needs a title for its form.`, node: id, field: "title" });
        const names = (trigger.fields ?? []).map((field) => field.name);
        if (new Set(names).size !== names.length || names.some((name) => !NODE_ID.test(name))) {
          problems.push({
            message: `${id} needs a different name for each question, in lowercase letters.`,
            node: id,
            field: "fields",
          });
        }
        for (const field of trigger.fields ?? []) {
          if (FORM_RESERVED_NAMES.includes(field.name))
            problems.push({
              message: `${id} has a question called "${field.name}", which is kept for the form itself. Choose another name.`,
              node: id,
              field: "fields",
            });
          if (!field.label)
            problems.push({
              message: `${id} has a question with no text.`,
              node: id,
              field: "fields",
            });
          if (field.type === "select" && (field.options ?? []).length === 0) {
            problems.push({
              message: `${id} has a list with nothing in it: ${field.label}.`,
              node: id,
              field: "fields",
            });
          }
        }
      }
    }
    if (
      node.type === "foreach" &&
      typeof node.concurrency === "number" &&
      (node.concurrency < 1 || node.concurrency > MAX_AT_ONCE)
    ) {
      problems.push({
        message: `${id} runs ${node.concurrency} at once: choose from 1 to ${MAX_AT_ONCE}.`,
        node: id,
        field: "concurrency",
      });
    }
    for (const [field, seconds] of [
      ["seconds", node.type === "delay" ? node.seconds : undefined],
      ["timeout", node.type === "approval" ? node.timeoutSeconds : undefined],
    ] as const) {
      if (typeof seconds === "number" && seconds > 2592000) {
        problems.push({
          message: `${id} waits longer than the most allowed, 30 days.`,
          node: id,
          field,
        });
      }
    }
    if (node.type === "subflow" && node.flowFrom === undefined && !node.flow) {
      problems.push({ message: `${id} has no flow chosen.`, node: id, field: "flow" });
    }
    for (const found of childFlowProblems(id, node, flows)) problems.push({ ...found, node: id });
    if (node.type === "delay" && typeof node.until === "string" && node.until.trim() === "")
      problems.push({
        message: `${id} needs a date and time to wait until.`,
        node: id,
        field: "until",
      });
    if ((node.type === "subflow" || node.type === "foreach") && node.flowFrom !== undefined) {
      if (!node.flowFrom)
        problems.push({
          message: `${id} needs an expression that gives the flow to start.`,
          node: id,
          field: "flowFrom",
        });
      if (((node.allow as string[] | undefined) ?? []).length === 0) {
        problems.push({
          message: `${id} needs at least one flow it may start.`,
          node: id,
          field: "allow",
        });
      }
    }
    // A field a step needs, left empty: the draft keeps it, and it is said here, and at deploy.
    const empty = (value: unknown) => typeof value !== "string" || value.trim() === "";
    if (node.type === "approval" && groups) {
      for (const group of (node.approvers as { groups?: string[] } | undefined)?.groups ?? []) {
        if (!groups.has(group)) {
          problems.push({
            message: `${id} asks the group ${group}, which this tenant does not have. Choose another group, or ask a tenant admin to make it.`,
            node: id,
            field: "approvers",
          });
        }
      }
    }
    if (node.type === "approval") {
      for (const found of detailProblems(id, node))
        problems.push({ ...found, node: id, field: "detail" });
    }
    if (node.type === "approval" && empty(node.title))
      problems.push({ message: `${id} needs a title for the approval.`, node: id, field: "title" });
    if (
      node.type === "approval" &&
      typeof node.title === "string" &&
      node.title.length > MAX_APPROVAL_TITLE
    )
      problems.push({
        message: `${id} has a title of more than ${MAX_APPROVAL_TITLE} letters. Make it shorter.`,
        node: id,
        field: "title",
      });
    if (node.type === "branch" && ((node.cases as unknown[] | undefined) ?? []).length > MAX_CASES)
      problems.push({
        message: `${id} has more than ${MAX_CASES} cases. Join some, or split it in two.`,
        node: id,
        field: "cases",
      });
    const tooLong = expressionsOf(node).some((text) => text.length > MAX_EXPRESSION);
    if (tooLong)
      problems.push({
        message: `${id} has an expression longer than 2,000 letters. Move part of it to a Set step.`,
        node: id,
      });
    if (node.type === "fail" && empty(node.message))
      problems.push({ message: `${id} needs a message to fail with.`, node: id, field: "message" });
    if (
      node.type === "branch" &&
      ((node.cases as { when?: unknown }[] | undefined) ?? []).some((one) => empty(one.when))
    )
      problems.push({
        message: `${id} has a case with no condition.`,
        node: id,
        field: `when-${((node.cases as { when?: unknown }[]) ?? []).findIndex((one) => empty(one.when))}`,
      });
    if (
      node.type === "set" &&
      Object.values((node.values as Record<string, unknown> | undefined) ?? {}).some(empty)
    )
      problems.push({
        message: `${id} has a value with no expression.`,
        node: id,
        field: "values",
      });
    if (node.type === "foreach" && empty(node.items))
      problems.push({
        message: `${id} needs an expression that gives the items to go through.`,
        node: id,
        field: "items",
      });
    if (node.type === "foreach" && !node.script && !node.flow && node.flowFrom === undefined)
      problems.push({
        message: `${id} needs a script or a flow to run for each item.`,
        node: id,
        field: "script",
      });
    if (
      node.type === "trigger" &&
      (node.trigger as { type: string; event?: string }).type === "event" &&
      !(node.trigger as { event?: string }).event
    ) {
      problems.push({ message: `${id} has no event chosen.`, node: id, field: "event" });
    }
    const eventFilter =
      node.type === "trigger" && (node.trigger as { type: string }).type === "event"
        ? (node.trigger as { filter?: string }).filter
        : undefined;
    // An event start has no `trigger` to read: its filter is over `event`.
    if (eventFilter && /(^|[^\w.])trigger\s*[.[]/.test(eventFilter)) {
      problems.push({
        message: `${id}'s filter reads trigger, which an event start does not have. Read the event instead: event.payload or event.name.`,
        node: id,
        field: "filter",
      });
    }
  }
  return problems;
}

/** Pastes the steps in the clipboard's text, and says what could not be pasted and why. */
function pasteText(text: string, paste: (clip: Clip) => void) {
  const { clip, skipped, nothing } = readClipReport(text);
  const said = skipped.map((one) => `${one.id}: ${one.why}.`).join(" ");
  if (!clip) {
    notify.error(said ? `${nothing} ${said}` : (nothing ?? "Nothing was pasted."));
    return;
  }
  paste(clip);
  if (skipped.length > 0) {
    notify.error(
      `${skipped.length === 1 ? "1 step was" : `${skipped.length} steps were`} not pasted. ${said}`,
    );
  }
}

/** A flow drawn on a canvas. Saving makes a draft, deployed from the Releases screen. */
/** No node is unreached when no run is shown. */
const NO_NODES: ReadonlySet<string> = new Set();

export function FlowEditor({
  root,
  link,
  path: opened,
}: {
  root: string;
  link: string;
  /** The flow to open, or nothing for a new one. */
  path: string | undefined;
}) {
  const [path, setPath] = useState(opened ?? "");
  const [description, setDescription] = useState("");
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  // Which way the flow is drawn: saved with it, and undone with it.
  const [direction, setDirection] = useState<FlowDirection>(NEW_FLOW_DIRECTION);
  // The connection a step is being added to, while the list of steps is open for it.
  const [between, setBetween] = useState<string>();
  // Steps move by gliding for a moment after a tidy (and a change of direction), not by a jump.
  const [gliding, setGliding] = useState(false);
  const look = useLook();
  // The chosen step is in the address: a reload, or a link, opens the flow on it.
  const [selected, setSelected] = useUrlParam("step");
  // Until the flow is drawn with that step chosen, the canvas's own "nothing chosen" is not news.
  const restoring = useRef(true);
  // Below a laptop's width the step's settings are a sheet over the bottom of the canvas, which
  // stays in use above it; below a phone's the header's actions fold into a menu (#159).
  const docked = useWide(1024);
  const roomy = useWide(640);
  const [sheet, setSheet] = useState<SheetSize>(selected ? "half" : "closed");
  const sheetHeading = useRef<HTMLHeadingElement>(null);
  // A connection being made by keyboard, and what the canvas last said to a screen reader.
  const [connecting, setConnecting] = useState<Connecting>();
  const [said, setSaid] = useState("");
  // Where the canvas was left this session, read once per flow.
  const kept = useMemo(() => viewportOf(path), [path]);
  const [canvas, setCanvas] = useState<ReactFlowInstance<CanvasNode, Edge>>();
  const canvasBox = useRef<HTMLDivElement>(null);
  const paneBox = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"new" | "draft" | "deployed" | "repository" | "removed">(
    "new",
  );
  const [loaded, setLoaded] = useState(false);
  const [starterId, setStarterId] = useState("blank");
  // The test run shown is in the address (`?run=`), so a reload, Back and a pasted link show it again.
  const [runParam, setRunParam] = useUrlParam("run");
  const [testing, setTesting] = useState(runParam !== undefined);
  // Below `lg` the minimap is shown only when asked for: there it would cover steps.
  const [mapShown, setMapShown] = useMiniMapShown();
  const [testRunId, setTestRunId] = useState<string | undefined>(runParam);
  // The draft is being saved before a test starts.
  const [startingTest, setStartingTest] = useState(false);
  const [testSample, setTestSample] = useState<string>();
  const samplesRef = useRef<FlowSample[]>([]);
  const mayTest = useMay(root, "flow_run:write")("flow_run:write");
  // A sample is part of authoring the flow: kept with `resource:write` at the workspace, as a draft
  // is changed and as the server asks it.
  const maySaveSample = useMay(root, "resource:write")("resource:write");
  useEffect(() => {
    const wanted = testing ? testRunId : undefined;
    if (wanted !== runParam) setRunParam(wanted);
  }, [testing, testRunId, runParam, setRunParam]);
  /** The steps added here from the palette: a schedule among them takes the workspace's zone. */
  const addedIds = useRef(new Set<string>());
  const shelves = useRef(new Map<string, Map<string, StartSettings>>());
  const [testTrigger, setTestTrigger] = useState<string>();
  const [testAll, setTestAll] = useState(false);
  const [editedSinceTest, setEditedSinceTest] = useState(false);
  const live = useFlowRunLive(root, testRunId);
  const [problem, setProblem] = useState<string>();
  // What the last refused deploy or test run named in this flow, until the next change to it.
  const [refusal, setRefusal] = useState<Problem[]>([]);
  const [testRefusal, setTestRefusal] = useState<{ count: string; goToFirst?: () => void }>();
  const [pathTaken, setPathTaken] = useState<string>();
  /** The inputs a change of script left behind, which the panel names until the next change. */
  const [dropped, setDropped] = useState<{ step: string; names: string[] }>();
  // The path this editor saved a new flow as. Opening it again would reload what is on screen.
  const savedAs = useRef<string>(undefined);
  // Autosaves that failed in a row, and whether they have been given up until asked again.
  const failures = useRef(0);
  const [gaveUp, setGaveUp] = useState(false);
  // Counted up to read the flow again, as when someone else's version is loaded.
  const [again, setAgain] = useState(0);
  const [savedAt, setSavedAt] = useState<number>();
  // What a save sends is read from the newest render when it goes out, so that a change made
  // while one is in flight is in the next. The hook counts the changes and sends again.
  const toSend = useRef<() => FlowBody>(() => ({ nodes: {}, edges: [] }));
  const draft = useDraftSave<null, { revision: number }>({
    send: (_snapshot, at) =>
      putDraft<{ revision: number }>(
        root,
        pathNow.current,
        {
          kind: "flow",
          schemaVersion: 1,
          body: toSend.current() as unknown as Record<string, unknown>,
        },
        // A new flow is a create: a path that is taken is refused, never overwritten.
        at ? { revision: at } : opened ? { first: true } : { create: true },
      ),
    applied: (_saved, _sent, _current) => {
      setState("draft");
      setSavedAt(Date.now());
      drafts.reload();
      if (!opened && savedAs.current !== pathNow.current) {
        savedAs.current = pathNow.current;
        navigate(`${link}/flows/edit/${pathNow.current}`, { replace: true });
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
  const pathNow = useRef(path);
  pathNow.current = path;
  const [adding, setAdding] = useState(false);
  // Where the picker opens from, under a connection's +; and what had the focus, to give it back.
  const [pickerAt, setPickerAt] = useState<{ x: number; y: number }>();
  const opener = useRef<HTMLElement | null>(null);
  const mayWrite = useCan(root, "resource:write");
  const contracts = useFlowContracts(root);
  const [, setTick] = useState(0);
  const scripts = useLoad<{
    items: {
      path: string;
      description: string;
      /** False for a script that is only a draft. */
      deployed?: boolean;
      inputSchema: PickableNode["input"];
      timeoutSeconds?: number;
      retries?: number;
      node: { label: string; icon?: string; category?: string; takes?: string[] } | null;
    }[];
  }>(`${root}/scripts`);
  const core = useLoad<{ items: PickableNode[] }>("/core-nodes");
  const secrets = useLoad<{ items: { name: string }[] }>(`${root}/secrets`);
  const flows = useLoad<{ items: { path: string; description: string }[] }>(`${root}/flows`);
  const drafts = useLoad<{
    items: { path: string; kind: string; deleted: boolean; mode?: string }[];
  }>(`${root}/drafts`);
  const events = useLoad<{
    items: { path: string; kind: string; ownership?: string; body?: { mode?: string } }[];
  }>(`${root}/resources?limit=200`);

  const choices = (
    kind: "script" | "flow",
    deployed: { path: string; description: string }[] | undefined,
  ): Option[] => {
    const known = new Map((deployed ?? []).map((one) => [one.path, one.description]));
    for (const draft of drafts.data?.items ?? []) {
      if (draft.kind === kind && !draft.deleted && !known.has(draft.path))
        known.set(draft.path, "A draft, not yet deployed.");
    }
    return [...known]
      .filter(([one]) => kind !== "flow" || one !== path)
      .map(([value, hint]) => ({ value, label: value, ...(hint ? { hint } : {}) }));
  };
  const scriptOptions = choices("script", scripts.data?.items);
  const flowOptions = choices("flow", flows.data?.items);
  /** What the workspace has of a kind, deployed or still a draft. */
  const ofKind = (kind: string, mode?: string): Option[] => {
    const known = new Map<string, string | undefined>();
    // A flow of the repository may name only what the repository defines: a deploy refuses the
    // rest ("is not a table in this repository"), so what was made in the console is not offered.
    const fromCode = state === "repository";
    for (const one of events.data?.items ?? []) {
      if (fromCode && one.ownership !== "code") continue;
      if (one.kind === kind && (!mode || one.body?.mode === mode)) known.set(one.path, undefined);
    }
    for (const draft of fromCode ? [] : (drafts.data?.items ?? [])) {
      // A draft of a source says how it is asked, so it is offered where that kind is wanted.
      if (
        draft.kind === kind &&
        !draft.deleted &&
        !known.has(draft.path) &&
        (!mode || draft.mode === mode)
      )
        known.set(draft.path, "A draft, not yet deployed.");
    }
    return [...known].map(([value, hint]) => ({ value, label: value, ...(hint ? { hint } : {}) }));
  };
  const eventOptions = ofKind("event");
  const pickChoices: Record<Picked, Option[]> = {
    connection: ofKind("connection"),
    table: ofKind("table"),
    event: eventOptions,
  };
  const secretOptions: Option[] = (secrets.data?.items ?? []).map((one) => ({
    value: one.name,
    label: one.name,
  }));
  /**
   * Every script a step can run, each with a form for its input: the platform's,
   * the workspace's labeled ones, then the rest by their path. A plain script's
   * form is drawn from its input schema.
   */
  const pickable = useMemo<PickableNode[]>(
    () => [
      ...(core.data?.items ?? []),
      ...(scripts.data?.items ?? [])
        .filter((one) => !one.path.startsWith("core/"))
        .map((one) => ({
          path: one.path,
          label: one.node?.label ?? one.path,
          ...(one.node?.icon ? { icon: one.node.icon } : {}),
          category: one.node?.category ?? (one.node ? "This workspace's" : "Scripts"),
          description: one.description,
          takes: one.node?.takes ?? [],
          input: one.inputSchema,
          ...(one.timeoutSeconds !== undefined ? { timeoutSeconds: one.timeoutSeconds } : {}),
          ...(one.retries !== undefined ? { retries: one.retries } : {}),
        })),
    ],
    [core.data, scripts.data],
  );
  const specs = useMemo(() => new Map(pickable.map((one) => [one.path, one])), [pickable]);
  /** Every script a step can run: the platform's and the workspace's by their labels, then drafts. */
  const stepScripts = useMemo<Option[]>(() => {
    const listed = new Set(pickable.map((one) => one.path));
    return [
      ...pickable.map((one) => ({ value: one.path, label: one.label, hint: one.path })),
      ...scriptOptions.filter((one) => !listed.has(one.value)),
    ];
  }, [pickable, scriptOptions]);
  const looks = useMemo(
    () =>
      new Map(
        pickable.map((one) => [
          one.path,
          { label: one.label, ...(one.icon ? { icon: one.icon } : {}) },
        ]),
      ),
    [pickable],
  );

  /** A change to the graph: saved a moment later, and no longer what the last test ran. */
  const touch = () => {
    draft.edit(null);
    setEditedSinceTest(true);
    setRefusal((before) => (before.length > 0 ? [] : before));
    setTestRefusal(undefined);
  };
  // What is undone is the graph and the description: never what is selected.
  const history = useHistory(
    () => ({
      nodes: nodes.map(({ selected: _s, dragging: _d, measured: _m, ...rest }) => rest),
      edges: edges.map(({ selected: _s, ...rest }) => rest),
      description,
      direction,
    }),
    (back) => {
      setDirection(back.direction);
      // The chosen step stays chosen, when it is still there.
      const kept = back.nodes.some((one) => one.id === selected) ? selected : undefined;
      setNodes(back.nodes.map((one) => ({ ...one, selected: one.id === kept })) as CanvasNode[]);
      setEdges(back.edges);
      setDescription(back.description);
      setSelected(kept);
      touch();
    },
  );
  const { clear: clearHistory, undo, redo } = history;
  // The toast outlives the render that made it: Undo reaches the one that is current.
  const undoRef = useRef(undo);
  undoRef.current = undo;

  const open = useCallback(
    (body: FlowBody) => {
      clearHistory();
      // A flow that does not say which way it is drawn is horizontal, so its saved positions look right.
      const shown = directionOf(body.direction);
      const positions = {
        ...autoLayout(body.nodes, body.edges, shown),
        ...(body.layout ?? {}),
      };
      setDirection(shown);
      setBetween(undefined);
      addedIds.current = new Set();
      setDescription(body.description ?? "");
      const chosenInAddress = new URLSearchParams(location.search).get("step");
      setNodes(
        Object.entries(body.nodes).map(([id, node]) => ({
          id,
          type: "flow",
          position: positions[id] ?? { x: 0, y: 0 },
          data: { id, node },
          ...(id === chosenInAddress ? { selected: true } : {}),
        })),
      );
      setTimeout(() => {
        restoring.current = false;
      });
      setEdges(body.edges.map((edge, at) => toCanvasEdge(edge, at, (id) => body.nodes[id]?.type)));
      setLoaded(true);
    },
    [setNodes, setEdges, clearHistory],
  );

  useEffect(() => {
    let current = true;
    if (!opened) {
      open({
        direction: NEW_FLOW_DIRECTION,
        nodes: { start: { type: "trigger", trigger: { type: "manual" } } },
        edges: [],
      });
      return;
    }
    if (opened === savedAs.current && again === 0) return;
    (async () => {
      try {
        const found = await api.get<{ body: FlowBody; revision: number; deleted?: boolean }>(
          `${root}/drafts/${opened}`,
        );
        if (!current) return;
        if (found.deleted) {
          // A draft that removes it holds no steps: what is shown is what is deployed, and
          // nothing is saved from here, so the removal is never undone by an autosave.
          const resource = await api.get<{ body: FlowBody }>(`${root}/resources/${opened}`);
          if (!current) return;
          open(resource.body);
          draft.reset(null, found.revision);
          setState("removed");
          return;
        }
        open(found.body);
        draft.reset(null, found.revision);
        setState("draft");
      } catch (error) {
        if ((error as ApiError).status !== 404) throw error;
        const resource = await api.get<{ ownership: string; body: FlowBody }>(
          `${root}/resources/${opened}`,
        );
        if (!current) return;
        // Where the flow was arranged on its page since is newer than the positions in its body.
        const arranged = await api
          .get<{ layout?: FlowBody["layout"] }>(`${root}/flows/${opened}`)
          .then((page) => page.layout)
          .catch(() => undefined);
        if (!current) return;
        open(arranged ? { ...resource.body, layout: arranged } : resource.body);
        setState(resource.ownership === "ui" ? "deployed" : "repository");
      }
    })().catch((error) => current && setProblem(failureText(error)));
    return () => {
      current = false;
    };
  }, [root, opened, open, draft.reset, again]);

  const flowNodes = useMemo(
    () => Object.fromEntries(nodes.map((node) => [node.id, node.data.node])),
    [nodes],
  );
  const flowEdges = useMemo(() => edges.map(toFlowEdge), [edges]);
  // What was typed as a manual start's schema and is not JSON yet, by step: kept when another step is chosen.
  const unsavedSchemas = useRef(new Map<string, string>());
  const keyed = useGroupKeys(root);
  const memberGroups = useMemo(
    () =>
      keyed.loaded
        ? new Set(keyed.groups.filter((one) => one.kind === "member").map((one) => one.key))
        : undefined,
    [keyed.loaded, keyed.groups],
  );
  const chosen = nodes.find((node) => node.id === selected);
  // On a narrow screen a step chosen, on the canvas or from a problem, opens its settings' sheet.
  useEffect(() => {
    if (!docked && selected) setSheet((was) => (was === "closed" ? "half" : was));
  }, [selected, docked]);
  const startContext = useMemo(() => contextFromContracts(contracts.data), [contracts.data]);
  // The names each expression may use, and what the last run held under them: read once here.
  const flowScope = useFlowScopeSource({
    root,
    path,
    saved: state !== "new",
    nodes: flowNodes,
    edges: flowEdges,
    chosen: chosen?.id,
    run: live.run,
  });
  const chosenNode = chosen?.data.node;
  /** The flow the chosen Run a flow or For each names, as the contracts know it. */
  const child = useChildFlow(
    root,
    chosenNode &&
      (chosenNode.type === "subflow" || chosenNode.type === "foreach") &&
      chosenNode.flowFrom === undefined &&
      typeof chosenNode.flow === "string" &&
      chosenNode.flow !== ""
      ? chosenNode.flow
      : undefined,
  );
  const childFlows = useMemo(
    () =>
      contracts.data
        ? new Map((contracts.data.flows ?? []).map((one) => [one.path, one]))
        : undefined,
    [contracts.data],
  );
  const found = useMemo(() => {
    const own = problemsAt(flowNodes, flowEdges, specs, memberGroups, childFlows);
    // What a deploy refuses is told here too, in the same words, so the two lists agree.
    const refused = manifestProblems(flowNodes, flowEdges, own);
    // What the typed scope shows is wrong in an expression (a name a step does not give), then what a
    // deploy or a test run refused for that is not already listed above, by step and sentence.
    return mergeProblems([...own, ...refused, ...flowScope.problems], refusal);
  }, [flowNodes, flowEdges, specs, memberGroups, childFlows, flowScope.problems, refusal]);

  const add = (
    entry: { base: string; make: () => FlowNode },
    where: {
      /** Let go on the canvas: the step stands there, joined to nothing. */
      at?: { x: number; y: number };
      /** The step it follows, instead of the chosen one. */
      after?: string;
    } = {},
  ) => {
    const dropped = where.at;
    const follows = where.after ?? selected;
    const id = freeStepName(entry.base, new Set(nodes.map((node) => node.id)));
    history.record(`Add ${id}`);
    const made = entry.make();
    addedIds.current = new Set([...addedIds.current, id]);
    // After the chosen step, joined to it, taking over where it went next. A trigger,
    // or a step added with nothing chosen, goes to the right of everything.
    // Joined only after a step that goes on to one next step: a branch goes on by its
    // cases, and a fail step goes nowhere, so a step added after them stands apart.
    const before = nodes.find((node) => node.id === follows)?.data.node;
    const joinable =
      made.type !== "trigger" &&
      before !== undefined &&
      outputs(before).some((output) => output.id === "next");
    // Put on a connection, it goes between the two ends the connection had.
    const onEdge =
      between && !dropped ? insertBetween(nodes, edges, between, id, made, direction) : undefined;
    const placed = dropped
      ? { position: dropped, edges }
      : (onEdge ?? insertAfter(nodes, edges, joinable ? follows : undefined, id, made, direction));
    const moved = onEdge?.moved ?? {};
    const at = placed.position;
    setBetween(undefined);
    setAdding(false);
    setNodes((before) => [
      // The new step is the chosen one, on the canvas as in the panel beside it.
      ...before.map((node) => ({
        ...node,
        selected: false,
        ...(moved[node.id] ? { position: moved[node.id] as { x: number; y: number } } : {}),
      })),
      { id, type: "flow", selected: true, position: at, data: { id, node: made } },
    ]);
    setEdges(placed.edges);
    setSelected(id);
    touch();
    // The focus goes to the new step's settings, where it is named and set up, not to the page.
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('[aria-label="The chosen step"] :is(input, select, textarea)')
          ?.focus({ preventScroll: true }),
      ),
    );
    // Brought into view where it is, at the same zoom: the rest of the graph stays put.
    setTimeout(() => {
      if (!canvas) return;
      canvas.setCenter(at.x + 90, at.y + 30, { zoom: canvas.getZoom(), duration: glide(200) });
    }, 50);
    return id;
  };
  /** Opens the picker, under the + it came from when it came from one. */
  const openPickerAt = (from?: HTMLElement) => {
    const pane = paneBox.current?.getBoundingClientRect();
    const spot = from?.getBoundingClientRect();
    setPickerAt(
      pane && spot
        ? { x: spot.x + spot.width / 2 - pane.x, y: spot.y + spot.height - pane.y }
        : undefined,
    );
    setAdding(true);
  };
  const addStepButton = () =>
    paneBox.current?.querySelector<HTMLElement>("[data-add-step]") ?? null;
  const closePicker = (focus: boolean) => {
    setAdding(false);
    setBetween(undefined);
    if (!focus) return;
    // Back to what opened it: the button, or the connection's +.
    requestAnimationFrame(() => {
      const back = opener.current;
      (back?.isConnected ? back : addStepButton())?.focus();
    });
  };
  const canAdd = state !== "removed" && mayWrite;
  const openFromButton = (from: HTMLElement | null) => {
    if (!canAdd) return;
    opener.current = from ?? addStepButton();
    setBetween(undefined);
    openPickerAt();
  };
  useShortcut("flow.add", () => (adding ? false : openFromButton(null)), { enabled: loaded });
  // Where the step will go, in the words the picker opens with: on the connection chosen, or
  // after the chosen step, in front of where that one went on.
  const place: Place = (() => {
    if (between) {
      const edge = edges.find((one) => one.id === between);
      return { after: edge?.source, before: edge?.target };
    }
    const from = nodes.find((node) => node.id === selected)?.data.node;
    if (!from || !outputs(from).some((output) => output.id === "next")) return {};
    return {
      after: selected,
      before: edges.find(
        (edge) => edge.source === selected && (edge.sourceHandle ?? "next") === "next",
      )?.target,
    };
  })();
  /** The scripts the picker lists: the workspace's, then drafts. Built-in steps are apart. */
  const scriptEntries = useMemo<ScriptEntry[]>(() => {
    const own = pickable.filter((one) => !one.path.startsWith("core/"));
    const listed = new Set(pickable.map((one) => one.path));
    const draftsOnly: ScriptEntry[] = [
      ...(scripts.data?.items ?? [])
        .filter((one) => one.deployed === false && !listed.has(one.path))
        .map((one) => one.path),
      ...(drafts.data?.items ?? [])
        .filter((one) => one.kind === "script" && !one.deleted)
        .map((one) => one.path),
    ]
      .filter((one, at, all) => !listed.has(one) && all.indexOf(one) === at)
      .map((one) => ({ path: one, label: one, draft: true }));
    return [...own.map(pickerEntry), ...draftsOnly];
  }, [pickable, scripts.data, drafts.data]);
  /** The steps Volvel has built in, which the picker lists in a group of their own. */
  const builtInEntries = useMemo<ScriptEntry[]>(
    () => (core.data?.items ?? []).map(pickerEntry),
    [core.data],
  );
  const scriptPaths = useMemo(
    () => new Set([...scriptEntries, ...builtInEntries].map((one) => one.path)),
    [scriptEntries, builtInEntries],
  );
  /** What the step in front of a new one gives, as the input schema of a script made for it. */
  const inputFor = (after: string | undefined): Record<string, unknown> => {
    const nothing = { type: "object", properties: {} };
    const node = nodes.find((one) => one.id === after)?.data.node;
    if (!node) return nothing;
    const outputOf = new Map(
      [...(contracts.data?.scripts ?? []), ...(contracts.data?.coreNodes ?? [])].map((one) => [
        one.path,
        one.output,
      ]),
    );
    const given = stepOutputSchema(node as Parameters<typeof stepOutputSchema>[0], {
      scriptOutput: (script) => outputOf.get(script),
    }) as Record<string, unknown> | undefined;
    return given?.type === "object" ? given : nothing;
  };
  const makeNewScript = async (script: string): Promise<string | undefined> => {
    const schema = inputFor(place.after);
    try {
      await makeScriptDraft(root, script, schema);
    } catch (error) {
      return takenText(error) ?? failureText(error);
    }
    // Each field the step receives is read from the step in front of it, so the new step is whole.
    const source = nodes.find((one) => one.id === place.after)?.data.node;
    const inputs = Object.fromEntries(
      Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {})
        .filter((field) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(field))
        .map((field) => [
          field,
          source?.type === "trigger" ? `trigger.${field}` : `steps.${place.after}.output.${field}`,
        ]),
    );
    drafts.reload();
    scripts.reload();
    const made = add({
      base: stepNameFor(script),
      make: () => ({ type: "script", script, inputs }),
    });
    notify.success(
      place.after
        ? `Made ${script}. Its input is what ${place.after} gives it.`
        : `Made ${script}, with an empty input.`,
      {
        link: {
          label: "Open script",
          href: `${link}/scripts/edit/${script}${state === "new" ? "" : `?back=${encodeURIComponent(pathNow.current)}&backStep=${made}`}`,
        },
      },
    );
    return undefined;
  };
  // "Add to a flow…" on the Scripts list opens this flow with `?add=<script>`: the step goes after
  // the chosen step, or the last, and the address is cleaned.
  const [fromList, setFromList] = useUrlParam("add");
  const listed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the flow is drawn
  useEffect(() => {
    if (!loaded || !fromList || listed.current) return;
    listed.current = true;
    const last = nodes.reduce<(typeof nodes)[number] | undefined>(
      (furthest, one) =>
        !furthest || alongOf(one.position, direction) > alongOf(furthest.position, direction)
          ? one
          : furthest,
      undefined,
    );
    const after = nodes.some((one) => one.id === selected) ? selected : last?.id;
    add(
      {
        base: stepNameFor(fromList),
        make: () => ({ type: "script", script: fromList, inputs: {} }),
      },
      after ? { after } : {},
    );
    setFromList(undefined);
  }, [loaded, fromList]);
  const update = (id: string, change: Partial<FlowNode>) => {
    history.record(`Change ${id}`, `${id}:${Object.keys(change).sort().join(",")}`);
    setNodes((before) =>
      before.map((node) =>
        node.id === id
          ? { ...node, data: { id, node: { ...node.data.node, ...change } as FlowNode } }
          : node,
      ),
    );
    touch();
  };
  /** Renames a step, or says why it cannot: the reason is for the field, not a silent refusal. */
  const rename = (from: string, to: string): string | undefined => {
    const problem = stepNameProblem(
      to,
      nodes.map((node) => node.id),
    );
    if (problem) return problem;
    history.record(`Rename ${from}`);
    // Every expression that reads the step reads it by its new name.
    let updated = 0;
    let addressKept = false;
    const renamed = nodes.map((node) => {
      const { node: changed, count } = renameInNode(
        node.data.node as unknown as Record<string, unknown>,
        from,
        to,
      );
      updated += count;
      const id = node.id === from ? to : node.id;
      const start = node.data.node;
      // A start with an address keeps it through the rename: the old name becomes its key.
      const keeps = node.id === from && keepsAddress(start) && state !== "new";
      if (keeps) addressKept = true;
      return {
        ...node,
        id,
        data: {
          id,
          node: (keeps ? { ...changed, key: from } : changed) as unknown as FlowNode,
        },
      };
    });
    setNodes(renamed);
    addedIds.current = carryName(addedIds.current, from, to);
    if (updated > 0) {
      notify.success(
        `Renamed ${from} to ${to}, and updated ${updated} reference${updated === 1 ? "" : "s"} to it.${
          addressKept ? ` Its address stays: the step keeps the key ${from}.` : ""
        }`,
      );
    } else if (addressKept) {
      notify.success(
        `Renamed ${from} to ${to}. Its address stays: the step keeps the key ${from}.`,
      );
    }
    setEdges((before) =>
      before.map((edge) => ({
        ...edge,
        source: edge.source === from ? to : edge.source,
        target: edge.target === from ? to : edge.target,
      })),
    );
    setSelected(to);
    touch();
    return undefined;
  };
  /** Removing a step never asks: the message says what went, and offers Undo (D34). */
  const saidRemoved = (what: string) =>
    notify.info(`Removed ${what}. Its connections went with it.`, {
      action: { label: "Undo", onClick: () => undoRef.current() },
    });
  /** The step the focus goes to once `gone` are removed: the one before the first, else any left. */
  const stepBefore = (gone: ReadonlySet<string>): string | undefined =>
    edges.find(
      (edge) =>
        gone.has(edge.target) &&
        !gone.has(edge.source) &&
        nodes.some((one) => one.id === edge.source),
    )?.source ?? nodes.find((one) => !gone.has(one.id))?.id;
  /** After steps are removed, the focus is never lost: it goes to the step before them. */
  const focusAfterRemoving = (gone: ReadonlySet<string>) => {
    const to = stepBefore(gone);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (to) focusStep(to);
        else canvasBox.current?.querySelector<HTMLElement>(".react-flow")?.focus();
      }),
    );
  };
  const remove = (id: string) => {
    history.record(`Remove ${id}`);
    focusAfterRemoving(new Set([id]));
    setNodes((before) => before.filter((node) => node.id !== id));
    setEdges((before) => before.filter((edge) => edge.source !== id && edge.target !== id));
    setSelected(undefined);
    setSheet("closed");
    touch();
    saidRemoved(id);
  };
  /** The steps chosen on the canvas: several with ⌘-click or a box, or the one chosen. */
  const chosenIds = (): string[] => {
    const picked = nodes.filter((node) => node.selected).map((node) => node.id);
    return picked.length > 0 ? picked : selected ? [selected] : [];
  };
  const clipOf = (ids: string[]) =>
    copySteps(
      nodes.map((node) => ({
        id: node.id,
        position: node.position,
        node: node.data.node as unknown as ClipStep["node"],
      })),
      edges.map(toFlowEdge),
      new Set(ids),
    );
  /** Adds steps from a clip, renamed where their names are taken, chosen, one step to undo. */
  const pasteClip = (clip: Clip, offset = { x: 40, y: 40 }) => {
    history.record(`Paste ${plural(clip.steps.length)}`);
    const pasted = pasteSteps(
      clip,
      nodes.map((node) => node.id),
      offset,
    );
    setNodes((before) => [
      ...before.map((node) => ({ ...node, selected: false })),
      ...pasted.steps.map((step) => ({
        id: step.id,
        type: "flow" as const,
        selected: true,
        position: step.position,
        data: { id: step.id, node: step.node as unknown as FlowNode },
      })),
    ]);
    setEdges((before) => [
      ...before,
      ...pasted.edges.map((edge, index) =>
        toCanvasEdge(
          edge,
          before.length + index,
          (id) => pasted.steps.find((step) => step.id === id)?.node.type as string | undefined,
        ),
      ),
    ]);
    setSelected(pasted.steps[0]?.id);
    touch();
    const changed = Object.entries(pasted.renamed).filter(([from, to]) => from !== to);
    notify.success(
      changed.length > 0
        ? `${plural(pasted.steps.length)} added. Named ${changed.map(([, to]) => to).join(", ")}, as the names were taken.`
        : `${plural(pasted.steps.length)} added.`,
    );
  };
  const duplicate = (ids: string[]) => {
    if (ids.length === 0) return false;
    pasteClip(clipOf(ids));
  };
  const removeMany = (ids: string[], say = true) => {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    history.record(`Remove ${plural(ids.length)}`);
    focusAfterRemoving(gone);
    setNodes((before) => before.filter((node) => !gone.has(node.id)));
    setEdges((before) => before.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)));
    setSelected(undefined);
    touch();
    if (say) saidRemoved(ids.length === 1 ? (ids[0] as string) : plural(ids.length));
  };
  // ⌘C, ⌘X and ⌘V copy, cut and paste steps, within a flow or between flows. They are the
  // browser's own copy and paste, so a field being typed in, or text chosen on the page,
  // keeps them; only chosen steps on the canvas are copied as steps.
  const clipboard = useRef({ chosenIds, clipOf, pasteClip, removeMany });
  clipboard.current = { chosenIds, clipOf, pasteClip, removeMany };
  useEffect(() => {
    const forSteps = () =>
      !isTyping(document.activeElement) &&
      !document.querySelector('[role="dialog"], [role="menu"]') &&
      !(window.getSelection()?.toString() ?? "");
    const copy = (event: ClipboardEvent, cut: boolean) => {
      if (!forSteps()) return;
      const ids = clipboard.current.chosenIds();
      if (ids.length === 0 || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", JSON.stringify(clipboard.current.clipOf(ids)));
      event.preventDefault();
      if (cut) clipboard.current.removeMany(ids, false);
      notify.success(
        `${plural(ids.length)} ${cut ? "cut" : "copied"}. Paste them here or in another flow.`,
      );
    };
    const onCopy = (event: ClipboardEvent) => copy(event, false);
    const onCut = (event: ClipboardEvent) => copy(event, true);
    const onPaste = (event: ClipboardEvent) => {
      if (isTyping(document.activeElement) || document.querySelector('[role="dialog"]')) return;
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      event.preventDefault();
      pasteText(text, clipboard.current.pasteClip);
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, []);
  useShortcut("flow.duplicate", () => duplicate(chosenIds()));
  /** What a right-click on the canvas was on: a step, or the canvas itself. */
  const [menuOn, setMenuOn] = useState<string>();
  const menuItems = (): MenuItem[] => {
    const step = menuOn;
    if (step) {
      const ids = chosenIds().includes(step) ? chosenIds() : [step];
      const many = ids.length > 1;
      return [
        {
          label: many ? `Duplicate ${plural(ids.length)}` : "Duplicate",
          keys: keysOf("flow.duplicate"),
          onSelect: () => duplicate(ids),
        },
        {
          label: many ? `Copy ${plural(ids.length)}` : "Copy",
          keys: formatCombo("Mod+C"),
          onSelect: () => {
            void navigator.clipboard
              ?.writeText(JSON.stringify(clipOf(ids)))
              .then(() => notify.success(`${plural(ids.length)} copied.`), notify.error);
          },
        },
        ...(many
          ? []
          : [
              {
                label: "Rename…",
                onSelect: async () => {
                  const to = await ask.prompt({
                    title: `Rename ${step}`,
                    label: "Name",
                    hint: "Lowercase letters, digits and _, starting with a letter. References to it follow.",
                    initial: step,
                    action: "Rename",
                  });
                  const problem = to && to !== step ? rename(step, to) : undefined;
                  if (problem) notify.error(new Error(problem));
                },
              },
            ]),
        {
          label: many ? `Remove ${plural(ids.length)}` : "Remove",
          danger: true,
          separated: true,
          keys: "⌫",
          onSelect: () => removeMany(ids),
        },
      ];
    }
    return [
      {
        label: "Paste",
        keys: formatCombo("Mod+V"),
        onSelect: () => {
          void navigator.clipboard?.readText().then((text) => {
            if (!text.trim()) notify.info("The clipboard is empty. Copy steps from a flow first.");
            else pasteText(text, pasteClip);
          }, notify.error);
        },
      },
      {
        label: "Select every step",
        onSelect: () => setNodes((before) => before.map((node) => ({ ...node, selected: true }))),
      },
      { label: "Fit the flow in view", onSelect: () => fitFlow(glide(200)) },
    ];
  };
  // The whole flow in view. A flow too wide for the canvas at a zoom that can be read (a phone, a
  // tablet) is not shrunk past reading: it opens at that zoom, centered on its first step.
  const fitFlow = (duration = 0) => {
    if (!canvas) return;
    const box = canvasBox.current?.getBoundingClientRect();
    const first = firstStepOf(canvas.getNodes(), canvas.getEdges(), direction);
    const bounds = canvas.getNodesBounds(canvas.getNodes());
    // A flow drawn downwards is read downwards: on a narrow screen it is as wide as the screen.
    if (box && direction === "vertical" && !fitsWhole(bounds, box)) {
      // Clear of the Add step button over the canvas's top left.
      void canvas.setViewport(fitAcross(bounds, box, 16, 56), { duration });
      return;
    }
    const start = first ? canvas.getNode(first) : undefined;
    if (box && start && !fitsWhole(bounds, box)) {
      // Drawn left to right, it opens on its first step at the left, a step kept a touch target.
      const zoom = TOUCH_ZOOM;
      void canvas.setViewport(
        {
          zoom,
          x: 16 - start.position.x * zoom,
          y: box.height / 2 - (start.position.y + (start.measured?.height ?? 60) / 2) * zoom,
        },
        { duration },
      );
      return;
    }
    void canvas.fitView({ ...FIT, duration });
  };
  const fitFlowRef = useRef(fitFlow);
  fitFlowRef.current = fitFlow;
  // A flow opens in view, unless its canvas was left somewhere this session.
  const fittedFor = useRef<{ path: string | undefined } | null>(null);
  useEffect(() => {
    if (!canvas || kept || (fittedFor.current && fittedFor.current.path === path)) return;
    fittedFor.current = { path };
    fitFlowRef.current();
  }, [canvas, kept, path]);
  // A way in with a step chosen (a reload, a link, a problem, a run) shows that step, not only the
  // start of the flow: it is brought into sight, above the sheet under one (POLISH-006).
  const shownFor = useRef<string | undefined>(undefined);
  const showChosenRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!canvas || !loaded || shownFor.current === path) return;
    shownFor.current = path;
    const timer = setTimeout(() => showChosenRef.current(), 120);
    return () => clearTimeout(timer);
  }, [canvas, loaded, path]);
  const connect = (connection: Connection, replacing?: string) => {
    if (connection.source === connection.target) return;
    history.record("Connect steps");
    setEdges((before) => {
      // One edge leaves each handle of a branch, and one error path leaves a step. A next that
      // is changed from one step to another takes the old connection away in the same step.
      const kept = before.filter(
        (edge) =>
          !(
            edge.source === connection.source &&
            ((edge.sourceHandle === connection.sourceHandle &&
              connection.sourceHandle !== "next") ||
              (replacing !== undefined &&
                (edge.sourceHandle ?? "next") === "next" &&
                edge.target === replacing))
          ),
      );
      const handle = connection.sourceHandle ?? "next";
      return addEdge(
        {
          ...connection,
          ...lookOf(handle, nodes.find((one) => one.id === connection.source)?.data.node.type),
        },
        kept,
      );
    });
    touch();
  };

  /** Takes away what leaves `source` by `handle`: to `target`, or to anything. */
  const disconnect = (source: string, handle: string, target?: string) => {
    history.record("Remove a connection");
    setEdges((before) =>
      before.filter(
        (edge) =>
          !(
            edge.source === source &&
            (edge.sourceHandle ?? "next") === handle &&
            (target === undefined || edge.target === target)
          ),
      ),
    );
    touch();
  };
  const inspector = useRef<HTMLElement>(null);
  /** Chooses the step a problem is in and puts the cursor in the field it is about. */
  const goToProblem = (problem: Problem) => {
    if (!problem.node) return;
    choose(problem.node);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const panel = inspector.current;
        if (!panel) return;
        // The field itself first: `input` is the expression, not `input-mode` that begins the same.
        const field =
          (problem.field &&
            (panel.querySelector<HTMLElement>(`[name="${problem.field}"]`) ||
              panel.querySelector<HTMLElement>(
                `[name^="${problem.field}"], [data-field="${problem.field}"] input, [data-field="${problem.field}"] button`,
              ))) ||
          panel.querySelector<HTMLElement>(
            "input:not([type=hidden]), select, textarea, button[role=combobox]",
          );
        field?.focus();
      }),
    );
  };
  /** Where the header's count last took the person, so pressing it again goes to the next. */
  const problemCursor = useRef(0);
  /** Goes to the first problem, and on each press to the next; one of the flow as a whole opens "This flow" at Problems. */
  const goToNextProblem = () => {
    const placed = found.filter((one) => one.node);
    const at = problemCursor.current % Math.max(placed.length, 1);
    const target = placed[at];
    if (target) {
      problemCursor.current = at + 1;
      goToProblem(target);
      return;
    }
    problemCursor.current = 0;
    setSelected(undefined);
    setNodes((before) => before.map((one) => (one.selected ? { ...one, selected: false } : one)));
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        inspector.current?.querySelector<HTMLElement>('[data-section="problems"] h3')?.focus(),
      ),
    );
  };
  /**
   * Lays every step out for `way`, the same as "Tidy up": the steps glide to their places (at once
   * under reduced motion) and the view fits the flow. The caller records the history entry.
   */
  const tidy = (way: FlowDirection) => {
    const positions = autoLayout(flowNodes, flowEdges, way);
    if (glide(TIDY_MS) > 0) {
      setGliding(true);
      setTimeout(() => setGliding(false), TIDY_MS + 60);
    }
    setNodes((before) =>
      before.map((one) => ({ ...one, position: positions[one.id] ?? one.position })),
    );
    touch();
    // Fitted as the next render draws it: in the direction just chosen, with the new places.
    setTimeout(() => fitFlowRef.current(glide(200)), 30);
  };
  /**
   * Draws the flow the other way and tidies it for that way (#217), as one history entry: one Undo
   * brings back the old direction and every step where it was.
   */
  const changeDirection = (next: FlowDirection) => {
    if (next === direction) return;
    history.record("Change direction");
    setDirection(next);
    tidy(next);
  };
  /** Chooses a step from outside the canvas, and brings it into view. */
  const choose = (id: string) => {
    setSelected(id);
    setNodes((before) =>
      before.map((node) =>
        Boolean(node.selected) === (node.id === id) ? node : { ...node, selected: node.id === id },
      ),
    );
    if (docked) {
      canvas?.fitView({ nodes: [{ id }], maxZoom: 1, padding: "19%", duration: glide(200) });
      return;
    }
    setSheet((was) => (was === "closed" ? "half" : was));
    reveal(id);
  };
  /** The height of the sheet when half open, and the room kept above it. */
  const sheetRoom = () => Math.round((paneBox.current?.getBoundingClientRect().height ?? 0) / 2);
  /**
   * Under the sheet, the canvas is panned so the chosen step is in the room above it, at the same
   * zoom: the step stays ringed and in sight while its settings are open.
   */
  const reveal = (id: string, duration = glide(200)) => {
    if (!canvas) return;
    const zoom = canvas.getZoom();
    void canvas.fitView({
      nodes: [{ id }],
      minZoom: zoom,
      maxZoom: zoom,
      padding: { top: "16px", left: "16px", right: "16px", bottom: `${sheetRoom() + 16}px` },
      duration,
    });
  };
  /** The card of a step on the canvas, which holds the keyboard's focus. */
  const stepElement = (id: string) =>
    canvasBox.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
  /** Whether a step's card is out of sight: outside the canvas, or under the sheet. */
  const outOfSight = (id: string) => {
    const card = stepElement(id)?.getBoundingClientRect();
    const frame = canvasBox.current?.getBoundingClientRect();
    if (!card || !frame) return false;
    const floor = !docked && sheet !== "closed" ? frame.bottom - sheetRoom() : frame.bottom;
    return (
      card.left < frame.left ||
      card.right > frame.right ||
      card.top < frame.top ||
      card.bottom > floor
    );
  };
  /** Pans the canvas, at the same zoom, so a step is in the room there is (above the sheet, under one). */
  const bringIntoView = (id: string) => {
    const node = canvas?.getNode(id);
    if (!canvas || !node) return;
    const zoom = canvas.getZoom();
    const lift = !docked && sheet !== "closed" ? sheetRoom() / 2 / zoom : 0;
    void canvas.setCenter(
      node.position.x + (node.measured?.width ?? 232) / 2,
      node.position.y + (node.measured?.height ?? 60) / 2 + lift,
      { zoom, duration: glide(200) },
    );
  };
  showChosenRef.current = () => {
    const id = selected;
    if (!id || !outOfSight(id)) return;
    if (docked) canvas?.fitView({ nodes: [{ id }], maxZoom: 1, padding: "19%" });
    else reveal(id, 0);
  };
  /** Puts the focus on a step's card, and the card in view when it was not. */
  const focusStep = (id: string) => {
    const card = stepElement(id);
    if (!card) return;
    if (outOfSight(id)) bringIntoView(id);
    card.focus({ preventScroll: true });
  };
  /** Enter on a step: it is chosen, and the focus goes to the first of its settings. */
  const openStep = (id: string) => {
    choose(id);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        inspector.current
          ?.querySelector<HTMLElement>(
            "input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled), button[role=combobox]",
          )
          ?.focus({ preventScroll: true }),
      ),
    );
  };
  /** Escape in the settings: back to the chosen step on the canvas. */
  const backToStep = () => {
    const id = selected;
    if (id) requestAnimationFrame(() => focusStep(id));
  };
  /** Where a way out comes among a step's ports: the arrows follow the cases in their order. */
  const portRank = (step: string, handle: string) => {
    const node = nodes.find((one) => one.id === step)?.data.node;
    return node ? outputs(node).findIndex((port) => port.id === handle) : 0;
  };
  /**
   * The canvas by keyboard. On a step: the arrows go to the next one along the flow, back, or
   * across (Shift and an arrow still move it); Enter opens its settings; C starts a connection.
   * While connecting, the arrows choose the way out and then the step, Enter connects and Escape
   * cancels. Each move is said to a screen reader.
   */
  const onCanvasKey = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target as HTMLElement;
    if (connecting) {
      const step = connectKey(connecting, event.key, edges);
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      if ("cancel" in step) {
        setConnecting(undefined);
        setSaid("No connection made.");
        focusStep(connecting.source);
        return;
      }
      if ("done" in step) {
        const { source, handle, target: to } = step.done;
        connect({ source, sourceHandle: handle, target: to, targetHandle: null });
        setConnecting(undefined);
        const by = handle === "next" ? "" : ` by ${portWords(connecting.ports[connecting.port])}`;
        setSaid(`Connected ${source} to ${to}${by}.`);
        focusStep(source);
        return;
      }
      setConnecting(step.connecting);
      setSaid(connectingWords(step.connecting));
      const toShow = step.connecting.targets[step.connecting.target];
      if (step.connecting.phase === "target" && toShow && outOfSight(toShow)) bringIntoView(toShow);
      return;
    }
    const card = target.closest<HTMLElement>(".react-flow__node");
    const onPane = target.classList.contains("react-flow");
    if (!card && !onPane) return;
    // Under a sheet, Escape on the canvas puts the sheet away too, and the canvas has the screen.
    if (event.key === "Escape" && !docked && sheet !== "closed") {
      event.preventDefault();
      setSheet("closed");
      return;
    }
    const id = card?.dataset.id;
    if (event.shiftKey) return;
    const way = wayOf(event.key, direction);
    if (way) {
      event.preventDefault();
      event.stopPropagation();
      const to = stepToward(id, way, nodes, edges, direction, portRank);
      if (to) focusStep(to);
      else
        setSaid(
          way === "along"
            ? `Nothing follows ${id}.`
            : way === "back"
              ? `Nothing leads to ${id}.`
              : `No step beside ${id} that way.`,
        );
      return;
    }
    if (!id) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      openStep(id);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      if (state === "removed") return;
      event.preventDefault();
      event.stopPropagation();
      // The step with the focus, or every chosen step when it is one of them.
      const chosenNow = chosenIds();
      removeMany(chosenNow.includes(id) ? chosenNow : [id]);
      return;
    }
    if (event.key === "c" || event.key === "C") {
      if (state === "removed" || !mayWrite) return;
      event.preventDefault();
      event.stopPropagation();
      const node = nodes.find((one) => one.id === id)?.data.node;
      const start = node
        ? startConnecting(
            id,
            outputs(node),
            nodes,
            edges,
            new Set(nodes.filter((one) => one.data.node.type === "trigger").map((one) => one.id)),
          )
        : undefined;
      if (!start) {
        setSaid(`${id} has no way out to connect.`);
        return;
      }
      setConnecting(start);
      setSaid(connectingWords(start));
    }
  };

  toSend.current = () => ({
    direction,
    ...(description ? { description } : {}),
    nodes: flowNodes,
    edges: flowEdges,
    layout: Object.fromEntries(
      nodes.map((node) => [
        node.id,
        { x: Math.round(node.position.x), y: Math.round(node.position.y) },
      ]),
    ),
  });
  const save = async (): Promise<boolean> => {
    if (state === "removed") return false;
    setProblem(undefined);
    setPathTaken(undefined);
    if (!PATH.test(path)) {
      setProblem(
        "Give the flow a path: lowercase letters, digits, hyphens and underscores, in folders. For example orders/handle.",
      );
      return false;
    }
    return draft.save(state === "new");
  };

  // A flow already saved once is saved again a moment after each change, as the app builder
  // does. One that fails is tried again, waiting longer each time, and given up after five
  // tries until the next change or Retry, so that a lost connection is said, not hidden.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `save` reads the latest state when it runs
  useEffect(() => {
    if (
      !dirty ||
      busy ||
      gaveUp ||
      draft.clashed ||
      state === "new" ||
      state === "repository" ||
      state === "removed"
    )
      return;
    const wait = failures.current === 0 ? 1500 : retryAfter(failures.current);
    const timer = setTimeout(async () => {
      if (await save()) {
        failures.current = 0;
        return;
      }
      failures.current += 1;
      if (failures.current >= 5) setGaveUp(true);
    }, wait);
    return () => clearTimeout(timer);
  }, [dirty, busy, gaveUp, state, nodes, edges, description, draft.clashed]);
  // A change after giving up is worth trying again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change is the reason to try again
  useEffect(() => {
    setGaveUp(false);
  }, [nodes, edges, description]);
  useNavigationGuard(
    dirty,
    `Your changes to ${path || "this new flow"} are not saved. Leave anyway?`,
  );
  // "Saved 12s ago" moves on by itself.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 10_000);
    return () => clearInterval(timer);
  }, []);
  // A test starts at any of the flow's triggers: the manual one when there is one.
  const triggerNodes = nodes.filter((one) => one.data.node.type === "trigger");
  const triggerOf = (id: string | undefined) =>
    triggerNodes.find((one) => one.id === id)?.data.node as
      | { type: string; trigger?: { type?: string; input?: Record<string, unknown> } }
      | undefined;
  const manualId = triggerNodes.find(
    (one) => (one.data.node as { trigger?: { type?: string } }).trigger?.type === "manual",
  )?.id;
  const testFromTrigger =
    testTrigger && triggerNodes.some((one) => one.id === testTrigger)
      ? testTrigger
      : (manualId ?? triggerNodes[0]?.id);
  const chosenTrigger = triggerOf(testFromTrigger);
  /** Takes what a refusal names into the problems. The first that has a step is gone to from the returned `first`. */
  const takeRefusal = (errors: RefusalItem[]) => {
    const flows = settleKinds(splitRefusal(errors).flows, opened ?? path, flowNodes);
    if (flows.length === 0) return undefined;
    const problems = refusalProblems(flows, opened ?? path, flowNodes);
    setRefusal(problems);
    const placed = problems.find((one) => one.node);
    return {
      count: refusedCount(flows),
      ...(placed ? { goToFirst: () => goToProblem(placed) } : {}),
    };
  };
  /** A test run that was refused for the flow's own faults: said by the panel, and listed. */
  const refuseTest = (error: unknown): boolean => {
    const refused = error as ApiError;
    if (refused.status !== 400 || !Array.isArray(refused.fields)) return false;
    const taken = takeRefusal(refused.fields);
    if (!taken) return false;
    setTestRefusal({
      count: taken.count,
      ...(taken.goToFirst ? { goToFirst: taken.goToFirst } : {}),
    });
    return true;
  };
  // Errors are the form's to show, by field. The test runs what is saved, so a change is saved first.
  const runTest = async (input: unknown) => {
    setStartingTest(true);
    try {
      if (dirty && !(await save())) throw new Error("The draft could not be saved. See above.");
      // The run names the sample it was started with, unless what was sent was changed from it.
      const sample = samplesRef.current.find((one) => one.id === testSample);
      const started = await api.post<{ runId: string }>(`${root}/test-runs`, {
        flow: path,
        input,
        ...(sample && sameValue(sample.input, input) ? { sample: sample.id } : {}),
        ...(testFromTrigger && testFromTrigger !== manualId
          ? { triggerNode: testFromTrigger }
          : {}),
        ...(testAll ? { withAllDrafts: true } : {}),
      });
      setRefusal([]);
      setTestRefusal(undefined);
      setTestRunId(started.runId);
      setEditedSinceTest(false);
    } catch (error) {
      // A refusal for what is wrong in the flow is told in its problems, where each goes to its field.
      if (!refuseTest(error)) throw error;
    } finally {
      setStartingTest(false);
    }
  };
  /** Tests again from one step, keeping what came before it in the last test. */
  const testFrom = async (node: string) => {
    if (!live.run) return;
    if (dirty && !(await save())) return;
    try {
      const started = await api.post<{ runId: string }>(`${root}/test-runs`, {
        flow: path,
        testFrom: { flowRunId: live.run.id, node },
        ...(testAll ? { withAllDrafts: true } : {}),
      });
      setTestRunId(started.runId);
      setEditedSinceTest(false);
      setTesting(true);
    } catch (error) {
      if (refuseTest(error)) setTesting(true);
      else notify.error(error);
    }
  };
  const testBlocked =
    triggerNodes.length === 0
      ? "Add a trigger: a test starts where the flow would."
      : state === "new"
        ? "Save the flow first."
        : undefined;
  // ⌘Z undoes, ⇧⌘Z and Ctrl+Y redo, except while typing in a field, which keeps its own.
  useShortcut("undo", undo);
  useShortcut("redo", redo);
  // ⌘S saves now, rather than a moment after the last change.
  useShortcut("save", () => {
    if (state !== "repository") void save();
  });
  const shown = testing ? live.run : undefined;
  // What the run did at each node, and which connections it went down, as the run recorded it.
  const reading = useMemo(
    () =>
      shown
        ? readRun(
            shown,
            nodes.map((one) => one.id),
            edges,
          )
        : undefined,
    [shown, nodes, edges],
  );
  const nodeRuns = useMemo(
    () =>
      new Map(
        [...(reading?.steps ?? [])].map(([id, step]) => [
          id,
          { state: step.state, ...(took(step) ? { took: took(step) as string } : {}) },
        ]),
      ),
    [reading],
  );
  // The connections the test went down are drawn strong, the others it did not take dashed and
  // muted: the one drawing every canvas uses. Only how they are drawn, never saved.
  const drawn = useMemo(() => drawnEdges(edges, reading?.routes), [edges, reading]);
  // What is wrong with each step, for its card; the card and its accessible name say so.
  const problemsByNode = useMemo(() => {
    const byNode = new Map<string, string[]>();
    for (const one of found) {
      if (one.node) byNode.set(one.node, [...(byNode.get(one.node) ?? []), one.message]);
    }
    return byNode;
  }, [found]);
  const shownNodes = useMemo(
    () =>
      nodes.map((one) => {
        const ran = nodeRuns.get(one.id);
        return {
          ...one,
          ariaLabel: [
            cardName(
              one.id,
              one.data.node,
              subtitleOf(one.data.node, looks.get(String(one.data.node.script ?? ""))?.label),
              problemsByNode.get(one.id) ?? [],
            ),
            reading ? (ran ? stateLabel(ran.state) : "not reached") : "",
          ]
            .filter(Boolean)
            .join(", "),
        };
      }),
    [nodes, looks, problemsByNode, nodeRuns, reading],
  );
  const keyConnect = useMemo(
    () =>
      connecting
        ? {
            source: connecting.source,
            port: connecting.ports[connecting.port]?.id ?? "next",
            ...(connecting.phase === "target"
              ? { target: connecting.targets[connecting.target] }
              : {}),
          }
        : undefined,
    [connecting],
  );
  // The `+` on a connection opens the list of steps to add, for that connection.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openPickerAt only reads the canvas's box
  const edgeActions = useMemo(
    () => ({
      canAdd: !testing && state !== "removed",
      add: (edge: string, from?: HTMLElement) => {
        opener.current = from ?? null;
        setBetween(edge);
        openPickerAt(from);
      },
    }),
    [testing, state],
  );
  const previewSource = useMemo(
    () => ({
      root,
      flowRun: testRunId,
      flow: state === "new" ? undefined : path,
      version: live.run ? `${live.run.id}:${live.run.status}:${live.run.steps.length}` : "",
    }),
    [root, testRunId, state, path, live.run],
  );

  // The samples kept for the start being tested, and for the start the shown run began at: the
  // banner names the sample the run recorded it was started with.
  const savedPath = state === "new" ? undefined : path;
  const { samples, reload: reloadSamples } = useFlowSamples(root, savedPath, testFromTrigger);
  const { samples: ranSamples } = useFlowSamples(root, savedPath, live.run?.triggerNode);
  samplesRef.current = samples;
  const bannerSample = sampleOf(live.run, ranSamples);
  // The test form starts from the run on screen, after a reload too: its start and its sample.
  const shownRun = live.run;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per run shown, not per read of it
  useEffect(() => {
    if (!shownRun) return;
    setTestTrigger(shownRun.triggerNode);
    setTestSample(shownRun.trigger.sample);
  }, [shownRun?.id]);

  if (!loaded) return problem ? <Notice tone="danger">{problem}</Notice> : <Loading />;

  const node = chosen?.data.node;
  /** What the chosen step offers to connect: the same list the canvas draws its dots from. */
  const ports = node ? outputs(node) : [];
  /** The panel's way to say where the chosen step goes: the same connections a drag makes. */
  const connections = (
    section: "next" | "where" | "fails",
    describe?: Parameters<typeof ConnectionsBody>[0]["describe"],
  ) =>
    chosen && node ? (
      <ConnectionsBody
        section={section}
        {...(describe ? { describe } : {})}
        id={chosen.id}
        ports={ports}
        targets={nodes
          .filter((one) => one.id !== chosen.id && one.data.node.type !== "trigger")
          .map((one) => ({
            id: one.id,
            kind:
              FLOW_STEPS[one.data.node.type as keyof typeof FLOW_STEPS]?.label ??
              one.data.node.type,
          }))}
        leaving={(handle) =>
          edges
            .filter((edge) => edge.source === chosen.id && (edge.sourceHandle ?? "next") === handle)
            .map((edge) => edge.target)
        }
        onConnect={(handle, target, replacing) =>
          connect(
            { source: chosen.id, sourceHandle: handle, target, targetHandle: null },
            replacing,
          )
        }
        onDisconnect={(handle, target) => disconnect(chosen.id, handle, target)}
      />
    ) : null;
  const expression = (
    label: string,
    key: string,
    hint?: string,
    // `keepEmpty`: an emptied field stays in its mode, and is said to be unfinished.
    { keepEmpty = false, required = false }: { keepEmpty?: boolean; required?: boolean } = {},
  ) =>
    chosen && node ? (
      <CelField
        name={key}
        field={key}
        label={label}
        expect={key === "items" ? "list" : undefined}
        required={required}
        value={(node[key] as string | undefined) ?? ""}
        hint={hint}
        // A foreach's input and flow are worked out for each item: the preview takes the first.
        items={
          node.type === "foreach" && key !== "items"
            ? ((node.items as string | undefined) ?? undefined)
            : undefined
        }
        onChange={(value) =>
          update(chosen.id, { [key]: value === "" && !keepEmpty ? undefined : value })
        }
      />
    ) : null;

  const saveState = dirty
    ? draft.clashed
      ? "Not saved: someone else saved this flow"
      : state === "new" || state === "repository"
        ? "Not saved"
        : gaveUp
          ? "Could not save."
          : failures.current > 0
            ? "Could not save. Trying again…"
            : "Saving…"
    : savedAt
      ? `Draft saved ${ago(savedAt)}`
      : "";

  const keepViewport = (viewport: Viewport) => {
    if (!path) return;
    try {
      sessionStorage.setItem(`vx-viewport:${path}`, JSON.stringify(viewport));
    } catch {
      // Without storage the canvas fits the flow next time.
    }
  };
  // The canvas beside the chosen step's settings; the test run, when open, below both.
  const canvasPane = (
    <div
      ref={paneBox}
      className={`relative flex flex-1 flex-col ${docked ? "min-h-[28rem] lg:min-h-[16rem]" : "min-h-0"}`}
    >
      <div className="absolute top-3 left-3 z-10 flex flex-col gap-2">
        <Button
          data-add-step
          variant="primary"
          size="small"
          aria-expanded={adding}
          aria-keyshortcuts="A"
          data-picker-opener
          disabled={!canAdd}
          title={
            state === "removed"
              ? "This flow is waiting to be removed."
              : !mayWrite
                ? "You need permission to change this workspace's flows."
                : undefined
          }
          onClick={(event) => (adding ? closePicker(false) : openFromButton(event.currentTarget))}
        >
          <Plus aria-hidden="true" size={14} /> Add step
          <span
            aria-hidden="true"
            className="rounded-control bg-surface px-1 text-meta text-ink-muted"
          >
            A
          </span>
        </Button>
      </div>
      <StepPicker
        open={adding && canAdd}
        onClose={closePicker}
        place={place}
        scripts={scriptEntries}
        scriptsState={scripts.error ? "failed" : scripts.data ? "ready" : "loading"}
        onRetry={scripts.reload}
        builtIn={builtInEntries}
        builtInState={core.error ? "failed" : core.data ? "ready" : "loading"}
        onRetryBuiltIn={core.reload}
        stepName={stepNameFor}
        hasManualStart={nodes.some(
          (one) => (one.data.node as { trigger?: { type?: string } }).trigger?.type === "manual",
        )}
        mayWriteScripts={mayWrite}
        taken={scriptPaths}
        anchor={pickerAt}
        onPick={(step) => {
          add(step);
        }}
        onNewScript={makeNewScript}
        onDrop={(step, at) => {
          add(step, { at: canvas?.screenToFlowPosition(at) ?? { x: 0, y: 0 } });
          closePicker(false);
        }}
      />
      <ContextMenu
        className="flex min-h-0 flex-1 flex-col"
        items={menuItems()}
        onOpen={(target) =>
          setMenuOn(target?.closest<HTMLElement>(".react-flow__node")?.dataset.id ?? undefined)
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys of the cards inside it, which hold the focus */}
        <div
          ref={canvasBox}
          className={`flex min-h-0 flex-1 flex-col bg-sunken ${gliding ? "vx-gliding" : ""}`}
          data-testid="flow-canvas"
          onKeyDownCapture={onCanvasKey}
          onBlur={(event) => {
            // A connection by keyboard ends when the focus leaves the canvas.
            if (connecting && !event.currentTarget.contains(event.relatedTarget as Node | null))
              setConnecting(undefined);
          }}
        >
          {connecting ? (
            <p
              aria-hidden="true"
              className="pointer-events-none absolute top-3 right-3 left-36 z-10 m-0 rounded-control border border-action bg-raised px-3 py-2 text-meta text-ink shadow-overlay max-sm:top-14 max-sm:left-3"
            >
              {connectingWords(connecting)}
            </p>
          ) : null}
          <Appear
            open={testing && (testRunId !== undefined || startingTest || live.error !== undefined)}
            className="flex shrink-0 justify-start p-2 max-sm:pt-12 sm:pl-32 transition-[opacity,translate] motion-base data-[ending-style]:-translate-y-1 data-[starting-style]:-translate-y-1 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
          >
            <RunBanner
              root={root}
              link={link}
              run={live.run}
              error={live.error}
              reconnecting={live.reconnecting}
              saving={startingTest}
              reading={testRunId !== undefined && live.run === undefined}
              changed={editedSinceTest && live.run !== undefined}
              sample={bannerSample}
              mayRun={mayTest}
              onClose={() => setTesting(false)}
              onRunAgain={() =>
                document.querySelector<HTMLFormElement>("[data-test-form] form")?.requestSubmit()
              }
              onChanged={live.refresh}
            />
          </Appear>
          <div className="relative min-h-0 flex-1">
            <CanvasDirection.Provider value={direction}>
              <NodeLooks.Provider value={looks}>
                <NodeProblems.Provider value={problemsByNode}>
                  <EdgeActions.Provider value={edgeActions}>
                    <KeyConnect.Provider value={keyConnect}>
                      <NodeRuns.Provider value={nodeRuns}>
                        <NodeUnreached.Provider value={reading?.notReached ?? NO_NODES}>
                          <ReactFlow
                            nodes={shownNodes}
                            edges={drawn}
                            nodeTypes={nodeTypes}
                            edgeTypes={edgeTypes}
                            onNodesChange={(changeset) => {
                              const changes = changeset.toArray();
                              const gone = changes.filter((change) => change.type === "remove");
                              if (gone.length > 0) {
                                history.record("Remove a step");
                                focusAfterRemoving(
                                  new Set(gone.map((one) => (one as { id: string }).id)),
                                );
                              }
                              onNodesChange(changeset);
                              if (gone.length > 0)
                                saidRemoved(
                                  gone.length === 1
                                    ? (gone[0] as { id: string }).id
                                    : plural(gone.length),
                                );
                              if (
                                changes.some(
                                  (change) =>
                                    change.type === "position" || change.type === "remove",
                                )
                              )
                                touch();
                            }}
                            onEdgesChange={(changeset) => {
                              const removes = changeset
                                .toArray()
                                .some((change) => change.type === "remove");
                              if (removes) history.record("Remove a connection");
                              onEdgesChange(changeset);
                              if (removes) touch();
                            }}
                            onConnect={connect}
                            // A flow drafted for removal is read, not changed.
                            nodesDraggable={state !== "removed"}
                            nodesConnectable={state !== "removed"}
                            edgesReconnectable={state !== "removed"}
                            deleteKeyCode={state === "removed" ? null : ["Backspace", "Delete"]}
                            // A tap on a step opens its settings again, after the sheet was closed.
                            onNodeClick={(_, node) => {
                              if (!docked) {
                                setSheet((was) => (was === "closed" ? "half" : was));
                                reveal(node.id);
                              }
                            }}
                            // A drag is one step to undo, however far it went.
                            onNodeDragStart={() => history.record("Move a step")}
                            onSelectionDragStart={() => history.record("Move steps")}
                            onSelectionChange={({ nodes: picked }) => {
                              if (restoring.current && picked.length === 0) return;
                              setSelected(picked[0]?.id);
                            }}
                            onInit={setCanvas}
                            // Where the canvas was left, this session, or the whole flow in view.
                            {...(kept ? { defaultViewport: kept } : {})}
                            fitViewOptions={FIT}
                            onMoveEnd={(_, viewport) => keepViewport(viewport)}
                            maxZoom={1.5}
                            minZoom={0.2}
                            proOptions={{ hideAttribution: false }}
                            // The canvas takes its colors from the kit's tokens, and its own light and dark
                            // from the console's look, not the system's (which xyflow 13 would follow).
                            style={CANVAS_COLORS}
                            forceColorMode={look}
                            // The canvas can be focused, so its menu (fit, paste, select all) is open to the keyboard.
                            tabIndex={0}
                            aria-label="The flow"
                            className="focus-visible:outline-offset-[-2px]"
                          >
                            <Background />
                            <Controls onFitView={() => fitFlow(glide(200))}>
                              {testing ? null : (
                                <MiniMapToggle shown={mapShown} onChange={setMapShown} />
                              )}
                            </Controls>
                            {/* With the test panel open the canvas is short, and on a phone it is small: the map would cover the graph. */}
                            {testing ? null : <FlowMiniMap className={miniMapClass(mapShown)} />}
                          </ReactFlow>
                        </NodeUnreached.Provider>
                      </NodeRuns.Provider>
                    </KeyConnect.Provider>
                  </EdgeActions.Provider>
                </NodeProblems.Provider>
              </NodeLooks.Provider>
            </CanvasDirection.Provider>
          </div>
        </div>
      </ContextMenu>
      {/* What the keyboard on the canvas did, said to a screen reader. */}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
  const inspectorPane = (
    <aside
      ref={inspector}
      aria-label="The chosen step"
      onKeyDown={(event) => {
        // Escape in a step's settings goes back to the step on the canvas; the sheet closes by it too.
        if (!docked || event.key !== "Escape" || event.defaultPrevented) return;
        if (
          (event.target as Element).closest?.(
            '[role="listbox"], [role="combobox"][aria-expanded="true"], .monaco-editor',
          )
        )
          return;
        backToStep();
      }}
      className={`flex min-h-0 flex-1 flex-col gap-3 bg-surface p-4 ${
        docked ? "overflow-y-auto border-line lg:border-l" : ""
      }`}
    >
      <ExpressionPreview.Provider value={previewSource}>
        <FlowScopeContext.Provider value={flowScope}>
          <fieldset
            disabled={state === "removed"}
            // The chosen step's drawer: its kinds' colours show, chips included (#218).
            {...(chosen && node && chosenIds().length <= 1 ? LIT : {})}
            className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
          >
            {chosenIds().length > 1 ? (
              <section aria-label="The chosen steps" className="flex flex-col gap-3">
                <h2 className="m-0 text-title">{plural(chosenIds().length)} chosen</h2>
                <p className="m-0 font-mono text-code text-ink-muted">{chosenIds().join(", ")}</p>
                <p className="m-0 text-meta text-ink-muted">
                  Drag one to move them all. Copy them with {formatCombo("Mod+C")} to paste here or
                  in another flow; references between them follow their new names.
                </p>
                <span className="flex flex-wrap gap-2">
                  <Button
                    size="small"
                    onClick={() => duplicate(chosenIds())}
                    keys={keysOf("flow.duplicate")}
                    tooltip="Duplicate"
                  >
                    Duplicate
                  </Button>
                  <Button size="small" variant="danger" onClick={() => removeMany(chosenIds())}>
                    Remove {plural(chosenIds().length)}
                  </Button>
                </span>
              </section>
            ) : chosen && node ? (
              <>
                <InspectorHeader
                  type={node.type}
                  state={
                    shown?.steps.find((one) => one.node === chosen.id && one.item === "")?.state
                  }
                >
                  <NameField key={chosen.id} id={chosen.id} rename={rename} />
                </InspectorHeader>
                <StepSections
                  type={node.type}
                  ports={ports}
                  {...(node.type === "script" && node.script
                    ? {
                        headings: {
                          input: {
                            title: `What ${String(node.script)} takes`,
                            note: "From the script's input types",
                          },
                        },
                      }
                    : node.type === "subflow" &&
                        node.flowFrom === undefined &&
                        typeof node.flow === "string" &&
                        node.flow
                      ? {
                          headings: {
                            input: {
                              title: `What ${node.flow} takes`,
                              note: "From its manual start",
                            },
                          },
                        }
                      : {})}
                  bodies={{
                    runs: (
                      <>
                        {shown ? (
                          <StepRun
                            run={shown}
                            node={chosen.id}
                            type={node.type}
                            root={root}
                            declared={
                              (node.type === "script"
                                ? contracts.data?.scripts.find(
                                    (one) => one.path === String(node.script),
                                  )?.output
                                : stepOutputSchema(node as never)) as
                                | Record<string, unknown>
                                | undefined
                            }
                            maySave={maySaveSample}
                            onTestFrom={mayTest ? testFrom : undefined}
                            onSaved={reloadSamples}
                          />
                        ) : null}
                        <RunsNote
                          type={node.type}
                          root={root}
                          link={link}
                          script={
                            node.type === "script"
                              ? ((node.script as string | undefined) ?? "")
                              : undefined
                          }
                          core={
                            node.type === "script" && String(node.script).startsWith("core/")
                              ? specs.get(String(node.script))
                              : undefined
                          }
                          back={
                            state === "new" || !pathNow.current
                              ? undefined
                              : { flow: pathNow.current, step: chosen.id }
                          }
                        />
                        {node.type === "trigger" ? (
                          <StartPanel
                            id={chosen.id}
                            flow={path}
                            trigger={node.trigger as StartSettings}
                            onChange={(trigger) =>
                              update(chosen.id, { trigger: trigger as FlowNode["trigger"] })
                            }
                            root={root}
                            nodes={flowNodes}
                            edges={flowEdges}
                            context={startContext}
                            contracts={contracts.data}
                            contractsLoading={!contracts.error}
                            eventOptions={eventOptions}
                            webhookSources={ofKind("trigger_source", "webhook")}
                            pollSources={ofKind("trigger_source", "poll")}
                            secrets={secretOptions}
                            shelf={
                              shelves.current.get(chosen.id) ??
                              shelves.current.set(chosen.id, new Map()).get(chosen.id) ??
                              new Map()
                            }
                            unsaved={unsavedSchemas.current}
                            isNew={addedIds.current.has(chosen.id)}
                            onStep={choose}
                          />
                        ) : null}
                        {node.type === "script" ? (
                          <ComboboxField
                            field="script"
                            label="Script"
                            options={stepScripts}
                            value={(node.script as string | undefined) || undefined}
                            onChange={(script) => {
                              // The inputs the new script does not take are dropped, and the panel says which.
                              const left = changedScript(node, script ?? "", specs);
                              const gone = Object.keys(
                                (node.inputs as Record<string, string> | undefined) ?? {},
                              ).filter(
                                (name) =>
                                  !(left.inputs && name in (left.inputs as Record<string, string>)),
                              );
                              setDropped(
                                gone.length > 0 ? { step: chosen.id, names: gone } : undefined,
                              );
                              update(chosen.id, left);
                            }}
                          />
                        ) : null}
                        {node.type === "foreach" ? (
                          <ForeachRuns
                            key={chosen.id}
                            node={node}
                            scripts={stepScripts}
                            flows={flowOptions}
                            child={child}
                            link={link}
                            scriptNote={
                              node.script ? (
                                <RunsNote
                                  type="foreach"
                                  sentence={false}
                                  root={root}
                                  link={link}
                                  script={String(node.script)}
                                  core={
                                    String(node.script).startsWith("core/")
                                      ? specs.get(String(node.script))
                                      : undefined
                                  }
                                  back={
                                    state === "new" || !pathNow.current
                                      ? undefined
                                      : { flow: pathNow.current, step: chosen.id }
                                  }
                                />
                              ) : null
                            }
                            onChange={(change) => update(chosen.id, change)}
                          />
                        ) : null}
                        {node.type === "subflow" ? (
                          <SubflowRuns
                            node={node}
                            options={flowOptions}
                            child={child}
                            link={link}
                            onChange={(change) => update(chosen.id, change)}
                          />
                        ) : null}
                        {node.type === "respond" ? (
                          <AnswerRunsNote
                            starts={nodes
                              .filter(
                                (one) =>
                                  (one.data.node as { trigger?: { type?: string } }).trigger
                                    ?.type === "webhook",
                              )
                              .map((one) => ({
                                id: one.id,
                                waits:
                                  (one.data.node as { trigger?: { respond?: string } }).trigger
                                    ?.respond === "flow",
                              }))}
                            onChoose={choose}
                          />
                        ) : null}
                        {node.type === "branch" ? (
                          <CasesEditor
                            cases={(node.cases as { name: string; when: string }[]) ?? []}
                            took={reading?.steps.get(chosen.id)?.outputName ?? null}
                            onChange={(cases, renamed) => {
                              update(chosen.id, { cases });
                              // A renamed case's connection leaves it under its new name, and a
                              // removed case takes its connection with it, in the same step to undo.
                              setEdges((before) => followCases(before, chosen.id, cases, renamed));
                            }}
                          />
                        ) : null}
                      </>
                    ),
                    input: (
                      <>
                        {node.type === "approval" ? (
                          <ApprovalInput
                            node={node}
                            onChange={(change) => update(chosen.id, change)}
                          />
                        ) : null}
                        {node.type === "foreach" ? (
                          <ForeachInput
                            key={chosen.id}
                            node={node}
                            spec={node.script ? specs.get(String(node.script)) : undefined}
                            child={child}
                            onChange={(change) => update(chosen.id, change)}
                          />
                        ) : null}
                        {node.type === "subflow" ? (
                          <ChildInput
                            key={chosen.id}
                            node={node}
                            child={child}
                            onChange={(input) => update(chosen.id, { input })}
                          />
                        ) : null}
                        {node.type === "set" ? (
                          <SetValues
                            key={chosen.id}
                            step={chosen.id}
                            values={(node.values as Record<string, string>) ?? {}}
                            onChange={(values) => update(chosen.id, { values })}
                          />
                        ) : null}
                        {node.type === "delay" ? (
                          <WaitInput
                            key={chosen.id}
                            node={node}
                            onChange={(change) => {
                              update(chosen.id, change);
                              // A wait for a time cannot fail: its failure path goes, in the same step to undo.
                              if ("until" in change && change.until === undefined)
                                setEdges((before) =>
                                  before.filter(
                                    (edge) =>
                                      !(edge.source === chosen.id && edge.sourceHandle === "error"),
                                  ),
                                );
                            }}
                          />
                        ) : null}
                        {node.type === "respond" ? (
                          <AnswerInput
                            key={chosen.id}
                            node={node}
                            onChange={(change) => update(chosen.id, change)}
                          />
                        ) : null}
                        {node.type === "fail" ? (
                          <FailInput
                            message={(node.message as string | undefined) ?? ""}
                            onChange={(message) => update(chosen.id, { message })}
                          />
                        ) : null}
                        {node.type === "script" && specs.has(String(node.script)) ? (
                          <ScriptInputs
                            node={node}
                            spec={specs.get(String(node.script)) as PickableNode}
                            choices={pickChoices}
                            dropped={dropped?.step === chosen.id ? dropped.names : undefined}
                            onChange={(change) => update(chosen.id, change)}
                          />
                        ) : node.type === "script" ? (
                          expression(
                            "Input",
                            "input",
                            "An expression. trigger is what started the flow, steps.<name>.output what a step gave.",
                          )
                        ) : null}
                      </>
                    ),
                    who:
                      node.type === "approval" ? (
                        <ApprovalWho
                          root={root}
                          node={node}
                          onChange={(change) => update(chosen.id, change)}
                        />
                      ) : null,
                    uses:
                      (node.type === "script" || node.type === "foreach") && node.script ? (
                        <ReachesFields
                          root={root}
                          script={String(node.script)}
                          takes={specs.get(String(node.script))?.takes ?? []}
                          value={node.with as Parameters<typeof ReachesFields>[0]["value"]}
                          choices={{
                            connections: pickChoices.connection,
                            tables: pickChoices.table,
                            events: pickChoices.event,
                          }}
                          onChange={(grants) => update(chosen.id, { with: grants })}
                        />
                      ) : null,
                    arrives:
                      node.type === "join" ? (
                        <JoinArrivals
                          ran={reading !== undefined}
                          arrivals={edges
                            .filter((edge) => edge.target === chosen.id)
                            .map((edge) => {
                              const from = nodes.find((one) => one.id === edge.source);
                              const handle = edge.sourceHandle ?? "next";
                              return {
                                from: edge.source,
                                kind:
                                  FLOW_STEPS[from?.data.node.type as keyof typeof FLOW_STEPS]
                                    ?.label ?? "Step",
                                by:
                                  handle === "next"
                                    ? undefined
                                    : handle === "error"
                                      ? "when it fails"
                                      : handle.replace(/^case:/, ""),
                                route: reading?.routes.get(edge.id),
                              };
                            })}
                        />
                      ) : null,
                    next: (
                      <>
                        {connections("next")}
                        {node.type === "set" ? (
                          <GivesNote root={root} node={node} lead="It gives" />
                        ) : null}
                        {node.type === "foreach" ? (
                          <>
                            <GivesNote
                              root={root}
                              node={node}
                              lead="It gives"
                              untyped="a list; what each item gives is not declared"
                            />
                            <ForeachGivesWords node={node} />
                          </>
                        ) : null}
                        {node.type === "subflow" ? (
                          <GivesNote
                            root={root}
                            node={node}
                            lead={`It gives what ${node.flowFrom === undefined && node.flow ? String(node.flow) : "the flow"} ends with`}
                            untyped={
                              node.flowFrom !== undefined
                                ? "not known: the flow is chosen by the data"
                                : "not declared, so it is not typed. A flow declares it with its output schema"
                            }
                          />
                        ) : null}
                        {node.type === "respond" ? (
                          <p className="m-0 text-meta text-ink-muted">
                            It gives status and whether this was the first answer (answered).
                          </p>
                        ) : null}
                        {node.type === "delay" || node.type === "join" ? (
                          <p className="m-0 text-meta text-ink-muted">It gives nothing.</p>
                        ) : null}
                      </>
                    ),
                    where:
                      node.type === "approval" ? (
                        <>
                          {connections(
                            "where",
                            describeOutcome(node, (handle) =>
                              edges.some(
                                (edge) =>
                                  edge.source === chosen.id &&
                                  (edge.sourceHandle ?? "next") === handle,
                              ),
                            ),
                          )}
                          <ApprovalOutcomesNote node={node} />
                        </>
                      ) : (
                        connections("where")
                      ),
                    fails:
                      node.type === "approval" ? (
                        <>
                          {connections("fails")}
                          <p className="m-0 text-meta text-ink-muted">{APPROVAL_FAILS_NOTE}</p>
                        </>
                      ) : (
                        <>
                          {connections("fails")}
                          {node.type === "foreach" ? <ForeachFailsWords node={node} /> : null}
                          {node.type === "subflow" ? (
                            <p className="m-0 text-meta text-ink-muted">
                              The flow it runs failing fails this step.
                            </p>
                          ) : null}
                          {node.type === "delay" ? (
                            <p className="m-0 text-meta text-ink-muted">
                              When the expression does not give a date and time, or gives one more
                              than 30 days away.
                            </p>
                          ) : null}
                        </>
                      ),
                  }}
                />
                {node.type === "script" || node.type === "foreach" ? (
                  <StepOptionsRow
                    key={chosen.id}
                    kind={node.type}
                    name={chosen.id}
                    node={node as StepOptionsSettings}
                    script={scriptLimitsOf(
                      node.script ? specs.get(String(node.script)) : undefined,
                    )}
                    runsScript={node.type === "script" || runsWhat(node) === "script"}
                    onChange={(change) => update(chosen.id, change)}
                  />
                ) : null}
                <div className="mt-auto">
                  <Button variant="danger" onClick={() => remove(chosen.id)}>
                    Remove this step
                  </Button>
                </div>
              </>
            ) : (
              <ThisFlow
                root={root}
                link={link}
                path={opened}
                description={description}
                maxDescription={MAX_DESCRIPTION}
                onDescription={(value) => {
                  history.record("Change the description", "description");
                  setDescription(value);
                  touch();
                }}
                problems={found}
                onGoToProblem={goToProblem}
                starts={{
                  body: { nodes: flowNodes, edges: flowEdges } as never,
                  context: startContext,
                  onStep: choose,
                }}
              />
            )}
          </fieldset>
        </FlowScopeContext.Provider>
      </ExpressionPreview.Provider>
    </aside>
  );
  // The test run's form and steps: under the canvas on a laptop, in the sheet on a phone or a tablet.
  const testPanel = (
    <FlowTestPanel
      path={path}
      schema={chosenTrigger?.trigger?.type === "manual" ? chosenTrigger.trigger.input : undefined}
      triggers={triggerNodes.map((one) => ({
        node: one.id,
        label: `${one.id} (${(one.data.node as { trigger?: { type?: string } }).trigger?.type ?? "trigger"})`,
      }))}
      trigger={testFromTrigger}
      onTrigger={setTestTrigger}
      blocked={testBlocked}
      run={live.run}
      error={live.error}
      refused={testRefusal}
      samples={samples}
      sample={testSample}
      onSample={setTestSample}
      onRun={runTest}
      withAll={testAll}
      onWithAll={setTestAll}
      onChoose={(id) => {
        if (!docked) return choose(id);
        setSelected(id);
        setNodes((before) => before.map((one) => ({ ...one, selected: one.id === id })));
      }}
      onClose={() => {
        setTesting(false);
        if (!docked) setSheet("closed");
      }}
    />
  );
  /** On a narrow screen the sheet holds the test run while one is open and no step is chosen. */
  const sheetHoldsTest = !docked && testing && !chosen && chosenIds().length <= 1;
  // Side by side on a laptop; below it the canvas has the frame, and the settings are a sheet over its foot.
  const editor = docked ? (
    <SplitPane
      id="flow-editor"
      label="Resize the canvas and the step's settings"
      className="min-h-0 flex-1"
      initial={70}
      collapsible="second"
      minFirst={320}
      minSecond={280}
      paneLabels={{ first: "the canvas", second: "the step's settings" }}
      first={canvasPane}
      second={inspectorPane}
    />
  ) : (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-clip">
      {canvasPane}
      <BottomSheet
        size={sheet}
        onSize={setSheet}
        label="The step's settings"
        title={
          chosenIds().length > 1 ? (
            `${plural(chosenIds().length)} chosen`
          ) : chosen ? (
            <span className="font-mono">{chosen.id}</span>
          ) : sheetHoldsTest ? (
            "The test run"
          ) : (
            "This flow"
          )
        }
        headingRef={sheetHeading}
        onClose={() => {
          // Back to the step it was opened from, still chosen; or to the canvas.
          const id = selected;
          requestAnimationFrame(() => {
            if (id && stepElement(id)) focusStep(id);
            else canvasBox.current?.querySelector<HTMLElement>(".react-flow")?.focus();
          });
        }}
      >
        {sheetHoldsTest ? testPanel : inspectorPane}
      </BottomSheet>
    </div>
  );

  // What the header holds beside Test run, Save draft and Deploy: on a phone it folds into a menu (#159).
  const foldable = (
    <>
      <fieldset aria-label="Which way the flow is drawn" className="m-0 flex gap-1 border-0 p-0">
        {(
          [
            ["vertical", "Top to bottom"],
            ["horizontal", "Left to right"],
          ] as const
        ).map(([one, words]) => (
          <Button
            key={one}
            size="small"
            variant={direction === one ? "secondary" : "quiet"}
            aria-pressed={direction === one}
            disabled={state === "removed"}
            onClick={() => changeDirection(one)}
          >
            {words}
          </Button>
        ))}
      </fieldset>
      <Button
        size="small"
        disabled={state === "removed"}
        onClick={() => {
          history.record("Tidy up");
          tidy(direction);
        }}
      >
        Tidy up
      </Button>
      {opened && state !== "new" && state !== "removed" ? (
        <ResourceIdentity
          root={root}
          link={link}
          label="Name and path"
          row={{
            path: opened,
            kind: "flow",
            ownership: state === "repository" ? "code" : "ui",
          }}
          unsaved={dirty}
          onDone={(next) => {
            if (next !== opened) navigate(`${link}/flows/edit/${next}`);
            else setState("draft");
          }}
        />
      ) : null}
      {opened && state !== "new" && state !== "removed" ? (
        <RemoveDraftButton
          root={root}
          kind="flow"
          path={opened}
          noun="flow"
          state={state}
          size="small"
          disabled={busy}
          onDone={(did) => navigate(`${link}/${did === "discarded" ? "flows" : "changes"}`)}
        />
      ) : null}
    </>
  );
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="border-line border-b px-4 py-2 md:px-5">
        <PageHeader
          compact
          mono={Boolean(opened)}
          title={opened ? path : "New flow"}
          state={
            <>
              {state === "removed" ? (
                <StatePill state="draft">Removing</StatePill>
              ) : (
                <StatePill
                  state={
                    state === "repository" || (state === "deployed" && !dirty) ? state : "draft"
                  }
                />
              )}
              {found.length > 0 ? (
                <button
                  type="button"
                  aria-label={problemCount(found.length).label}
                  onClick={goToNextProblem}
                  className="flex cursor-pointer items-center gap-1 rounded-inner bg-transparent px-1 text-meta text-attention hover:bg-attention-soft"
                >
                  <TriangleAlert aria-hidden="true" size={14} /> {problemCount(found.length).text}
                </button>
              ) : null}
              <span
                role="status"
                className={`text-meta ${gaveUp || draft.clashed || failures.current > 0 ? "text-danger" : "text-ink-subtle"}`}
              >
                {saveState}
              </span>
              {gaveUp ? (
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() => {
                    failures.current = 0;
                    setGaveUp(false);
                  }}
                >
                  Retry
                </Button>
              ) : null}
            </>
          }
          actions={
            <>
              {roomy ? (
                foldable
              ) : (
                <Popover
                  title="More"
                  titleHidden
                  align="end"
                  trigger={
                    <Button
                      size="small"
                      variant="quiet"
                      aria-label="More: this flow, its direction and tidy up"
                    >
                      <Ellipsis aria-hidden="true" size={16} />
                    </Button>
                  }
                >
                  <div className="flex flex-col items-start gap-3 p-1">
                    <Button
                      size="small"
                      onClick={() => {
                        setSelected(undefined);
                        setNodes((before) =>
                          before.map((one) => (one.selected ? { ...one, selected: false } : one)),
                        );
                        setSheet("half");
                        requestAnimationFrame(() =>
                          requestAnimationFrame(() => sheetHeading.current?.focus()),
                        );
                      }}
                    >
                      This flow
                    </Button>
                    <div className="flex flex-wrap items-center gap-2">{foldable}</div>
                  </div>
                </Popover>
              )}
              <Button
                size="small"
                variant="quiet"
                aria-label="Undo"
                title={history.undoLabel ? `Undo: ${history.undoLabel}` : "Nothing to undo"}
                keys={keysOf("undo")}
                disabled={!history.undoLabel}
                onClick={undo}
              >
                <Undo2 aria-hidden="true" size={14} />
              </Button>
              <Button
                size="small"
                variant="quiet"
                aria-label="Redo"
                title={history.redoLabel ? `Redo: ${history.redoLabel}` : "Nothing to redo"}
                keys={keysOf("redo")}
                disabled={!history.redoLabel}
                onClick={redo}
              >
                <Redo2 aria-hidden="true" size={14} />
              </Button>
              <Button
                size="small"
                aria-pressed={testing}
                onClick={() => {
                  if (docked) return setTesting((on) => !on);
                  // On a phone the test run is in the sheet: Test opens it there, and closes it from there.
                  if (testing && sheetHoldsTest && sheet !== "closed") {
                    setTesting(false);
                    setSheet("closed");
                    return;
                  }
                  setTesting(true);
                  setSelected(undefined);
                  setNodes((before) =>
                    before.map((one) => (one.selected ? { ...one, selected: false } : one)),
                  );
                  setSheet("half");
                }}
              >
                <Play aria-hidden="true" size={14} /> Test
              </Button>
              {opened && state === "removed" ? (
                <RemoveDraftButton
                  root={root}
                  kind="flow"
                  path={opened}
                  noun="flow"
                  state="removed"
                  size="small"
                  onDone={() => setAgain((n) => n + 1)}
                />
              ) : null}
              {!roomy && state === "draft" && !dirty && path ? null : (
                <Button
                  size="small"
                  variant={state === "draft" && !dirty ? "secondary" : "primary"}
                  disabled={busy || state === "removed" || (!dirty && state !== "new")}
                  onClick={() => void save()}
                >
                  Save draft
                </Button>
              )}
              {state === "draft" && !dirty && path ? (
                <DeployMenu
                  root={root}
                  link={link}
                  path={path}
                  disabled={busy}
                  onDeployed={() => setState("deployed")}
                  onRefused={takeRefusal}
                />
              ) : null}
            </>
          }
          after={
            opened ? undefined : (
              <div className="flex flex-wrap items-end gap-4">
                <div className="w-56">
                  <TextField
                    name="path"
                    label="Path"
                    value={path}
                    placeholder="orders/handle"
                    {...(pathTaken ? { error: pathTaken } : {})}
                    onChange={(value) => {
                      setPathTaken(undefined);
                      setPath(value);
                    }}
                  />
                </div>
                <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
                  <legend className="mb-1 text-body-sm font-medium">Start from</legend>
                  <div className="flex flex-wrap gap-2">
                    {FLOW_STARTERS.map((starter) => (
                      <Button
                        key={starter.id}
                        size="small"
                        title={starter.about}
                        aria-pressed={starterId === starter.id}
                        // Once the flow is changed, starting again would lose the change.
                        disabled={dirty && starterId !== starter.id}
                        onClick={() => {
                          setStarterId(starter.id);
                          open({
                            ...(starter.body as unknown as ManifestFlow),
                            direction: NEW_FLOW_DIRECTION,
                          });
                        }}
                      >
                        {starter.label}
                      </Button>
                    ))}
                  </div>
                </fieldset>
              </div>
            )
          }
        />
      </div>
      {state === "repository" || state === "removed" || draft.clashed || problem ? (
        <div className="flex flex-col gap-2 px-4 pt-3 md:px-5">
          {state === "removed" ? (
            <Notice tone="attention">
              This flow is removed in your drafts. Nothing changes until that draft is deployed. The
              steps shown are what is deployed now. Keep this flow to take the removal back.
            </Notice>
          ) : null}
          {draft.clashed ? (
            <DraftClash
              what="flow"
              mine={() => JSON.stringify(toSend.current(), null, 2)}
              onTake={() => setAgain((n) => n + 1)}
            />
          ) : null}
          {state === "repository" ? (
            <Notice tone="attention">{takeOverNotice("flow", "draft")}</Notice>
          ) : null}
          {problem ? <Notice tone="danger">{problem}</Notice> : null}
        </div>
      ) : null}
      {testing && docked ? (
        <SplitPane
          id="flow-test"
          orientation="vertical"
          label="Resize the canvas and the test run"
          className="min-h-0 flex-1"
          initial={62}
          minFirst={240}
          minSecond={140}
          paneLabels={{ first: "the canvas", second: "the test run" }}
          first={editor}
          second={testPanel}
        />
      ) : (
        editor
      )}
    </section>
  );
}

function NameField({
  id,
  rename,
}: {
  id: string;
  rename: (from: string, to: string) => string | undefined;
}) {
  const [text, setText] = useState(id);
  const [error, setError] = useState<string>();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (text === id) return;
        // The reason is said on the field, in words that name the word and a way out.
        setError(rename(id, text));
      }}
    >
      <TextField
        name="id"
        label="Name"
        value={text}
        error={error}
        hint="Press Enter to rename. Expressions that read this step are changed to the new name."
        onChange={(next) => {
          setText(next);
          setError(undefined);
        }}
      />
    </form>
  );
}

/** A list with one item moved from one place to another. */
const moved = <T,>(items: T[], from: number, to: number): T[] => {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
};

/** The steps in the order a run reaches them: from the start, along each connection, then the rest. */
export function stepOrder(
  ids: string[],
  edges: { source: string; target: string }[],
  starts: string[],
) {
  const order: string[] = [];
  const queue = [...starts];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (order.includes(id) || !ids.includes(id)) continue;
    order.push(id);
    for (const edge of edges) if (edge.source === id) queue.push(edge.target);
  }
  return [...order, ...ids.filter((id) => !order.includes(id))];
}

/** A case's name, changed when Enter is pressed or the field is left, not while it is typed. */
function CaseName({
  index,
  name,
  taken,
  onRename,
}: {
  index: number;
  name: string;
  /** The names the other cases have. */
  taken: string[];
  onRename: (name: string) => void;
}) {
  const [text, setText] = useState(name);
  const [error, setError] = useState<string>();
  // A name changed from outside, by undo, is the one shown.
  useEffect(() => {
    setText(name);
    setError(undefined);
  }, [name]);
  const commit = () => {
    if (text === name) return setError(undefined);
    if (!text.trim()) return setError("A case needs a name.");
    if (text === OTHERWISE)
      return setError(
        `"${OTHERWISE}" is the way out when no case holds, so a case cannot be called that. Choose another name.`,
      );
    if (taken.includes(text))
      return setError(`The name "${text}" is already used. Each case needs its own.`);
    setError(undefined);
    onRename(text);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
      onBlur={commit}
    >
      <TextField
        name={`case-${index}`}
        label="Name"
        value={text}
        error={error}
        hint="Press Enter to change it. The connection from this case follows."
        onChange={setText}
      />
    </form>
  );
}

export function CasesEditor({
  cases,
  onChange,
  took = null,
}: {
  cases: { name: string; when: string }[];
  /** The case the test run left this step by (`otherwise` included), or null when it has not run. */
  took?: string | null;
  /** With `renamed` when a case's name changed, so its connection follows it. */
  onChange: (
    cases: { name: string; when: string }[],
    renamed?: { from: string; to: string },
  ) => void;
}) {
  // A case has no identity but its place while its name is typed: this stays with it as it moves.
  const names = useKeys(cases.length);
  const tried = useFlip<HTMLFieldSetElement>(names.keys.join(" "));
  return (
    <fieldset ref={tried} className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="p-0 text-body-sm font-medium">Cases, tried in order</legend>
      {cases.map((one, index) => (
        <div
          key={names.keys[index]}
          data-flip-key={names.keys[index]}
          className="flex flex-col gap-1 rounded-control border border-line p-2"
        >
          <CaseName
            index={index}
            name={one.name}
            taken={cases.filter((_, at) => at !== index).map((each) => each.name)}
            onRename={(name) =>
              onChange(
                cases.map((each, at) => (at === index ? { ...each, name } : each)),
                { from: one.name, to: name },
              )
            }
          />
          <CaseSentenceEditor
            index={index}
            name={one.name}
            when={one.when}
            onChange={(when) =>
              onChange(cases.map((each, at) => (at === index ? { ...each, when } : each)))
            }
          />
          <CaseRunNote when={one.when} name={one.name} took={took === null ? undefined : took} />
          <div className="flex flex-wrap gap-1">
            <MoveButtons
              label={one.name || "this case"}
              at={index}
              count={cases.length}
              onMove={(by) => {
                names.move(index, index + by);
                onChange(moved(cases, index, index + by));
              }}
            />
            {cases.length > 1 ? (
              <Button
                size="small"
                variant="danger"
                onClick={() => {
                  names.remove(index);
                  onChange(cases.filter((_, at) => at !== index));
                }}
              >
                Remove case
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      <div>
        <Button
          size="small"
          onClick={() => onChange([...cases, { name: freeName("case", cases), when: "" }])}
        >
          Add a case
        </Button>
      </div>
      <div className="flex min-w-0 flex-col gap-1 rounded-control border border-dashed border-line p-2">
        <span className="text-body-sm font-medium">Case: {OTHERWISE}</span>
        <p className="m-0 text-meta text-ink-muted">
          {cases.length === 0
            ? "There are no cases yet, so every run leaves by otherwise."
            : "When no case holds."}
        </p>
        {took === OTHERWISE ? (
          <p className="m-0 text-meta font-medium text-ink">Went this way in the test run.</p>
        ) : null}
      </div>
      <p className="m-0 text-meta text-ink-muted">
        Removing a case removes its connection. Where each one goes is under “Where each goes”.
      </p>
    </fieldset>
  );
}

/** `base_1`, `base_2`… the first not already a name in `items`. */
export function freeName(base: string, items: { name: string }[]): string {
  let n = items.length + 1;
  while (items.some((one) => one.name === `${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** A script as the add-step picker lists it. */
const pickerEntry = (one: PickableNode): ScriptEntry => ({
  path: one.path,
  label: one.label,
  ...(one.description ? { description: one.description } : {}),
  ...(one.icon ? { icon: one.icon } : {}),
});
