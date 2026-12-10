import { type Static, Type } from "typebox";

/**
 * The screen the person is on, as the console sends it with each message (#263, decision 0010,
 * 5): where they are and what they have open, never what the page holds. No field values, no
 * rows, no typed input. It is kept on the message, and `where_am_i` answers from it. It grants
 * nothing: every tool checks the person's access as it runs.
 */

/** The longest string of the screen that is taken. */
export const SCREEN_STRING_MAX = 300;

const Text = (description: string) =>
  Type.String({ minLength: 1, maxLength: SCREEN_STRING_MAX, description });

/** What the console sends. Anything else in it is dropped; a string over 300 characters is refused. */
export const ScreenContext = Type.Object(
  {
    path: Type.Optional(
      Text(
        "The console's address, without its query: `/t/…/workspaces/…/flows/edit/inventory/reorder`.",
      ),
    ),
    area: Type.Optional(
      Text(
        "The area of the rail: `overview`, `build`, `operate`, `data`, `configure`, `tenant`, `tenants`, `instance` or `account`.",
      ),
    ),
    section: Type.Optional(Text("The screen in the navigation, by its address: `flows`, `runs`.")),
    sectionLabel: Type.Optional(Text("What the navigation calls it: Flows, Runs.")),
    editor: Type.Optional(Type.Boolean({ description: "Whether an editor of one thing is open." })),
    workspaceId: Type.Optional(
      Type.String({
        format: "uuid",
        description: "The workspace, which must be the tenant's. The assistant's tools work in it.",
      }),
    ),
    workspaceSlug: Type.Optional(Text("The workspace's slug.")),
    topic: Type.Optional(Text("The topic of the help the screen has.")),
    object: Type.Optional(
      Type.Object(
        {
          kind: Type.String({
            minLength: 1,
            maxLength: 40,
            description: "`flow`, `script`, `run`, `table`…",
          }),
          ref: Text("How it is named: a path, a table's name, a run's ID."),
          id: Type.Optional(Text("Its ID, when it has one apart from its name.")),
          title: Type.Optional(Text("What the screen calls it.")),
        },
        { description: "The object the screen shows.", additionalProperties: false },
      ),
    ),
    step: Type.Optional(Text("The step selected in the flow editor.")),
  },
  {
    description:
      "Where the person is in the console (#263): the address without its query, the area, section and editor, the workspace, the help topic, the object open and the flow editor's selected step. Each string is at most 300 characters; anything else is dropped. `workspaceId` must be one of the tenant's, and chooses the workspace the assistant's tools work in; otherwise it is the conversation's. It grants nothing.",
    additionalProperties: false,
  },
);
export type ScreenContext = Static<typeof ScreenContext>;

/** What the product calls each area. */
const AREA_WORDS: Record<string, string> = {
  overview: "Overview",
  build: "Build",
  operate: "Operate",
  data: "Data",
  configure: "Configure",
  tenant: "the tenant's settings",
  tenants: "the list of tenants",
  instance: "the instance's settings",
  account: "their own account",
};

/** What the product calls each kind of thing a screen opens. */
const KIND_WORDS: Record<string, string> = {
  script: "script",
  flow: "flow",
  table: "table",
  model: "model",
  pipeline: "pipeline",
  interface: "app",
  app: "app",
  trigger: "trigger",
  schedule: "schedule",
  connection: "connection",
  variable: "variable",
  event: "event",
  doc: "docs page",
  query: "saved query",
  data_source: "data source",
  run: "run",
  flow_run: "flow run",
  connector: "connector",
  trigger_source: "trigger source",
};

const code = (text: string) => `\`${text.replace(/`/g, "'")}\``;

/** What a kind of object is called: "flow", "app". One the product does not know is named as sent. */
export const kindWords = (kind: string) => KIND_WORDS[kind] ?? kind.replace(/_/g, " ");

/** The object, in the product's words: "the flow `inventory/reorder`", "the run `…` of `orders/sync`". */
export function objectWords(object: NonNullable<ScreenContext["object"]>): string {
  const kind = kindWords(object.kind);
  if (object.kind === "run" || object.kind === "flow_run") {
    return `the ${kind} ${code(object.ref)}${object.title ? ` of ${code(object.title)}` : ""}`;
  }
  return `the ${kind} ${code(object.ref)}`;
}

/**
 * Where the person is, in one sentence of the product's words: "In the workspace `dev`, Build ›
 * Flows, in the editor of the flow `inventory/reorder`, with the step `quote` selected."
 */
export function screenWords(screen: ScreenContext): string {
  const parts: string[] = [];
  if (screen.workspaceSlug || screen.workspaceId) {
    parts.push(`in the workspace ${code(screen.workspaceSlug ?? (screen.workspaceId as string))}`);
  }
  const area = screen.area ? (AREA_WORDS[screen.area] ?? screen.area) : undefined;
  const section = screen.sectionLabel ?? screen.section;
  const workspaceArea = screen.area && screen.workspaceId !== undefined;
  if (area && section && workspaceArea) parts.push(`on ${area} › ${section}`);
  else if (area && section && !section.startsWith("/")) parts.push(`in ${area}, on ${section}`);
  else if (area) parts.push(`in ${area}`);
  if (screen.object) {
    const object = objectWords(screen.object);
    parts.push(screen.editor ? `in the editor of ${object}` : `looking at ${object}`);
  } else if (screen.editor) {
    parts.push("in an editor, on something not saved yet");
  }
  if (screen.step) parts.push(`with the step ${code(screen.step)} selected`);
  if (parts.length === 0) return "The console did not say where the person is.";
  const sentence = parts.join(", ");
  return `The person is ${sentence}.`;
}
