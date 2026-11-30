---
"@volvel/sdk": patch
---

### For tenant developers

- **Beautify lays out an expression's maps and lists, and JSON.** In the flow builder's large
  expression editor, **Beautify** puts each entry of a long map or list on its own line, indented
  by two spaces; one that fits in 60 characters stays on one line, and everything else (strings,
  operators, comments) is kept as written. Shift+Alt+F does the same in any expression box, and
  Ctrl+Z (⌘Z) takes it back in one step. An expression that does not parse is left alone, and the
  button says what to fix. A laid-out expression saves as it is, and at rest shows its first entry
  and "+ N more". The JSON Schema boxes (a flow's "Edit as JSON Schema", a script's input schema, a
  connector's settings schema and an event's payload) have Beautify and Shift+Alt+F too.
