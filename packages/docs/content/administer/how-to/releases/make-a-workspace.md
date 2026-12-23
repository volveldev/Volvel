---
title: Make a workspace, clone it, or delete it
description: "Create a dev or a production workspace and set where it promotes to, copy a workspace with or without its data, and delete one."
subjects: [workspaces, promotion]
---

## Make a workspace, clone it, or delete it

By the end the tenant has the workspace you wanted, linked the way you want, or the one you did not want is gone.

## Before you start

- You hold `workspace:write`. A tenant admin does. See the [permissions reference](../../reference/permissions).
- A workspace's type, dev or production, cannot be changed after it is made. Decide first.

## Make a workspace

:::steps
1. Open **Tenant**, then **Workspaces**, and press **Create workspace**.
2. Give a **Name** and a **Slug**: lowercase letters, digits and hyphens. The slug is its address and does not change.
3. Choose the **Type**.
4. For a dev workspace, choose **Promotes to**: the production workspace, or another dev workspace. **Nothing** leaves it unlinked.
5. Press **Create workspace**.
:::

The dialog says "Workspace *name* is made." with **Open *name***. A new dev workspace starts with its triggers paused, so a schedule tried there does not run beside production's. Resume them under **Configure**, **Workspace settings**.

A common shape is a dev workspace that promotes to a production workspace. A second dev workspace, for review, can promote to production while the first promotes to it.

## Change where a workspace promotes to

:::steps
1. Open the dev workspace, then **Configure**, **Workspace settings**.
2. Under **Promotion target**, choose **Promotes to**.
3. Press **Save** in the bar.
:::

## Clone a workspace

:::steps
1. Open the workspace, then **Configure**, **Workspace settings**, and press **Clone workspace**.
2. Give the copy a **Name** and a **Slug**.
3. Choose **Rows and files**: **Leave them behind: empty tables**, or **Copy them**. Copying also needs `data_all:read` and `file:read`.
4. Leave **Safety** **On**, so that the copy gets no connections, data sources, group members or secret values. If you turn it **Off**, the copy gets them, with their credentials and passwords, and the audit log records it. **Off** needs `secret:write`, `connection:write` and `data_source:write`. If you copy a production workspace with **Safety** off, you also need `promotion:write` in that workspace. If you do not have one of these permissions, **Off** is gray and the text under the field names it.
5. Press **Clone workspace**, and wait for "Copied N resources, N rows in N tables and N files."
6. Press **Open the copy**.
:::

With **Safety** on, the sheet adds that the copy has no connections, data sources, group members or secrets, and cannot reach a real system until you set it up. With **Safety** off and something to copy, it says the connections, data sources, group members and secrets were copied and the copy can reach the same systems as the original.

The copy has the roles and bindings that the workspace has when the copy is made. One that was removed since the last deploy is not in it.

The copy is a dev workspace that promotes to the workspace it was made from, and its triggers start paused. It has the same time zone and run limits as that workspace. A trigger, model or pipeline that was paused by itself is also paused in the copy, and stays paused when you resume the triggers. The copy has no failure alert. A connection that signs in with OAuth is not signed in, even with Safety off: connect it again.

## Delete a workspace

:::steps
1. Open the workspace, then **Configure**, **Workspace settings**, and press **Delete workspace**.
2. Type its slug to confirm, and press **Delete workspace**. For a production workspace the button says **Delete production workspace**.
:::

Everything in the workspace goes: its resources, secrets, run history, tables with every row, and files. It cannot be undone. Export the tenant first if any of it may be wanted.

## The result

The Workspaces list shows the new workspace, with its type and what it promotes to. A deleted one is gone from it.

## If it does not work

- **"That already exists."** The slug belongs to another workspace of the tenant. Use another.
- **"Use only lowercase letters, digits and hyphens."** Under **Slug**. A slug is lowercase letters, digits and single hyphens, at most 63 characters.
- **"That link would lead back to this workspace."** A chain of links cannot return to where it started.
- **"A clone of this workspace is still being made."** Wait until it has finished. If the instance restarts meanwhile, Volvel ends the clone soon after the start, and then you can delete the workspace.
- **"N runs, N flow runs and N model runs are still in progress."** Pause the triggers, let them finish or cancel them, then try again.
- **Deleting a production workspace is refused** with "This needs the workspace_production:write permission. …". It needs `workspace_production:write`, which no role holds until it is added to one by name. An administrator does not have it either.
- **"Waiting for another clone to finish copying."** One clone copies rows at a time. It gives up after an hour.
- **"The clone failed, and nothing was copied."** The next sentence gives the reason. When the copy starts, Volvel checks your permissions again. If someone removed one of them while the clone waited, the clone stops and names that permission. If the reason is "An unexpected error stopped it", the instance's log has the details. If the reason is "The instance restarted, or lost its database, while this clone was being made", nothing is wrong with the workspace that you copied. Select **its settings** in the message to delete the empty workspace, then clone again.
- **"A copy of the workspace gets this role too."** A copy also gets the roles and bindings of the workspace. To make them in a new workspace, you need `role:write` and `binding:write` in the tenant, and every permission that they give. Volvel refuses the clone before it makes a workspace. Ask someone who has these permissions to clone it.
