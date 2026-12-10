import { getHelpTopic } from "../help/store.ts";
import { getCurrent, type Pinnable } from "../kit/current.ts";
import { INSTANCE_SECTIONS, TENANT_SECTIONS, WORKSPACE_SECTIONS, whereIs } from "../nav.ts";
import { openedAt } from "../recent.ts";

/**
 * Where the person is, sent with each message to the assistant (#263, decision 0010, 5): the
 * address without its query, where that is in the navigation, the help topic, the object open
 * and the flow editor's selected step. It carries nothing from the page itself: no field values,
 * no rows, no typed input. The control plane checks its shape and that the workspace is the
 * tenant's; it grants nothing.
 */
export interface AssistantContext {
  path: string;
  area: string;
  section?: string;
  /** What the navigation calls the section. */
  sectionLabel?: string;
  editor: boolean;
  workspaceId?: string;
  workspaceSlug?: string;
  topic?: string;
  object?: { kind: string; ref: string; id?: string; title?: string };
  step?: string;
}

/** The longest string sent: the control plane refuses a longer one. */
const MAX = 300;
const cut = (text: string) => [...text].slice(0, MAX).join("");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ScreenAt {
  /** The address's path. */
  path: string;
  /** The address's query, which only the flow editor's `step` is read from. */
  search?: string;
  operator?: boolean;
  /** The help store's topic, when the screen said one. */
  topic?: string | undefined;
  /** What the screen registered with `<Current>`, when it did. */
  pin?: Pinnable | undefined;
  workspaceSlug?: string | undefined;
}

/**
 * The model open in its editor (#409), or the pipeline on its page (#686), which the palette's
 * recent list does not keep: "this model" is the one on the screen.
 */
function modelAt(path: string): { kind: "model" | "pipeline"; ref: string } | undefined {
  const at = /^\/t\/[^/]+\/workspaces\/[^/]+\/pipelines\/edit\/(.+)$/.exec(path)?.[1];
  if (at) return { kind: "model", ref: decodeURIComponent(at) };
  const pipeline = /^\/t\/[^/]+\/workspaces\/[^/]+\/pipelines\/p\/(.+)$/.exec(path)?.[1];
  return pipeline ? { kind: "pipeline", ref: decodeURIComponent(pipeline) } : undefined;
}

/** The context for a screen, from what is given. */
export function contextOf(at: ScreenAt): AssistantContext {
  const path = at.path.split(/[?#]/)[0] ?? "";
  const query = new URLSearchParams(at.search ?? "");
  const where = whereIs(path, at.operator ?? false);
  const sectionLabel =
    where.area === "instance"
      ? INSTANCE_SECTIONS.find((one) => one.to === where.section)?.label
      : where.workspaceId
        ? Object.values(WORKSPACE_SECTIONS)
            .flat()
            .find((one) => one.slug === where.section)?.label
        : where.area === "tenant"
          ? TENANT_SECTIONS.find((one) => one.slug === where.section)?.label
          : undefined;
  const topic = at.topic ?? where.help;
  const opened = at.pin
    ? {
        kind: at.pin.kind,
        ref: at.pin.ref,
        ...(at.pin.id && at.pin.id !== at.pin.ref ? { id: at.pin.id } : {}),
        ...(at.pin.title && at.pin.title !== at.pin.ref ? { title: at.pin.title } : {}),
      }
    : (modelAt(path) ?? openedAt(path, query.get("query")));
  const inFlowEditor = /\/workspaces\/[^/]+\/flows\/(new$|edit\/)/.test(path);
  const step = inFlowEditor ? query.get("step") : null;
  const context: AssistantContext = {
    path: cut(path),
    area: where.area,
    editor: where.editor,
    ...(where.section ? { section: cut(where.section) } : {}),
    ...(sectionLabel ? { sectionLabel } : {}),
    ...(where.workspaceId && UUID.test(where.workspaceId)
      ? { workspaceId: where.workspaceId }
      : {}),
    ...(where.workspaceId && at.workspaceSlug ? { workspaceSlug: cut(at.workspaceSlug) } : {}),
    ...(topic ? { topic: cut(topic) } : {}),
    ...(opened
      ? {
          object: Object.fromEntries(
            Object.entries(opened).map(([key, value]) => [key, cut(String(value))]),
          ) as NonNullable<AssistantContext["object"]>,
        }
      : {}),
    ...(step ? { step: cut(step) } : {}),
  };
  return context;
}

/** The context for the screen as it is now, built at the moment a message is sent. */
export function assistantContext(
  options: { operator?: boolean; workspaceSlug?: string } = {},
): AssistantContext {
  return contextOf({
    path: location.pathname,
    search: location.search,
    topic: getHelpTopic(),
    pin: getCurrent()?.pin,
    ...options,
  });
}
