---
"@volvel/sdk": minor
---

### For tenant developers

- **Search and the command palette find folders by their titles.** A folder's title comes from its
  `folder.yaml`. Search finds the folder first, then what is in it. A result shows its title, and
  its path beside it in code type. A resource in a folder says the folder's title first: "In
  Inventory". Select a folder to open its folder page.
- **The palette keeps a folder in Recent, and you can pin a folder.** When nothing matches, the
  palette says so and offers **Search All resources** for the same words.
- **The breadcrumb shows each folder by its title.** It is between the section and the page. Each
  folder is a link: to the folder page, to the pipeline's page in **Pipelines**, or to the
  section's list or its tree of pages, opened at that folder. Hold the pointer over a folder to
  see its path. A long trail shows the first item and the last two, and **…** opens a menu of the
  rest. On a narrow screen, the trail is one link back, to the folder or to the section.
- **A pipeline's page shows the pipeline's title, with its path beside it.**
- **The AI assistant knows your folders.** `list_resources` lists the folders with their titles,
  and gives the folder of each resource. Its `query` also matches a folder's title. The assistant
  says a folder by its title and its path: Inventory (`inventory`). It can draft a folder's file,
  with a title, a description, an icon and an order. It does not move a folder. It tells you to
  move the folder on its folder page.
- **`GET …/search` returns folders and titles.** A folder has the kind `folder`, and its `ref` is
  its path. Each resource and folder has `path`, `folder` and `folderTitle`. Its `title` is its own
  title. Without a title, `title` is its path. Its `hint` starts with the folder's title, "In
  Inventory". `GET /me/recent-items` keeps a folder and gives each item's `path`.
