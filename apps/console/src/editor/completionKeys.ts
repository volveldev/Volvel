/**
 * How the SQL editor's list of completions takes keys (#633).
 *
 * Monaco opens the list as a person types and puts its first entry in focus, so Enter takes
 * that entry. Its matching is loose: `visits` matches `visit_requests`, and a name the list
 * does not know (a source's table, a `with` name, an alias) is replaced by one it does. In
 * SQL, Enter at the end of a word is far more often the end of a line than a choice.
 *
 * So the list opens with nothing in focus (Monaco's own `suggest.selectionMode: "never"`):
 * Enter inserts a new line. Tab takes the first entry, and the arrows choose one that Enter
 * then takes. Ctrl+Space, asking for the list on purpose, still opens it with the first entry
 * in focus.
 */

/** The editor options that keep Enter for a new line while the list is open. */
export const SQL_COMPLETION_OPTIONS = {
  suggest: { selectionMode: "never" },
} as const;

/** Monaco's Tab key code. */
const TAB = 2;

/**
 * Tab, while the list is open with nothing in focus, takes its first entry. Monaco's own Tab
 * takes only an entry in focus, and would indent instead.
 */
export const TAB_TAKES_FIRST = {
  id: "volvel.sql.tabTakesFirstCompletion",
  label: "Take the first completion",
  keybindings: [TAB],
  precondition:
    "suggestWidgetVisible && !suggestWidgetHasFocusedSuggestion && textInputFocus && !editorReadonly",
  run(editor: { trigger(source: string, handlerId: string, payload: unknown): void }) {
    editor.trigger("keyboard", "focusAndAcceptSuggestion", {});
  },
};

/** What an editor of this language changes about completion keys: nothing, except for SQL. */
export function completionKeys(language: string): {
  options: object;
  actions: (typeof TAB_TAKES_FIRST)[];
} {
  return language === "sql"
    ? { options: SQL_COMPLETION_OPTIONS, actions: [TAB_TAKES_FIRST] }
    : { options: {}, actions: [] };
}
