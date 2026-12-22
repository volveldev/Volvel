---
"@volvel/sdk": patch
---

### For tenant developers

- **Volvel can read back each model file that it writes.** Before, a model whose SQL ended in a line
  of spaces, or held a control character, was written to a file that the next build or pull refused.
  You do not have to change your models. If the SQL holds a control character, the file has the SQL
  in quotes, and a problem in the SQL is reported on the line of `sql:`.
- **Text of only spaces and line breaks stays the same in a resource file.** Before, such text came
  back changed, or the build refused the whole file.
- **The settings of a folder named `docs` stay with that folder.** The file of the folder `docs/guide`
  is now `platform/docs/docs/guide/folder.yaml`, because `platform/docs/guide/folder.yaml` is the
  file of the folder of pages `guide`. Before, a build refused the file, or gave its settings to the
  folder `guide`.
- **The editor schemas refuse three more mistakes.** A `path` or a `key` over 255 characters and a
  `title` of only spaces are now marked in the editor. The build and the deploy already refused them.
  Run `volvel schemas` to get the new schemas.
- **A push writes a file only where Volvel reads it back.** Before, the file of a folder that `roots:`
  in `volvel.yaml` also names was written to a place where the next build refused it. Volvel now
  writes it to a place where it is read as that folder. If `volvel.yaml` leaves no such place, for
  example because `ignore:` names the folder, the push writes nothing and names the file.
- **`volvel pull` warns about a file that a later deploy would leave out.** It names the file, and
  says what to change in `volvel.yaml`. An instance older than your CLI can also be the cause.
- **A field named `__proto__` is no longer lost when a resource file is written.**
