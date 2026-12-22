---
"@volvel/sdk": patch
---

### For operators

- **A workspace that you roll back now says "ahead" on the Git sync screen.** Before, the state
  stayed "synced" after a rollback, or after a deploy from the command line, although the branch had
  other files. A deploy that changes only code does not change the state.
- **Volvel now keeps, with each version, what the console changed in it.** Promotions, clones and
  tenant exports carry this too. For most workspaces, the next deploy asks nothing new. Volvel does
  not know this for some versions from before the update, and asks before it replaces something.

### For tenant developers

- **A deploy from your repository no longer replaces a console change after a rollback.** This
  occurred when you rolled back and then deployed the newer version again. Volvel then took the
  console's changes for the repository's. If you rolled a workspace back before this update, run
  `volvel pull` once before the next deploy.
- **A deploy is refused when your code still defines a resource that someone took over and renamed in
  the console.** Before, the deploy removed the console's resource and gave no message. Run
  `volvel pull`, or deploy with `--force` to use the one in your code.
- **A deploy is refused when it has a file at the path of a resource that was made in the console.**
  Before, the file replaced that resource and gave no message. The first deploy to a workspace that
  has only console resources still goes through.
- **A deploy that has only code no longer marks the console's resources as in step with the
  repository.** A later deploy with files could remove them, or replace them, without a refusal.
- **A cloned workspace now knows what the repository last had.** Before, a deploy to the clone could
  remove what the console made, and gave no message.
- **`volvel rollback` takes `--force`, `--allow-delete` and `--allow-move`.** They do what they do for
  `volvel deploy`. Before, a refused rollback told you to use `--force`, and the command did not
  accept it.
