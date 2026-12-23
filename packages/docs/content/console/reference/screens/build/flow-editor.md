---
title: The flow editor
topic: build-flows-editor
description: "Every control, state and permission of the flow editor: the header, the canvas and its direction, the add-step picker, the inspector's sections, the expression editor, problems, and test runs with samples."
moved_from:
  - build/flow-editor
---

The flow editor is where a flow is drawn: steps on a canvas, what each takes in an inspector beside it, and a test run over it. It opens from **New flow** on [the Flows screen](flows), and from **Edit** on a flow. It exists in a dev workspace only. A production workspace shows a notice in its place: flows reach it by promotion from its dev workspace.

What each step and start takes is in [Flow steps](../../../reference/flows/steps) and [Ways a flow starts](../../../reference/flows/starts). What an expression may read, and what the editor checks, is in [Expressions in a flow](../../../reference/flows/expressions) and [How the editor checks a flow](../../../explanation/flows/how-the-editor-checks-a-flow). The goal-first guides are [Draw and deploy a flow](../../../how-to/flows/draw-and-deploy-a-flow) and [Test a flow](../../../how-to/flows/test-a-flow). The help topic is `build-flows-editor`: :kbd[F1] or :kbd[Mod+/] opens this page from the editor.

::screenshot{name=console/flow-editor alt="The flow editor: the header with its direction, Tidy up and Save draft, a flow drawn top to bottom on the canvas with its branch chosen, and the branch's cases written as sentences in the inspector beside it."}

## The header

