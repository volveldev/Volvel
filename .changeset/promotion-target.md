---
"@volvel/sdk": minor
---

### For tenant developers

- **A promotion request goes only to the workspace that it names.** Sometimes the workspace that asked links to another workspace now. Then the decision is refused with 409, and nothing is deployed. Ask for the promotion again.
- **A new link supersedes the promotion requests that wait.** When you change where a workspace promotes to, its waiting requests become superseded. The new link needs `deployment:read` in the workspace that it goes to.
- **Only people who can promote see what a promotion changes.** Other people see the version and the target workspace, and they can ask for the promotion. The preview of a request needs `promotion:write` in its workspace.
- **A promotion can name the version that you checked.** Send the preview's `bundle.digest` as `digest` to `POST …/promotions`. If the workspace deployed again after the check, the promotion is refused with 409. You can also send the preview's `target.id` as `targetId`. If the workspace links to another workspace now, the promotion is refused with 409. The console's **Promote to** button sends both. When the console gets a 409, it checks the promotion again. Then it shows the workspace and the version that are there now.
- **A direct promotion goes only to the workspace that was checked.** Sometimes the link changes while the promotion waits. Then the promotion is refused with 409, and nothing is deployed.
- **To copy a workspace, you need `deployment:read` in it.** The copy links to the workspace that it came from, so the copy asks for the same permission as a new link.
- **Previews give way to other changes.** A preview of a deploy or a promotion waits up to 5 seconds for a workspace that another change holds. After that, it is refused with `busy`. The console then says that the workspace is busy, and it shows **Check again**. Each person can get 30 previews of deploys and promotions in a minute, all kinds together.
