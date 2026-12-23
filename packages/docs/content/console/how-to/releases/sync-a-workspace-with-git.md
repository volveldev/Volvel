---
title: Sync a workspace with Git
description: "Make a dev workspace follow a branch, push what is deployed, pull what changed, settle files changed on both sides, change or stop following, and recommit a production workspace's release branch."
subjects: [git-sync]
---

## Sync a workspace with Git

By the end a dev workspace and a branch of the tenant's repository hold the same resource files, and you know which way each change went.

## Before you start

- The tenant's repository is connected. See [Connect the tenant's repository](../../../administer/how-to/releases/connect-the-repository).
- To follow, change or stop following a branch, and to push: `git:write`. To pull: `deployment:write` and `code:write`. To recommit a release branch: `promotion:write`. See the [permissions reference](../../../administer/reference/permissions).
- The workspace is a dev workspace. A production workspace follows no branch.

## Follow a branch

:::steps
1. Open **Operate**, then **Git sync**. A workspace with no branch says "This workspace follows no branch yet".
2. In **Branch**, type a branch name, for example `console/dev`. It cannot be the repository's default branch.
3. Press **Follow this branch**. The console says "This workspace now syncs with *branch*."
:::

The first push creates the branch from the default branch.

## Push what is deployed

:::steps
1. On **Git sync**, read the cards. **This workspace** says how many files changed here. The branch's card says how many changed there.
2. Edit **Commit message** if you want. It starts as "Deploy from the console".
3. Press **Push N changes**.
:::

The console says "Committed what is deployed here to the branch." The commit is authored by you, and **Last agreed** now names its first seven characters. A push commits only what is deployed. To send drafts too, press **Push with drafts**.

After a push with drafts, a plain push leaves alone what the drafts did on the branch. That is the files they wrote and the files they removed, such as the old file of a renamed resource. This lasts until you deploy or delete the drafts. After you delete them, the next push makes the branch the same as what is deployed.

## Pull what changed

:::steps
1. If the branch changed, the card says "N changed there". **Files that differ** lists each file with a tag such as **Changed there** or **New there**.
2. Press **Pull N changes**.
:::

The console says "Deployed what changed on the branch." A pull deploys, so it can be refused as a deploy is. It makes a new version of the workspace, whose message in **Deploy** reads "Pulled *commit* from *branch*".

After the console moves a folder, a pull does not move its resources back to the old paths. A push writes their files at the new paths. See [Git sync](../../reference/screens/operate/git-sync).

## Settle a file changed on both sides

When a resource changed on both sides, **Changed on both sides: choose for each** shows both versions. Push and **Push with drafts** are disabled.

:::steps
1. For each resource, press **Keep workspace** or **Take branch**. The chosen side is tagged **Kept**. **Undo** takes the choice back.
2. Press **Pull N changes**. It is enabled once every resource has a choice.
:::

**Keep workspace** writes nothing to Git until the next push.

## Where the files are

Resources made in the console are written to the **Folder** of the Repository page, `platform` by default. If `volvel.yaml` at the repository's root names `resources`, that folder is used instead, and the Repository page shows it read only after the next push or pull. Files a developer keeps elsewhere in the repository are read where they are.

If `volvel.yaml` moves the folder after a sync, a file that then changes on the branch shows as changed on both sides. Choose **Take branch** for it.

## Change or stop following

- **Change branch** asks "Follow another branch?" and compares against the branch you name as if the workspace had never synced. Nothing on either branch changes.
- **Stop following** asks, and the workspace follows no branch. The branch and its files stay, and the workspace can follow it again.

## A production workspace

A production workspace has no branch to follow. Its **Git sync** shows the release branch, `<release branch>/<workspace slug>`, with the last result. After a failed commit, the page says "The last promotion is live, but its commit did not reach the release branch. Commit it again below." Press **Commit to the release branch again**. It says "Committed what runs here to *branch*.", or "*branch* already has what runs here: nothing to write." when the branch is current.

## The result

**History** lists the push or pull with its outcome (`done`, `nothing`, `refused`, `failed`), its commit and its message. **Branches** lists every workspace's branch and state.

## If it does not work

- **"Nothing was written: the branch changed. Pull first."** A resource file changed on the branch after the screen last compared. Pull, then push.
- **"Nothing was written: the branch would not build afterwards."** The message names the files and what is wrong, for example one key in two files. Change or rename one of the resources in the console and deploy it, or correct its file on the branch and pull. Then push again.
- **"Another push or pull of this workspace is in progress. Try again in a moment."** A push or pull holds the workspace for up to 120 seconds.
- **"Sync is paused for this tenant."** Save the repository's settings to turn it on.
- **A button "Delete them anyway" after a pull.** The pull would delete something that holds runs, rows or access, and create something of the same kind. If it was renamed, give the new file the old one's key as its first line, `key: <the old key>`. If not, press the button and confirm.
- **"The branch still has these files, but Volvel does not read them now".** A change to `roots`, `docs`, `ignore` or `resources` in `volvel.yaml` left the folder of these files unread. The pull changed nothing, because it would delete their resources from the workspace. To keep them, do what the message says, and pull again: take the folder out of the list `ignore:`, or move the resources to another folder in the console. Volvel never reads a folder named `build`, `dist` or `node_modules`, whatever `volvel.yaml` says: rename such a folder in the console, and pull again. To delete the resources, press **Delete them anyway** and confirm. Their files stay on the branch, and a table that is deleted keeps its rows.
- **"The branch holds more than a pull takes in."** A pull takes at most 2000 files or 8 MB. Leave out what is not the workspace's with `ignore:` in `volvel.yaml`.
- **"A workspace cannot follow the default branch."** Choose another branch.
