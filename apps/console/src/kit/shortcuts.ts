/**
 * Every keyboard shortcut in the console, declared once (phase 15, P3-1). The
 * shortcuts sheet is drawn from this list, tooltips and menus show their keys
 * from it, and `useShortcut` binds to it by ID. A shortcut a kit component
 * handles itself, such as a list's `j` and `k`, is marked `handledBy`: it is
 * listed here so the sheet tells the truth, and its component has the test.
 */

export type Scope =
  | "Everywhere"
  | "Go to"
  | "Lists"
  | "Editors"
  | "Flow editor"
  | "Palette"
  | "Logs";

export interface Shortcut {
  keys: string[];
  label: string;
  scope: Scope;
  /** Ignored while typing in a field, which has its own: undo, for one. */
  notInFields?: boolean;
  /** A single key that works while typing in a field too: Enter saving a settings page. */
  inFields?: boolean;
  /** A kit component that handles the keys itself, rather than through `useShortcut`. */
  handledBy?: string;
  /** Listed in the sheet only while something has it on: one a person may not be given. */
  onlyWhenOn?: boolean;
}

const declared = {
  palette: { keys: ["Mod+K"], label: "Find anything, or do something", scope: "Everywhere" },
  sheet: { keys: ["?"], label: "These shortcuts", scope: "Everywhere" },
  search: { keys: ["/"], label: "Search this list", scope: "Everywhere" },
  help: { keys: ["F1", "Mod+/"], label: "Help for this page", scope: "Everywhere" },
  // ⌘J and Ctrl+J are not among the keys a browser keeps from the page (Chrome keeps Ctrl+N, T and
  // W, and their Shift forms): Chrome's own Ctrl+J, Downloads, gives way to a page that takes it.
  assistant: {
    keys: ["Mod+J"],
    label: "Ask the assistant",
    scope: "Everywhere",
    // A person who has not been given the assistant has no such key, so the sheet leaves it out.
    onlyWhenOn: true,
  },

  "go.overview": { keys: ["g o"], label: "Overview", scope: "Go to" },
  "go.runs": { keys: ["g r"], label: "Runs", scope: "Go to" },
  "go.flows": { keys: ["g f"], label: "Flows", scope: "Go to" },
  "go.scripts": { keys: ["g s"], label: "Scripts", scope: "Go to" },
  "go.triggers": { keys: ["g t"], label: "Triggers", scope: "Go to" },
  "go.approvals": { keys: ["g a"], label: "Approvals", scope: "Go to" },

  "list.move": {
    keys: ["j", "k", "ArrowDown", "ArrowUp"],
    label: "Move down or up the list",
    scope: "Lists",
    handledBy: "DataTable",
  },
  "list.open": { keys: ["Enter"], label: "Open the row", scope: "Lists", handledBy: "DataTable" },
  "list.open-tab": {
    keys: ["Mod+Enter"],
    label: "Open the row in a new tab",
    scope: "Lists",
    handledBy: "DataTable",
  },
  "list.check": {
    keys: ["x", " "],
    label: "Select the row",
    scope: "Lists",
    handledBy: "DataTable",
  },
  "list.extend": {
    keys: ["Shift+j", "Shift+k"],
    label: "Choose the rows from here down or up",
    scope: "Lists",
    handledBy: "DataTable",
  },
  "list.all": {
    keys: ["Mod+A"],
    label: "Select every row shown",
    scope: "Lists",
    handledBy: "DataTable",
  },
  "list.uncheck": {
    keys: ["Escape"],
    label: "Uncheck the rows",
    scope: "Lists",
    handledBy: "DataTable",
  },
  close: { keys: ["Escape"], label: "Close what is open beside the list", scope: "Lists" },

  "add.widget": { keys: ["a"], label: "Add to the page being built", scope: "Editors" },
  save: { keys: ["Mod+S"], label: "Save now", scope: "Editors" },
  // The save bar's: Enter in a field of a settings page, which has no submit button of its own.
  "save.enter": {
    keys: ["Enter"],
    label: "Save the settings, from a field",
    scope: "Editors",
    inFields: true,
  },
  run: { keys: ["Mod+Enter"], label: "Run the draft", scope: "Editors" },
  rename: {
    keys: ["F2"],
    label: "Rename the page that is open",
    scope: "Editors",
    notInFields: true,
  },
  undo: { keys: ["Mod+Z"], label: "Undo", scope: "Editors", notInFields: true },
  redo: { keys: ["Shift+Mod+Z", "Ctrl+Y"], label: "Redo", scope: "Editors", notInFields: true },
  beautify: {
    keys: ["Shift+Alt+F"],
    label: "Beautify: lay out an expression's maps and lists, or JSON, one entry per line",
    scope: "Editors",
    handledBy: "CelEditor and BeautifyJson",
  },

  "flow.add": {
    keys: ["a"],
    label: "Add a step after the chosen one",
    scope: "Flow editor",
    notInFields: true,
  },
  "flow.step": {
    keys: ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"],
    label:
      "Go to the next step along the flow, the one before, or the next case beside it (on the canvas)",
    scope: "Flow editor",
    handledBy: "FlowEditor's canvas",
  },
  "flow.nudge": {
    keys: ["Shift+ArrowDown", "Shift+ArrowRight", "Shift+ArrowUp", "Shift+ArrowLeft"],
    label: "Move the chosen step on the canvas",
    scope: "Flow editor",
    handledBy: "FlowEditor's canvas",
  },
  "flow.open": {
    keys: ["Enter"],
    label: "Choose the step and go to its settings; Escape comes back to the canvas",
    scope: "Flow editor",
    handledBy: "FlowEditor's canvas",
  },
  "flow.connect": {
    keys: ["c"],
    label:
      "Connect the step: the arrows choose the way out and then the step, Enter connects, Escape cancels",
    scope: "Flow editor",
    handledBy: "FlowEditor's canvas",
  },
  "flow.add-between": {
    keys: ["Enter"],
    label: "On a connection's +: add a step between its two ends",
    scope: "Flow editor",
    handledBy: "FlowEdge",
  },
  "flow.remove": {
    keys: ["Delete", "Backspace"],
    label: "Remove the chosen steps; the focus goes to the step before",
    scope: "Flow editor",
    handledBy: "FlowEditor's canvas",
  },
  "flow.duplicate": {
    keys: ["Mod+D"],
    label: "Duplicate the chosen steps",
    scope: "Flow editor",
    notInFields: true,
  },
  "flow.copy": {
    keys: ["Mod+C", "Mod+X", "Mod+V"],
    label: "Copy, cut or paste the chosen steps, here or in another flow",
    scope: "Flow editor",
    handledBy: "FlowEditor's copy and paste",
  },
  "flow.menu": {
    keys: ["Shift+F10"],
    label: "The menu for a step, or for the canvas",
    scope: "Flow editor",
    handledBy: "ContextMenu",
  },

  "palette.runs": {
    keys: [">"],
    label: "Then an ID: open a run",
    scope: "Palette",
    handledBy: "CommandPalette",
  },
  "palette.resources": {
    keys: ["#"],
    label: "Then a name: find a script, a flow, a table…",
    scope: "Palette",
    handledBy: "CommandPalette",
  },
  "palette.actions": {
    keys: ["/"],
    label: "Then a word: run a script, start a flow, pause a trigger…",
    scope: "Palette",
    handledBy: "CommandPalette",
  },
  "palette.people": {
    keys: ["@"],
    label: "Then a name: find a person",
    scope: "Palette",
    handledBy: "CommandPalette",
  },
  "palette.second": {
    keys: ["Mod+Enter"],
    label: "Run, start or run again what is chosen",
    scope: "Palette",
    handledBy: "CommandPalette",
  },

  "log.find": { keys: ["Mod+F"], label: "Find in the log", scope: "Logs", handledBy: "LogViewer" },
} satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof declared;
export const SHORTCUTS: Record<ShortcutId, Shortcut> = declared;
export const SCOPES: Scope[] = [
  "Everywhere",
  "Go to",
  "Lists",
  "Editors",
  "Flow editor",
  "Palette",
  "Logs",
];
