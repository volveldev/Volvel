---
"@volvel/sdk": minor
---

### For tenant developers

- **Delete on a pipeline or a page that is only renamed in a draft deletes the draft.**
  Before, it said that the resource was not found. Now the draft is deleted, and the pipeline or
  the page keeps the path that it is deployed at. A copy of each draft stays in its history. The
  dialog says this before you select **Delete**. To delete the deployed one, open it at its
  deployed path and delete it there.
- **A draft that deletes a resource at a path where nothing is deployed is refused with a reason.**
  `PUT …/drafts/<path>` with `deleted: true` answers 409, and says which deployed path the draft
  renames. `POST …/drafts/batch` deletes the draft there. A second draft of a renamed resource at
  its deployed path is refused in the same way. The assistant's `delete_resource` says the same.
