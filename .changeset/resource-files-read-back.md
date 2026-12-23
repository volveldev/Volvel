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
- **The settings of a folder in `docs` stay with that folder.** The file of the folder `docs/guide` is
  now `platform/docs/docs/guide/folder.yaml`, because `platform/docs/guide/folder.yaml` is the file
  of the folder of pages `guide`. Before, a build refused the file, or gave its settings to the
  folder `guide`. If your repository has such a file in the wrong place, run `volvel pull` again. Or
  move the file to `platform/docs/docs/guide/folder.yaml` yourself.
- **The editor schemas refuse three more mistakes.** A `path` or a `key` over 255 characters and a
  `title` of only spaces are now marked in the editor. The build and the deploy already refused them.
  Run `volvel schemas` to get the new schemas.
- **A push writes a file only where Volvel reads it back.** Before, the file of a folder that `roots:`
  in `volvel.yaml` also names was written to a place where the next build refused it. Volvel now
  writes it to a place where it is read as that folder. If `volvel.yaml` leaves no such place, the
  push writes nothing and names the file. This happens when `ignore:` names the folder.
- **A pull from Git asks before it deletes what is in a folder that Volvel does not read.** This is
  a folder that `ignore:` names, or a folder named `build`, `dist` or `node_modules`. Before, a file
  there was taken as deleted, though it was still on the branch. The next pull deleted its resource from
  the workspace: a page or an app was gone, a schedule stopped, and a table was retired with its rows
  kept. The pull now changes nothing, names the files, and says how to keep the resources. To delete
  them, press **Delete them anyway**.
- **To get back a resource that such a pull deleted, let Volvel read its file again.** The file is
  still on the branch. Take its folder out of `ignore:` in `volvel.yaml`, or move the file out of the
  folder named `build`, `dist` or `node_modules`. Then pull again.
- **`volvel pull` checks every file before it writes.** It puts each file where your `volvel.yaml` has
  it read back, also with an older instance. If a file has no such place, the pull writes nothing. It
  names the file, and says what to change in `volvel.yaml`. Before, a later deploy could delete what
  the file held.
- **A list in `volvel.yaml` holds at most 1,000 folders.** This applies to `roots`, `docs` and
  `ignore`. If you have more, name a folder that holds several of them.
- **A field named `__proto__` is no longer lost when a resource file is written.**
