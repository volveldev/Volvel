---
"@volvel/sdk": minor
---

### For tenant developers

- **You select a docs folder's icon from the icons a site can draw.** On the Documentation screen,
  **Edit icon…** in a folder's menu opens a grid of the icons, each with its name. You can search by
  name, or select **No icon**. **Save** writes the icon in the folder's `folder.yaml` as a draft.
  The tree shows the folder with its icon. A site draws the icon of each folder directly in its own
  folder: on its home page and in its menu of collections. For any other folder, the grid says that
  a docs site does not draw its icon.
- **A `folder.yaml` with an icon that a site cannot draw gets a warning.** `volvel build`, a deploy
  and the page editor of the folder's `index.md` show it. The warning names the nearest icon in the
  list, for example: "handbook/front-desk/folder.yaml says icon: lifebuoy. A docs site has no icon of
  that name, so it does not draw it. The nearest name is life-buoy." The site still builds, and
  shows the folder with its usual `book-open` icon.
- **The reference lists the names of the icons.** See "A folder's file" in the reference for
  documentation.
