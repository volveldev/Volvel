---
"@volvel/sdk": minor
---

### For tenant developers

- **A docs folder says its title, description, icon and order in its `folder.yaml`.** The file is
  beside the folder's pages, such as `platform/docs/handbook/front-desk/folder.yaml`. The order of
  the pages is now `order:` in that file. Before 0.13, the folder's `index.md` said these, and the
  order was `pages:`.
- **An `index.md` can leave out its title.** Then it takes the title and the description of its
  folder's `folder.yaml`. A title that the page gives stays on the page. Any other page still needs
  a title.
- **Run `volvel upgrade` to move what each `index.md` says of its folder.** It moves `pages:`,
  `icon:`, the title and the description into the `folder.yaml` beside it, and says how many
  folders it moved. If the `folder.yaml` already has another title or description, the page keeps
  its own. `volvel upgrade --dry-run` lists the files first.
- **In 0.13, an `index.md` with `pages:` or `icon:` still orders and marks its folder, with a
  warning.** If the folder has a `folder.yaml`, the build reads the order and the icon from that
  file only. `volvel build`, a deploy and the page editor show the warning. For example:
  "handbook/index.md says pages:. Folder order is now in handbook/folder.yaml. Run volvel upgrade
  to move it."
- **The warning for a name the order does not find is now `order_unknown`.** It was
  `pages_unknown`. It names the `folder.yaml` that lists the name.
- **The Documentation screen writes each folder's `folder.yaml`.** The tree shows a folder by the
  title in its file. A drag, a rename or a delete writes the new order in the file. If the folder's
  `index.md` still says `pages:` or `icon:`, the same change moves them into the file. **New
  folder** saves the folder's `folder.yaml` with its title, and an empty `index.md`. A folder's
  menu has **Edit icon…**, which saves the icon in its `folder.yaml`.
