---
title: Flow steps
description: "Every step of a flow as the editor offers it: the fields it asks for, what it gives the steps after it, and its limits."
subjects: [flows]
---

This page lists the steps the flow editor adds. For the names a flow file uses, see the generated [flow steps](../../../develop/reference/flows/steps) and [the flow kind](../../../develop/reference/kinds/flow). A flow has at most 200 steps and 1000 connections, and no loops.

Where a field says it takes an expression, it is written in CEL: see [Expressions in a flow](expressions). Choice, yes or no and pick fields have **Use an expression**, so a value can be worked out instead of chosen. A value written in a file that the list does not have is kept and shown as an expression.

## The steps

Every step's panel has the same sections, in order: **Runs** (what it is and what it runs), **What arrives** for a **Join**, **Input** (what it takes), then for some kinds **Who decides** or **Uses**, then where it goes: **Then**, **Where each goes** for the ways out of a **Branch** or an **Approval**, and **If it fails**. What each step gives has a fixed shape, worked out or declared, and the panel says it under **Then** ("It gives: …"). An expression after the step reads it by the step's name, as in `quote.amount`: see [Expressions in a flow](expressions).

| Step | Fields in the editor | What it gives | Limits |
| --- | --- | --- | --- |
| **Run a script** (`script`) | **Script**. **Input**, headed "What *script* takes": **Field by field**, one box for each input the script declares, with its type and whether it is required; or **One expression** for the whole input. **Uses**: what the script reaches outside the flow, read from what it declares ("Reaches nothing outside the flow." when nothing), with **Connections it may use**, **Tables it may read** and **Events it may publish** for what it takes. | What the script returned, typed by the script's `output` schema. Without one, it is untyped. | Up to 20 of each kind of reach. An input of the wrong kind, or a required input not given, is refused. Retries and the time limit are the script's own unless the step's **Options** set them: 0 to 10 retries, 1 to 3600 seconds. |
| **Run a flow** (`subflow`) | **Which flow**: **Always the same one** (**Flow**) or **Chosen by the data, from a list** (**The flow's path** and **Flows it may start**). **Input**, headed "What *flow* takes", one box for each field of its manual start. | What the other flow ended with: its last steps, by name, or its declared `output`. | The other flow must have a start **By hand**. Flows started by flows may go 10 deep. 1 to 50 flows in the list. |
| **Set values** (`set`) | Rows of a **Name** and **Worked out from**, an expression, with **Value** to add one. | An object with each value under its name, typed from its expression. | 1 to 50 values. A name used twice is flagged and not saved. Has an error path. |
| **Answer the request** (`respond`) | **Status** (200 to 599), **Headers** with **Header** to add one, **Body**, and a preview of **What will be sent**. | `status`, and `answered`. | The answer is at most 256 KB, with up to 20 headers. These headers are allowed: `content-type`, `content-language`, `content-disposition`, `cache-control`, `etag`, `last-modified`, `expires`, `vary`, `retry-after`, `location` with a status from 300 to 399, and names that start with `x-`. Two kinds of `x-` names are refused: the server's own, such as `x-forwarded-for` and `x-flow-run`, and the names that a proxy in front of Volvel acts on. Those start with `x-accel-`, `x-sendfile`, `x-lighttpd-`, `x-envoy-` or `x-litespeed-`. Needs a webhook start whose request is answered "By the flow, with an Answer step". |
| **Branch** (`branch`) | **Cases, tried in order**, each with a **Name** and conditions read as a sentence, or **Write as an expression** for its **When**. Then **otherwise**. | `case`: the name of the case taken, or `otherwise`. | 1 to 20 cases. Has an error path. |
| **For each** (`foreach`) | **What it runs for each item**: **A script**, **A flow**, or **Chosen by the data, from a list**. **Items**, **Each item gets**. **Options**: **How many at once**, **When an item fails**, and for a script **Retries** and **Time limit**, which hold for each item's run. | A list, in order, of what each item gave. | 1000 items. 1 to 20 at once; one at a time unless set. An item that failed gives `error.message` when it is set to **Skip it and keep going**. |
| **Join** (`join`) | **What arrives**: the connections into it. | Nothing. | Needs two or more paths into it. No error path. |
| **Wait** (`delay`) | **How long it waits**: **For a time**, with **How long to wait** as an amount and a unit; or **Until a date**, with **Pick a date and time** or **Wait until**, an expression that gives a date and time, or text that is one. In a file, `seconds` or `until`, not both. | Nothing. | 1 second to 30 days, for a time and until a date alike. A moment already past does not wait. A **Wait** until a date has an error path, taken when its expression does not give a date and time, or gives one more than 30 days away; a **Wait** for a time has none. |
| **Approval** (`approval`) | **Input**: **What is being approved** and **Shows the approver**, the fields the approver reads. **Who decides**: **Who may decide**, **Gives up after (optional)**, **Listed in**. **Where each goes**: **Approved goes to**, **Refused goes to**, **Gave up goes to**. | `outcome` (`approved`, `refused` or `timed_out`), `approved`, `comment`, `decided_by` (`type`, `id` and `name`, null when it gave up) and, when it was decided in an app, `via`. | Title 200 characters, up to 50 fields. **Gives up after** up to 30 days. See below. |
| **Fail** (`fail`) | **Message**, an expression that gives text, and what Operate will show. | Nothing. | Ends the flow as failed. Nothing can follow it. |

A start is also a step. See [Ways a flow starts](starts).

## Options

A step that runs something, a script (the core nodes are scripts) or a **For each**, ends its panel with one **Options** row. At rest it says the defaults, as in "Defaults · no retries, 5 min limit", or names only what differs, as in "2 retries · 10 min limit" or "4 at once · keeps going past a failed item". It opens the Options editor, a panel beside the row, and a sheet from the bottom of a phone. Escape closes it.

| Option | What it sets | Default |
| --- | --- | --- |
| **How many at once** (For each) | 1, 2, 4, 8 or 20 items at a time, or **Other** for any number from 1 to 20 | One at a time |
| **When an item fails** (For each) | **Stop the step**: the step fails and takes its failure path. **Skip it and keep going**: the item's entry in the list becomes `{ error }`, and the step succeeds | Stop the step |
| **Retries** | How many more times a failed run is tried, from 0 to 10, with the wait before each and whether it doubles | The script's own |
| **Time limit** | How long a run may take, from 1 to 3600 seconds. For a For each, each item's run | The script's own |

Retries and a time limit set on a step hold for that step in that flow, in place of the script's own: in a file, `retries: { limit, delaySeconds, backoff }` and `timeoutSeconds` on the step. What `retries` leaves out of the wait and the doubling is the script's. This is how a core node, which nobody can edit and which never retries, is given retries or more time. A For each that runs a flow has neither: the steps of that flow have their own. Setting any retries shows "A retried step may repeat what it did, such as sending an email twice." A run of the step says on its page what it was held to and where that came from, as in "3 retries, 120 s (set on the step)". A flow that sets them is built as bundle format 6, which an instance before 0.8.1 does not read.

## Core nodes

The editor also offers the workspace's core nodes beside the steps. They are scripts that come with Volvel.

| Node | Limits |
| --- | --- |
| HTTP request | 60 seconds. **GET** sends no body. **Fail on an error status** is on by default. |
| Send email | 60 seconds. Over SMTP. |
| Read rows | At most 1000 rows, 50 unless you say. Gives `rows`, `count` and `row`. |
| Write a row | Insert, update or delete. 60 seconds. |
| Publish an event | 30 seconds. |

None of them retries unless the step's **Options** say so. The full list of fields is the generated [nodes reference](../../../develop/reference/flows/nodes).

## Approval details

**Shows the approver** is a list of fields, each a **Label** and a value from the run, which the approver reads in the queue, the mail and the run's page. **Write as an expression** turns it into **Detail to show**, one expression that gives a map, such as `{'Clinic': trigger.clinic}`. **The approver sees** shows a preview of what the approver will see.

**Who may decide** takes **Groups**, by key, and **Roles**, by name. Left empty, anyone with the `approval:write` permission may decide. A person who decides needs `approval:write` in any case. Groups are matched by key first, then by name, and are looked up when the wait starts. **Listed in** is **This workspace**, or **This workspace and the tenant**.

An approval leaves by one of three outcomes, each a way out you connect, as a branch has its cases:

| Outcome | When | With no step chosen |
| --- | --- | --- |
| **approved** | Someone approved. | **End of flow**: the flow ends well on this path. |
| **refused** | Someone refused, with a reason. | **Fail the run**: the step fails with "Rejected:" and the reason. |
| **gave up** (`timed_out`) | **Gives up after** passed with no decision. Shown only when the step has a time limit, or a connection from it. | **Fail the run**: "Nobody decided before the approval timed out." |

A refusal or giving up is not a failure: the step succeeds and the flow goes on by that outcome. **If it fails** is only for a real failure, such as the fields failing to work out.

An approval is mailed to up to 50 people. The links in the mail last 48 hours, or until **Gives up after**. The title is shown masked, in the queue, the mail and the agent tools, wherever the run was given a secret; the audit entry keeps it as written. A refusal needs a reason, on every route.

## Answers and errors

A step that fails takes its error path if it has one. A step with no error path that fails ends the flow as failed. A flow's output is what its last steps gave, by name, and a last step that has only an error path after it counts. See [How a flow runs](../../explanation/flows/how-a-flow-runs).
