---
"@volvel/sdk": minor
---

### For tenant developers

- **A promotion request goes only to the workspace that it names.**
  If the workspace that asked now links to another workspace, the decision is refused with 409 and
  nothing is deployed. Ask for the promotion again.
- **When you change where a workspace promotes to, its waiting requests are superseded.**
  The new link needs `deployment:read` in the workspace that it goes to.
- **Only people who can promote see what a promotion changes.**
  Other people see the version and the target workspace, and they can ask for the promotion. The
  preview of a request needs `promotion:write` in its workspace.
- **A promotion can name the version and the workspace that you checked.**
  Send the preview's `bundle.digest` as `digest`, and its `target.id` as `targetId`, to
  `POST …/promotions`. If the workspace deployed again after the check, or now links to another
  workspace, the promotion is refused with 409.
- **The console sends both values, and checks again after a 409.**
  The **Promote to** button sends `digest` and `targetId`. When it gets a 409, the console checks
  the promotion again, and shows the workspace and the version that are there now.
- **A direct promotion goes only to the workspace that was checked.**
  If the link changes while the promotion waits, the promotion is refused with 409 and nothing is
  deployed.
- **To copy a workspace, you need `deployment:read` in it.**
  The copy links to the workspace that it came from, so it needs the same permission as a new link.
- **A preview waits up to 5 seconds for a busy workspace.**
  A preview of a deploy or a promotion waits for a workspace that another change holds. After 5
  seconds, it is refused with `busy`, and the console says that the workspace is busy and shows
  **Check again**.
- **Each person can get 30 previews a minute.**
  This counts previews of deploys and promotions together.
