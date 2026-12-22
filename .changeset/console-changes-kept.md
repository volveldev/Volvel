---
"@volvel/sdk": patch
---

### For operators

- **A workspace that you roll back now says "ahead" on the Git sync screen.** Before, the state
  stayed "synced" after a rollback, or after a deploy from the command line, although the branch had
  other files. A deploy that changes only code does not change the state.

### For tenant developers

- **A deploy from your repository no longer replaces a console change after a rollback.** This
  occurred when you rolled back and then deployed the newer version again. Volvel then took the
  console's changes for the repository's. Now the deploy is refused until you run `volvel pull`.
- **A deploy is refused when your code still defines a resource that someone took over and renamed in
  the console.** Before, the deploy removed the console's resource and gave no message. Run
  `volvel pull`, or deploy with `--force` to use the one in your code.
- **A deploy is refused when it has a file at the path of a resource that was made in the console.**
  Before, the file replaced that resource and gave no message. The first deploy to a workspace that
  has only console resources still goes through.
- **A deploy that has only code no longer marks the console's resources as in step with the
  repository.** A later deploy with files could remove them, or replace them, without a refusal.
