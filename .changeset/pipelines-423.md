---
"@volvel/sdk": minor
---

### For operators

- **Every workspace table now records when it last changed.** Each custom table gets a small
  trigger that notes every statement that writes it, whichever way it was written: the row API,
  a script, a page action, an app, an import, a clone. The control plane gathers those notes into
  one mark per table every few seconds. Models will use the marks to run when their inputs change.
  The upgrade adds the trigger to every table already there, in Volvel's own database and in each
  dedicated one when it is next opened. A write costs the same as before within measuring noise
  (about 0.7 ms a single-row statement either way; one note for a bulk write, not one a row).
