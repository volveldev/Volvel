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