| Control | What it does |
| --- | --- |
| Title | The flow's path, or "New flow" until it is saved. |
| State pill | **Draft**, **Deployed** (the draft is saved and matches the deployed version), **From the repository**, or **Removing**. A new flow shows **Draft**. |
| "N problems to fix" | Shown when the flow has problems. Each press chooses the step of the next problem and puts the cursor in its field. See [Problems](#problems). |
| Save state | One of the states in the table below. |
| **Retry** | Appears after a save was given up. Tries to save again. |
| **Top to bottom**, **Left to right** | The flow's direction: which way it is drawn. See [Direction](#direction). |
| **This flow** | Opens the flow's own settings in the sheet, with no step chosen. It is there under 1024 pixels wide. On a wider screen the settings are beside the canvas. |
| **Tidy up** | Lays the steps out again for the flow's direction, then fits the flow in view. One **Undo** takes it back. |
| **Undo**, **Redo** | Step back and forward. The tooltip names the change, such as "Undo: Add approve". Undo holds 100 steps, and typing in one field within a second is one step. The selection is not undone. |
| **Test** | Opens and closes the test panel: under the canvas on a laptop, in the sheet on a phone or a tablet. See [Test runs](#test-runs). |
| **Name and path** | Changes the flow's path or title, as a draft. Not on a new flow. |
| **Delete draft** or **Delete** | Throws away the draft, or removes the deployed flow in the draft. A flow the draft removes has **Keep this flow** instead. Not on a new flow. |
| **Save draft** | Saves the flow as a draft. It is enabled while there is something unsaved. |
| **Deploy** | A menu with **This change only** and **Review all drafts**. It appears once the draft is saved and has no unsaved change. |

Under 640 pixels wide, **Test**, **Undo**, **Redo** and **Save draft** stay in the header, and **Deploy** takes the place of **Save draft** once there is nothing to save. The rest are behind **⋯** (More): **This flow**, which opens the flow's own settings, the direction, **Tidy up**, **Name and path** and **Remove**.

On a new flow the header also has **Path** (for example `orders/handle`; a path already in use is refused) and **Start from**: **Started by hand** ("A manual trigger, ready for its first step.") or **Decide, then answer** ("Takes an amount, and goes one way above 100 and another below."). The starters are disabled after the first change.

### Save states

| What it says | What it means |
| --- | --- |
| "Not saved" | A new flow, or a repository flow, with changes. Press **Save draft**. |
| "Saving…" | A save is on its way. A flow that has been saved before saves by itself 1.5 seconds after a change. |
| "Could not save. Trying again…" | A save failed. It is tried again after 1.5, 3, 6 and 12 seconds. |
| "Could not save." | Five saves failed. It stops until the next change or **Retry**. |
| "Draft saved" and how long ago | The draft is up to date. |
| "Not saved: someone else changed this flow" | Another person saved, deployed or deleted the draft first. A notice says which and offers what is there now, and **Copy what I wrote** keeps yours. |

Leaving with unsaved changes asks "Your changes to *path* are not saved. Leave anyway?".

### Deploying

**Deploy**, then **This change only**, says "Deployed *path* as version N." with **Promote to** the linked workspace. A deploy is refused for a definite type error in any expression of the flow: the console says "Not deployed: N type errors." (or "N errors." when one of them is an expression that does not compile) with **Go to the first**, and lists each one under [Problems](#problems), at its step and field. A deploy also waits for the name of a value in a **Set values** step that is empty or used twice: the console says "Not deployed:" with the step, the row and the reason. The editor keeps that name until you leave the page, and the draft keeps the name that the row had before. A refusal for anything else opens "*path* cannot be deployed alone", with what is refused and **Review all drafts**.

### Notices above the canvas

- A flow written in code in the tenant's repository: the thin bar, "Read-only. The repository owns this flow; change it there, or take it over to change it here.", with **Take over…** for someone who may change flows. The flow is read only until it is taken over. **Take over…** asks first, in three lines; see [Definitions in code](../../../../develop/explanation/cli/definitions-in-code).
- A flow the draft removes: "This flow is removed in your drafts. Nothing changes until that draft is deployed. The steps shown are what is deployed now. Keep this flow to take the removal back."

## Direction

A flow is drawn **Top to bottom** (`vertical`) or **Left to right** (`horizontal`). A new flow is top to bottom. A flow saved before 0.8, or written without a `direction`, is left to right, so its saved positions still look right.

The direction is a view setting, like the positions of the steps: it changes nothing about how the flow runs. Changing it does not move the steps. It moves the points where connections leave and arrive:

| Direction | Connections arrive | Connections leave | The error path leaves |
| --- | --- | --- | --- |
| Top to bottom | at the top | at the bottom | on the right |
| Left to right | on the left | on the right | at the bottom |

Changing the direction is one **Undo**. Press **Tidy up** after it to lay the steps out the new way. The flow's page and a run's graph draw the flow in its own direction.

## The canvas

| Control | What it does |
| --- | --- |
| **Add step** | Opens the [add-step picker](#the-add-step-picker). Its key is :kbd[A]. |
| `+` on a connection | "Add a step between *a* and *b*": opens the picker to put a step there. :kbd[Enter] on a focused `+` opens it too. Hidden during a test. |
| A step | Its name, and under it what it runs or does. A triangle with a number counts its problems. During a test it shows its state and how long it took. |
| Connection points | Drag from one to another step to connect them. A step leaves by **next**, or by one point for each case of a **Branch** (and **otherwise**), or each outcome of an **Approval**: **approved**, **refused** and **gave up**. The labels are on the step, in a fixed order; a connection's name is read out to a screen reader. |
| The red point | The error path, "on error". Its connection is dashed. It is on every step that can fail: not on a start, a **Join**, a **Wait** for a time, or a **Fail**. A **Wait** until a date has one. |
| Zoom | From 0.2 to 1.5. The zoom buttons, **Fit view**, and the lock are at the bottom left. A flow opens fitted in view. One too large for the screen opens from its first step: drawn top to bottom, as wide as the screen; drawn left to right, at its left. A step is never drawn under 44 pixels high, so it can be tapped. |
| Minimap | Each step in its kind's color, a step with problems outlined in red, the chosen step outlined thicker. Hidden under 640 pixels wide and while the test panel is open. |
| Selecting | Click a step to choose it; its name is in the address (`?step=`). :kbd[Ctrl] or :kbd[⌘] click, or hold :kbd[Shift] and drag a box, to choose several steps. |

The viewport is kept for each flow for the browser session.

**Removing a step does not ask.** The **Remove this step** button, the menu's **Remove**, :kbd[Delete] or :kbd[Backspace] on a step, and cut all remove it with its connections and say "Removed X. Its connections went with it." with **Undo**. The focus goes to the step before it.

### The step menu and canvas menu

Right-click a step, or press :kbd[Shift+F10]: **Duplicate**, **Copy**, **Rename…** and **Remove**. With several chosen the labels say how many. Right-click the canvas: **Paste**, **Select every step** and **Fit the flow in view**.

Copy and paste work between flows. A pasted step whose name is taken gets `_2`. References between the pasted steps follow the new names. Connections to steps that were not copied are dropped, and steps whose name or type is not valid are skipped, and the message says what was skipped.

### By keyboard

The canvas can be used without a pointer. :kbd[Tab] reaches the canvas and then each step; the focused step has a ring, in light and in dark. A screen reader names a step by its name, its kind, what it does, its state in the test shown and its problems: "quote, script, inventory/quote, succeeded". What the keys below do is said to it too.

| Keys | What they do |
| --- | --- |
| :kbd[↓] or :kbd[→] | The next step along the flow: down when it is drawn top to bottom, right when left to right. From a branch, its first case. |
| :kbd[↑] or :kbd[←] | Back to the step before. The other two arrows go across: the next or previous case of a branch, or the next start. |
| :kbd[Shift] and an arrow | Moves the chosen step. |
| :kbd[Enter] | Chooses the step and puts the focus in its first setting. :kbd[Esc] in the settings comes back to the step. |
| :kbd[C] | Connects the step. With more than one way out, the arrows choose it (next, a case, an outcome, on error) and :kbd[Enter] takes it; then the arrows choose the step it goes to, ringed with a dashed line, and :kbd[Enter] connects them: "Connected quote to route." :kbd[Esc] cancels. |
| :kbd[A] | Add a step after the chosen one. |
| :kbd[Delete] or :kbd[Backspace] | Removes the step, or every chosen step. |
| :kbd[Mod+D] | Duplicate. |
| :kbd[Mod+C], :kbd[Mod+X], :kbd[Mod+V] | Copy, cut or paste the chosen steps, here or in another flow. |
| :kbd[Shift+F10] | The menu for a step, or for the canvas. |
| :kbd[Mod+Z] | Undo. |
| :kbd[Shift+Mod+Z] or :kbd[Ctrl+Y] | Redo. |
| :kbd[Mod+S] | Save now. |
| :kbd[F1] or :kbd[Mod+/] | Help for this page. |

While you type in a field, the keys act on the field: only :kbd[Mod+S] and help still work. The direction and **Tidy up** have no key.

## On a phone or a tablet

Under 1024 pixels wide the inspector is a sheet over the foot of the canvas, and the canvas has the rest of the screen. Choosing a step opens the sheet halfway, and the canvas moves so the step is in sight above it, still ringed. Drag the sheet's grip up, or press it, for the whole height; drag it down, press the ×, or press :kbd[Esc] to close it, and the focus goes back to the step. Tap a step again to open it. **This flow** in the header (under **⋯** on a phone) opens it with nothing chosen. With a field focused and the on-screen keyboard open, the sheet stays above the keyboard and the field in view. A reload keeps the chosen step, and the sheet opens on it. During a test the sheet holds the test panel while no step is chosen: **Test** opens it there, and choosing a step shows what that step got and gave.

::screenshot{name=console/flow-editor-phone alt="The flow editor at a phone's width: the canvas above, and the chosen branch's settings in a sheet over its lower half."}

One finger on the canvas pans it, two pinch to zoom, and one finger on a step drags it.

## The add-step picker

::screenshot{name=console/flow-editor-add-step alt="The list of steps to add, open under Add step: a search box, the line saying where the step will go, and tiles of the workspace's scripts, flow steps and logic."}

**Add step**, :kbd[A] with a step chosen, or the `+` on a connection opens the picker. On a phone it is a sheet from the bottom, with **Close**.

| Part | What it does |
| --- | --- |
| **Find a step** | The search box, "Find a script, a flow or a kind of step". It has the focus when the picker opens. |
| Where it goes | "Goes between *a* and *b*; it gets *a*'s output.", "Goes after *a*." or "Goes anywhere; it has no input." |
| **Your scripts** | The workspace's scripts, then a script that is only a draft ("A draft, not yet deployed."), then the steps that come with Volvel. The first six are shown until you type. |
| **New script…** | Makes a draft script whose input is what the step before gives, and adds a step that runs it. See below. Needs `resource:write`. |
| **Flow** | **Approval** (Waits for someone to decide), **Run a flow** (Waits for another flow), **Wait** (For a time, or until a date), **Answer the request** (Replies to the webhook). |
| **Logic** | **Branch** (Goes one way or another), **For each** (Repeats for every item in a list), **Set values** (Works values out and names them), **Join** (Waits for every path into it), **Fail** (Ends the flow as failed). |
| **Starts** | **On an event**, **On a schedule**, **On a webhook**, **By hand** and **On a form**. Shown when the new step goes after nothing. **By hand** is not offered when the flow has one: "The flow already starts by hand." |

Type to narrow the list, move with the arrow keys, and press :kbd[Enter] to add the step. :kbd[Esc] or :kbd[Tab] closes the picker and puts the focus back where it was. A tile can also be dragged onto the canvas, where it lands unconnected.

**Where the new step goes.** From a `+`, it goes between the two steps. With a step chosen, it goes after that step and takes over its next connection; the new step goes on by its own first way out (**next**, the first case of a **Branch**, or **approved** of an **Approval**), and a new **Fail** drops what came after. After a **Branch**, an **Approval** or a **Fail**, with nothing chosen, or for a start, the step goes past the last one, unconnected. It is named after its kind, or a script after the last part of its path, with `_2` when the name is taken. The new step is chosen, and the cursor goes to its first field.

**New script…** asks for **Path of the script** (such as `inventory/check-stock`) and has **Back** and **Create it and add the step**. It says "Made *script*. Its input is what *a* gives it." with **Open script**. Each input of the step is already filled from the step before.

## The inspector

### With nothing chosen

**This flow**:

- **About**: **Name and path** ("Named when it is first saved." on a new flow), and **What it does**, up to 500 characters, counted.
- **Problems**: see below.
- **What each start sends**, when the flow has two or more starts: a table of each field, and for each start whether it is sent, sent "when present", "missing", or not declared. Under a field, the starts that do not send it and the steps that read it, each a link to the step. "Later steps can rely on a field only if every start sends it." See [Ways a flow starts](../../../reference/flows/starts#what-each-start-sends).
- **Last runs**: the four newest, with **All runs in Operate**. "No runs yet. Save the flow to run it." on a new flow, "This flow has not run yet." otherwise.

### Problems

The list of what a deploy or a test run would refuse, each a link that chooses the step and puts the cursor in the field. With none it says "Nothing to fix." It is advice while you draw: a draft with an unfinished step still saves.

It lists what the editor finds as you work: a flow with no start ("Add a way for the flow to start."), a step nothing leads to ("Nothing leads to *step*."), a step after a **Fail**, a step with no script chosen, a required input not given, an expression over 2,000 characters, a case name used twice, an approver group the tenant no longer has, a form question named `website`, `key` or `return`, a name of a value that is empty or used twice, and a definite type error in an expression. To these it adds what the last deploy or test run refused, at the step and the field, until the next change.

### With one step chosen

The header has the step's kind, its **Name** ("Press Enter to rename. Expressions that read this step are changed to the new name.") and the kind as "Approval step", "Set values step" and so on. A name is lowercase letters, digits and underscores, starts with a letter, is at most 63 characters, and is not in use. It may not be `trigger`, `now`, `item`, `index`, `event` or `steps`, nor a word CEL keeps. Renaming rewrites every expression that reads the step, in both forms (`quote.amount` and `steps.quote.output.amount`), and says how many references it changed. Renaming a webhook or form start in a saved flow keeps its address: the message says so.

Then come the step's sections, in this order, each only when the step has it:

| Section | What it holds |
| --- | --- |
| **Runs** | What the step is and what it runs. During or after a test, what this step did in the run: see [Test runs](#test-runs). A start's kind and settings are here. |
| **What arrives** | For a **Join**: the connections into it. |
| **Input** | What the step takes. For a script, "What *script* takes", one box for each input, from the script's input types. |
| **Who decides** | For an **Approval**: who may decide, how long it waits, where it is listed. |
| **Uses** | For a script: what it reaches outside the flow (connections, tables, events). |
| **Then** | **Next** (or **End of flow**), and **Also go to**: "The step goes on to both, at the same time." Except for a script, what the step gives, in a line. |
| **Where each goes** | For a **Branch** and an **Approval**: "*case* goes to" for each case or outcome. |
| **If it fails** | **When it fails**: a step, or **Stop and mark the run failed**. |

Choosing a step under **Then**, **Where each goes** or **If it fails** is the same as dragging from the step's point on the canvas. **Remove this step** is at the bottom. What each kind asks for is in [Flow steps](../../../reference/flows/steps).

### With several chosen

"N steps selected", their names, **Duplicate** and **Remove N steps**. Drag one to move them all.

### Expression fields

A field that takes an expression shows it as chips at rest: `trigger · quantity`, `quote · amount`. Click it, or press :kbd[Enter] on it, to edit it in place, in a CEL editor:

- **Completion** lists what may be read there, as you type: `trigger`, the steps that ran before by their own names, `now`, and in a **For each** `item` and `index`. After a dot, the fields of that value, each with its type and, when there is one, a sample. A field that is not always there is written with `.?`. Where a field takes one of a list of values, the values are offered.
- **A wavy underline** marks a mistake: red for an error that a deploy refuses, amber for a warning that refuses nothing. Hovering over a name says its type and sample; hovering over a mistake says what is wrong. The first one is also written under the field.
- **The preview** under the field, about 400 ms after you stop typing, says what the expression gives: "Gives" and the value, cut at 160 characters, worked out against the test run on the screen or else the flow's newest run. Without a run it says the type ("Gives a number."). Values the run was given in secret are masked as on the run page.

:kbd[Enter] keeps what you typed, :kbd[Esc] goes back to the chips. **Open editor**, beside the field, opens it in a larger dialog titled with the field's name, with **Data you can use here**: every value in scope as a tree, with its type and a sample, and a search box. Click a name to put it in. The dialog says what the expression gives "With the test run's data", and what the field needs. Changes are kept as you type.

The editor offers no fixes: no button rewrites an expression for you. A value whose type is not declared, such as the output of a script with no output schema, is never underlined. See [Expressions in a flow](../../../reference/flows/expressions).

## Test runs

**Test** opens the panel "Test the draft": "Runs *path* as it is saved now, in this workspace. A test runs the steps for real: they can change data and send messages. It does not deploy the flow." Unsaved changes are saved first.

| Control | What it does |
| --- | --- |
| **Start from** | Which start to test from, when the flow has several. "The input is what that trigger would receive." |
| **Use a sample** | When the start has samples: one of them, or **Type the input**. "Choosing one fills the form." |
| **Build with all drafts** | Off: the draft you test and the drafts it names. On: every draft of the workspace, so another draft that does not build stops the test. |
| Input | A form drawn from the start's input, or JSON. |
| **Run a test** or **Run again** | Starts the test. |
| **Close the test panel** | The × button. |

A test that would run an expression with a definite type error does not start: "The test did not start: N type errors in the flow. They are under This flow, Problems, each at its step and field." with **Go to the first**.

### The banner

While a test runs, a banner over the canvas says where it is: "The test run is queued", "The test run is running", "The test run is waiting at *step*" (an approval), "The test run is waiting for a time at *step*", "The test run succeeded in N s", "The test run failed at *step*" with the error, or "The test run was stopped", and which start it began from, "with the sample" or "with the input it was given". Under it, what a test does: "A test runs the steps for real: they can change data and send messages. It does not deploy the flow." Then when it started, **Open the run**, and "The flow changed since this test." after an edit.

| Button | What it does |
| --- | --- |
| **Approve as me**, **Refuse as me** | Decides the approval the test waits at, as yourself. **Approve as me** asks for an optional note; **Refuse as me** asks "Why is it refused?". Only the person who started the test may, and they need not be an approver. The run records that it was decided from a test. |
| **Stop** | Cancels the test run. |
| **Run again** | Starts the test again, once it is over. |

The run is in the address (`?run=`), so a reload, **Back** or a link shows it again.

### The steps during a test

Each step shows its state and the time it took. A connection the run took is drawn strong; one it did not take is dashed and faded. A step the run did not reach says "Not reached". Choose a step to see, under **Runs**:

- its state, how long it took, and the way it went on ("Went on by `approved`", then who decided and how: "Jane decided in a test run");
- its error, and "The flow carried on down its error path." when it was handled;
- **It got** and **It gave**: each field, its kind and its value. A value that looks secret shows as hidden;
- its **Log**;
- **Run from this step again**: keeps what the steps before it did in this run, and runs this step and what follows on the draft as it is now. Not offered on the start, or while the step is running;
- **Save as a sample**: keeps what the start was given in this run, under a **Name**, so the suggestions and previews can use it. A start keeps at most 20 samples.

A step the run did not reach says "The test run did not reach *step*: the path it took went another way."

## Not in the editor

The editor has no comments, no frames, no pinned data, no way to switch a step off, and no one-click fixes for a mistake. A start's `key` cannot be seen or edited; it is set by renaming. A step has no retry setting: retries belong to the script (see [How a flow runs](../../../explanation/flows/how-a-flow-runs)). A connection leaves a step from the side its direction says, not from the side nearest the step it goes to.

## Permissions

| Action | Needs |
| --- | --- |
| Add and change steps, save a draft, **Delete**, **Delete draft** | `resource:write` |
| **Test** | `run:write` and `flow_run:write`, and `code:write` while code is among the drafts the test builds with |
| **Approve as me**, **Refuse as me** | `flow_run:write`, a dev workspace, and being the person who started the test. If the flow has no draft, also `resource:write`. |
| **Stop** | `flow_run:write` |
| **Save as a sample** | `resource:write` |
| **Deploy** | `deployment:write` |

The permissions are in the [permissions reference](../../../../administer/reference/permissions).

## Related

- [Flows](flows)
- [Draw and deploy a flow](../../../how-to/flows/draw-and-deploy-a-flow), [Test a flow](../../../how-to/flows/test-a-flow), [Fix a flow the editor marks](../../../how-to/flows/fix-a-flow-the-editor-marks)
- [Flow steps](../../../reference/flows/steps), [Ways a flow starts](../../../reference/flows/starts), [Expressions in a flow](../../../reference/flows/expressions)
