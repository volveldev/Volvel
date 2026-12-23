---
title: Draw and deploy a flow
description: "Make a flow in a dev workspace, add steps with the picker, connect them, choose its direction, fix what the editor marks, save it as a draft and deploy it."
subjects: [flows, deploy]
---

## Draw and deploy a flow

By the end you will have a flow that runs on a deployed version.

## Before you start

- You are in a dev workspace. A production workspace has no flow editor: flows reach it by promotion. See [Flows](../../reference/screens/build/flows).
- You have `resource:write` to draw and save a draft, and `deployment:write` to deploy. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).

## Draw it

:::steps
1. Open **Build**, then **Flows**, then **New flow**. The editor opens on a new flow, drawn **Top to bottom**.
2. In **Path**, type a path such as `orders/handle`. A path already in use is refused.
3. Under **Start from**, press **Started by hand**, or **Decide, then answer** to begin with a Branch. The canvas shows the starter. After your first change the other starter is disabled.
4. Click the start step on the canvas to choose it, and press :kbd[A] or **Add step**. The picker says where the step goes ("Goes after start."). Type part of a name, such as `Set values` or a script's path, and press :kbd[Enter], or click a tile. The new step goes after the one you chose, is connected to it, and is chosen. To put a step between two others, press the `+` on the connection between them.
5. Fill in the step's fields in the inspector. In an expression field, type and choose from what completion offers: a step before this one is read by its name, as in `quote.amount`. Under **Then**, **Where each goes** and **If it fails**, choose where it goes next, or drag between the points on the canvas.
6. To draw the flow the other way, press **Left to right**, then **Tidy up** to lay the steps out again. The direction changes how the flow is drawn, not how it runs.
7. Read "N problems to fix" in the header, such as "1 problem to fix". Press it to go to the step and the field, or read **Problems** under **This flow**. A red wavy underline is a mistake a deploy refuses; see [Fix a flow the editor marks](fix-a-flow-the-editor-marks). Fix each until the header no longer shows it.
8. Press **Save draft**. The header says "Draft saved" and how long ago. After the first save the editor saves by itself 1.5 seconds after a change.
:::

## Deploy it

:::steps
1. Press **Deploy** in the header. It appears once the draft is saved and has no unsaved change.
2. Choose **This change only**. The console says "Deployed <path> as version N."
3. If the console says the flow "cannot be deployed alone", read what it names and press **Review all drafts**. That opens the screen that deploys every draft together.
:::

## The result

The header's state pill says **Deployed**. The flow is on the **Flows** list with **vN** in **State**, and no **Draft** tag. Runs from now on use that version; a run that was already going keeps the version it started on. To start it, open the flow and press **Start flow** (a start **By hand**), or see [Start a flow](start-a-flow).

## If it does not work

- **"N problems to fix" will not clear.** The item says what the step lacks. A new **Run a flow** or **On an event** step is listed until you choose what it runs or hears. A draft with an unfinished step saves, but a deploy refuses it.
- **"Not deployed: N type errors."** or **"Not deployed: N errors."** An expression of the flow cannot work, such as `quote.price` when `quote` has no `price`. Nothing is deployed. Press **Go to the first**: each error is under **Problems**, at its step and field, with what is wrong. See [Fix a flow the editor marks](fix-a-flow-the-editor-marks).
- **The deploy refuses a field.** A fault that only the server's schema knows arrives in words when you deploy. Open the step it names and fix the field.
- **"Not saved: someone else changed this flow".** Another person saved, deployed or deleted the draft first. The notice says which. Load what is there now, or press **Copy what I wrote** and merge by hand.
- **A removed step.** Removing a step does not ask. Press **Undo** in the message, or :kbd[Mod+Z].
- **A flow managed in the repository.** It is read only, under a thin bar. **Take over…** takes it over, and its next draft is the console's. Change it in the repository instead if you want it to stay there.

Next: [Test a flow](test-a-flow). Reference: [The flow editor](../../reference/screens/build/flow-editor), [Flow steps](../../reference/flows/steps).
