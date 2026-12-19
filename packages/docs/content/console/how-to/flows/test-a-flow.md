---
title: Test a flow
description: "Run a flow's draft from the editor with a sample, decide its approvals as yourself, read what each step got and gave, and run again from one step."
subjects: [flows]
---

## Test a flow

By the end you will have run a draft without deploying it and read each step's result.

## Before you start

- A flow open in the editor, in a dev workspace.
- You have `flow_run:write`. If a draft script is among what the test builds, you need `code:write` too. Saving a sample needs `resource:write`, as changing the draft does. See the [permissions reference](../../../administer/reference/permissions).

:::alert[A test is a real run]{type=warning}
A test runs the flow's scripts for real, with their connections, and an **Approval** step mails its approvers with the subject "[Test] Approval needed". Nothing is deployed, but nothing is pretended.
:::

## Run a test

:::steps
1. In the editor, press **Test**. A panel, "Test the draft", opens. Unsaved changes are saved first.
2. If the flow has more than one start, choose one in **Start from**. The input is what that start would receive.
3. In **Use a sample**, choose a sample kept for that start, such as "Amoxicillin low" for Fernhill's `inventory/reorder`, and the form fills in. Or leave **Type the input** and fill in the form (**JSON** switches the form to a JSON box).
4. Leave **Build with all drafts** off to build with this flow's draft and the drafts it uses. Turn it on only to try every draft of the workspace together; another draft that does not build then stops the test.
5. Press **Run a test**. A banner over the canvas says where the run is, and each step shows its state as it goes. The connections the run takes are drawn strong, the others fade. The run is in the address, so a reload shows it again.
6. If the run waits at an approval, the banner says "The test run is waiting at *step*". Press **Approve as me**, or **Refuse as me** and give a reason. You need not be an approver: only the person who started the test may decide it, and the run records that it was decided from a test.
7. Click a step on the canvas. Under **Runs** the inspector shows its state, how long it took, which way it went on, its error, **It got** and **It gave** with each field's kind and value, and its **Log**.
8. To run again from a step, choose it and press **Run from this step again**. It keeps what the steps before it did in this run, and runs that step and what follows on the draft as it is now.
9. To keep what the start was given for later, press **Save as a sample**, give it a **Name** and press **Save the sample**. The suggestions and previews in the editor then use it.
10. After an edit, the banner says "The flow changed since this test." Press **Run again** for a fresh test. **Stop** cancels a test that is still going.
:::

## The result

The banner says "The test run succeeded" or where it failed, with **Open the run**, which opens the run on [Runs](../../reference/screens/operate/runs). Expression fields now preview their value with this test's data.

## If it does not work

- **"The test did not start: N type errors in the flow."** An expression of the flow cannot work. Press **Go to the first**, and see [Fix a flow the editor marks](fix-a-flow-the-editor-marks).
- **"Add a trigger: a test starts where the flow would."** The flow has no start. Add one.
- **The panel names why it cannot run.** It says what is missing, such as a permission.
- **The test stops before it starts, naming another draft.** **Build with all drafts** is on. Turn it off.
- **"The test run did not reach *step*: the path it took went another way."** The flow took another path.
- **Run from this step again is not offered.** Not on the start, or on a step that is still running.
- **Approve as me is not there, or is refused.** You lack `flow_run:write`, or someone else started the test. Only the person who started a test can decide it as themselves, and only in a dev workspace. If the flow has no draft, the test runs what is deployed, and you also need `resource:write`. If you do not meet these conditions, the flow's approvers decide the approval.
- **Save as a sample is off or refused.** It needs `resource:write`, as changing the draft does, and a start keeps at most 20 samples: delete one first.
