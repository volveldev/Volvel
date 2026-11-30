---
title: Fix a flow the editor marks
description: "Read what a wavy underline and the Problems list say about an expression, put the right name in with completion, and see which fields every start sends."
subjects: [flows, expressions]
since: "0.8"
---

## Fix a flow the editor marks

By the end the flow will have nothing to fix, and a deploy and a test run will take it.

## Before you start

- A flow open in the editor, in a dev workspace, and `resource:write`. See [Draw and deploy a flow](draw-and-deploy-a-flow).
- The examples use Fernhill's flow `inventory/reorder`, in the Sandbox: its step `quote` returns `unit_price`, `total`, `amount`, `needs_approval` and `lead_days`, and `place` hands `quote.total` to the script that places the order. To follow them, change `total: quote.total` of `place` to `quote.price` first, and press **Discard draft** at the end.

## Find what is marked

:::steps
1. Read the header. "1 problem to fix" says how many expressions or steps cannot work. Press it: the editor chooses the step and puts the cursor in the field.
2. Or press the empty canvas to see **This flow**, and read **Problems**. Each line names the step and says what is wrong. Press one to go to its field.
3. On the canvas, a step with a problem has a triangle and a count. In the inspector, the field has a red border and the message under it, such as `quote returns unit_price, total, amount, needs_approval and lead_days; it has no "price"`.
:::

A red underline is an error: a deploy, a test run and `volvel build` refuse the flow until it is gone. An amber underline is a warning, and refuses nothing. Why each is which is in [How the editor checks a flow](../../explanation/flows/how-the-editor-checks-a-flow).

## Fix an expression

:::steps
1. Click the field, `total` under **What inventory/place-order takes**, or press :kbd[Enter] on it. It opens for editing, and the mistake has a wavy underline.
2. Hover over the underlined word. The message says what is wrong, and for a step's output, what the step does return.
3. Delete back to the dot after `quote`. The list offers what `quote` returns, each with its type: `amount` (text), `lead_days` (number), `needs_approval` (true or false), `total` (number), `unit_price` (number). A field named like the one you are filling comes first.
4. Choose `total` with the arrow keys and press :kbd[Enter], or :kbd[Tab]. Press :kbd[Enter] again to keep the expression.
5. The field reads `quote · total`, the triangle on the step goes, and **Problems** says "Nothing to fix."
:::

The editor never rewrites an expression for you. To see every value you could use, with a sample, press **Open editor** beside the field: **Data you can use here** lists them, and clicking one puts it in.

## Read a warning

A warning names a value that may be absent: an optional field, a step that ran on some ways here and not others, or a field only some starts send. Either guard it, `trigger.?note.orValue('')` or `has(trigger.note) ? trigger.note : ''`, or make sure it is always there. The warning goes when the read is guarded.

## See what each start sends

A flow with more than one start begins with whatever the start that fired sent. Press the empty canvas, and read **What each start sends** under **This flow**. Each row is a field, and each column a start:

- a check mark: the start sends it;
- "when present": the start may send it;
- "missing": the start declares its fields and this is not one of them;
- a dash: the start does not declare its fields.

Under a field that not every start sends, the line names those starts and the steps that read it; press a step to go to it. In `inventory/reorder`, `low` and `by_hand` both send all six fields. A field a typed start never sends, read without a guard, is an error: `by_hand does not send "line": only low does`. Add the field to that start, or guard the read.

## The result

The header no longer counts problems, **Problems** says "Nothing to fix.", and **Deploy** and **Test** take the flow.

## If it does not work

- **"Not deployed: N type errors."** or **"Not deployed: N errors."** The deploy found errors in an expression of this flow. Press **Go to the first**; each is under **Problems** at its step and field.
- **"The test did not start: N type errors in the flow."** The same, from **Test**. Fix them, and run the test again.
- **A name has no completion and no underline.** Its value is not typed: the script or start it comes from declares no schema. The editor does not check it. Declare the script's `output`, or the start's fields, to have it checked.
- **"Types could not be read, so this is not checked. Saving still works."** The editor could not load what the workspace's scripts and events declare. Reload the page.
- **The message names a step that "has not run at this point".** Nothing leads from that step to this one. Connect them, or read another step.

Reference: [Expressions in a flow](../../reference/flows/expressions), [The flow editor](../../reference/screens/build/flow-editor).
