---
title: Your first approval flow
description: Start from a flow that decides by amount, add an approval step for the large amounts, test it, and decide it as a practice manager.
subjects: [flows, approvals]
---

You will have a flow that waits for a person when an amount is over 100, a test run that waited and then finished, and a decision that let it finish. It takes about 20 minutes.

## Before you start

- You can sign in to the console as Maya Brooks, `maya.brooks@fernhill.example`, a tenant admin of Fernhill. Writing a flow needs `resource:write`, and testing it needs `flow_run:write`. A tenant admin has both. The seeded password is `fernhill-demo-2026`.
- You can sign in as Rowan Ellis, `rowan.ellis@fernhill.example`, a member of the group Practice managers. Deciding an approval needs `approval:write`. You use a second browser window, or sign out and in again.
- Fernhill is set up, and its Sandbox is a :term[dev workspace]{id=dev-workspace}. A test run does not need triggers resumed. See [Set up the Fernhill example](../../start/how-to/example/set-up-the-fernhill-example).
- A browser at least as wide as a laptop screen.

:::steps
1. **Open the flow editor.** Sign in as Maya and check that the bar at the top shows **Sandbox**. Press **Build**, then choose **Flows** in the menu beside it. Press **New flow**. The editor opens with **New flow**, **Draft**, and the buttons **Top to bottom**, **Left to right**, **Tidy up**, **Test** and **Save draft**.

2. **Start from a starter.** In **Path** type `tut-approve`. Under **Start from** press **Decide, then answer**. The canvas draws the flow from the top down: `start`, then the branch `size` with its two ways out, **large** and **otherwise**, then the steps `large` and `small`. The branch sends a run to `large` when `trigger.amount > 100` and to `small` otherwise.

3. **Choose the step the approval follows.** Click `large` on the canvas. The panel on the right shows its name and "Set values step".

4. **Add the approval.** Press :kbd[A], or **Add step** at the top left of the canvas. The picker opens and says "Goes after large." Type `Approval` and press :kbd[Enter]. A step `approve` appears under `large`, connected to it, with three ways out along its bottom edge: **approved**, **refused** and **gave up**. It is chosen, and the panel says "Approval step".

5. **Say what is being approved.** In the panel, under **Input**:
   - In **What is being approved**, replace `Approve` with `Approve a large amount`.
   - Under **Shows the approver**, press **Field**. In the new row, type `Amount` as the **Label**. Click **Value**, type `trigger.am`, and the list offers `amount` with its type, **number**. Press :kbd[Enter] to take it, then :kbd[Enter] again. The value reads `trigger · amount`, with "Gives a number." under it, and **The approver sees** shows **Amount**.

6. **Say who may decide.** Under **Who decides**, open **Groups** and choose `practice-managers`, then press :kbd[Esc] to close the list. The line above it now says only a member of one of these groups may decide. Leave **Gives up after (optional)** empty, so it waits as long as it takes, and **Listed in** at **This workspace**.

   ::screenshot{name=start/tut-approve-step alt="The flow editor with the approve step chosen: What is being approved, the Amount field the approver sees, and Who may decide with the group Practice managers"}

7. **See where each outcome goes.** Under **Where each goes**, **Approved goes to** reads **End of flow**, and **Refused goes to** reads **Fail the run**. Leave them: an approval ends this flow well, and a refusal ends it as failed.

8. **Save the draft.** Press **Save draft**. The address becomes `…/flows/edit/tut-approve` and the status reads "Draft saved just now".

9. **Test it.** Press **Test**. The panel **Test the draft** opens, with the field **Amount**. Type `250` and press **Run a test**. A banner over the canvas says "The test run is waiting at approve", with **Approve as me**, **Refuse as me** and **Stop**. On the canvas `start`, `size` and `large` show **Succeeded**, `small` is faded, and `approve` waits. Leave the editor open.

10. **Decide it as Rowan.** In another window sign in as Rowan, make sure **Sandbox** is the workspace, and press **Operate**, then **Approvals**. Under **Waiting for you** there is a row that reads "Approve a large amount", "Amount: 250", "tut-approve · Sandbox", and **the Practice managers group** under **Who decides**.

11. **Approve.** Press **Approve** on the row. The dialog "Approve “Approve a large amount”?" has an optional **Note (optional)**. Type `Fine for a practice manager.` and press **Approve**. The row leaves **Waiting for you**.

12. **See the run finish.** Back as Maya, the banner says "The test run succeeded" and how long it took. Click `approve` on the canvas. Under **Runs** it says "Went on by `approved`." and **It gave** lists `outcome` "approved", `approved` true, your note as `comment`, and who decided as `decided_by`. **Open the run** in the banner opens the run's page under **Operate**, **Runs**.
:::

## What you built

- A flow `tut-approve`, a draft in Fernhill's Sandbox. Find it under **Build**, **Flows**. It is not deployed: a draft runs only as a test.
- An approval step that Practice managers decide, with three ways out. It is the only step a person has to act on.
- One test run that waited and then succeeded, under **Operate**, **Runs**, and one decided approval, under **Approvals**, **Decided**.

To see a refusal, press **Run again** in the banner, type `250` again in the panel and press **Run again**. When it waits, press **Refuse as me**: the dialog asks **Why is it refused?**. Write a reason and press **Refuse as me**. `approve` goes on by `refused`, and since **Refused goes to** is **Fail the run**, the banner says "The test run failed at approve" with "Rejected:" and your reason. To carry on instead, choose a step in **Refused goes to**. [Ask a person to approve a step](../../console/how-to/flows/ask-a-person-to-approve) wires all three outcomes.

Next, make a table the flow could use in [your first table](your-first-table), or [fix a failed run](../../console/tutorials/fix-a-failed-run).
