---
"@volvel/sdk": minor
---

### For tenant developers

- **A folder can have a `folder.yaml`, which gives it a title, a description, an icon and an order.**
  The file is optional, and it is kept in the folder that it names, such as
  `platform/inventory/folder.yaml`. It is a resource of the new kind `folder`, and its path is
  `inventory/folder`. A deploy refuses a `folder.yaml` in a folder with nothing in it, and a
  `folder.yaml` at the top of `platform/`.
- **`folder.yaml` replaces `pipeline.yaml`.** In 0.13, `volvel build` and `volvel deploy` still
  read a `pipeline.yaml` as the folder's `folder.yaml`, and they show a warning. Run
  `volvel upgrade` to rename each `pipeline.yaml` to `folder.yaml`. It says how many files it
  renamed, and `volvel upgrade --dry-run` lists them first. A folder with both files is refused.
  From 0.14, a `pipeline.yaml` is refused.
- **No other resource can have a path that ends in `folder`.** That path is for a folder's file.
  A deploy refuses a query, a model or another resource at a path such as `reports/folder`.
  Give it another name before you upgrade.
- **The instance reads older bundles as before.**
  When the instance starts after the upgrade, it makes each deployed pipeline's file the
  `folder.yaml` of its folder. The console then works with no deploy first. A bundle from a 0.12
  CLI, a rollback and a promotion of an older version deploy a pipeline's file as the folder's
  `folder.yaml`. Drafts of a pipeline's file become drafts of its `folder.yaml`. `volvel pull` and
  git sync write `folder.yaml`, and the first push after the upgrade removes `pipeline.yaml` in the
  same commit.
