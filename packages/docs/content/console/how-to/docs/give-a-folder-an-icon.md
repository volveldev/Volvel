---
title: Give a folder an icon
description: "Select the icon that a docs site shows beside a folder, or remove it."
subjects: [documentation, pages]
---

## Give a folder an icon

At the end, the folder has the icon that you selected, or no icon. The tree in the console shows it at once. After you deploy, the site shows it to readers.

## Before you start

- You are in a dev workspace and have `resource:write`, or `doc:write` alone.
- The icon is kept in the folder's `folder.yaml`, as `icon:`. The change is a draft until you deploy it.
- A site draws the icon of each folder directly in the site's own folder. It shows the icon on its home page and in its menu of collections. Such a folder with no icon shows the `book-open` icon. A docs site does not draw the icon of a folder at a lower level. For such a folder, the grid says so, and the console shows the icon only in the folder tree and on its folder page.

## Select the icon

:::steps
1. Open **Build**, then **Documentation**.
2. In the tree, open the folder's menu (**More for <title>**) and select **Edit icon…**. A grid of icons opens. Each icon shows its name, and the folder's icon now is selected.
3. Type a name in **Search the icons** to make the grid shorter. A small spelling mistake still finds the icon.
4. Select an icon, or **No icon** to remove it. With the keyboard, press :kbd[↓] to go into the grid. The arrow keys move in the grid, and :kbd[Enter] saves. Any letter that you type goes back to the search.
5. Press **Save**. **Cancel** or :kbd[Esc] closes the grid and changes nothing.
:::

The console says "<title> has the icon <name> now." The tree shows the folder with its new icon. **Undo** in the notice puts the old icon back.

## In the repository

Write the name under `body:` in the folder's `folder.yaml`:

```yaml
title: Front desk
schemaVersion: 1
body:
  icon: book-open
```

The name is one of [the icons a folder can take](../../../develop/reference/docs/frontmatter#the-icons-a-folder-can-take). If the name is not in that list, the site does not draw it. `volvel build` and a deploy then show a warning that names the nearest name in the list.

## The result

Open the draft preview of the site to see the icon on its home page. Then deploy the change to show it to readers.
