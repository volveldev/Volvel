---
title: Triggers
topic: operate-triggers
description: "Every control, state and permission of the Triggers screen: schedules, webhooks, forms and event triggers, how each is paused at three levels, fired by hand and refused."
subjects: [triggers]
moved_from:
  - operate/triggers
---

The **Triggers** screen lists what starts work in one workspace without a person asking: schedules, webhooks, forms and event triggers, both the ones a trigger resource declares and the ones a flow's start nodes declare. A schedule may start a script or a flow. The other kinds start a script, or a flow through that flow's own start node. There is no trigger for incoming mail: a change to a table is an event trigger on `platform/row-changed`.

The screen is reached from **Operate**, then **Triggers**. F1 (**Help for this page**) opens the help topic `operate-triggers`.

::screenshot{name=console/operate-triggers alt="The Triggers screen with the kind chips, a list of triggers with what each starts, its state and when it last fired, and a schedule's details open beside it."}

## Controls

### Header and notes

The description reads "What starts work here without anyone asking. Pause one to stop just it, in any workspace; the pause lasts through deploys until it is resumed." One note may sit under the title:

- "An operator has paused every trigger in this instance, so nothing here starts until they resume them. Only an operator can."
- "Every trigger here is paused. Resume them under **Workspace settings**."
- In a production workspace, "N trigger(s) is/are paused in production."

| Control | What it does |
| --- | --- |
| **New trigger** | A menu: **Schedule** opens the **New schedule** sheet; **Webhook**, **Form** and **Event** open the new-trigger editor with that kind. Disabled in a production workspace, with the tooltip "Triggers change in a dev workspace and reach production by promotion." Needs `resource:write`. |
| **Find a trigger** (its box says "Find by name, what it starts or kind") | Keeps the triggers whose path, the script or flow they start, or kind (such as `schedule` or `webhook`) matches each word you type. A word matches as typed or spelled nearly so. "*N* of *M*" says how many triggers show. :kbd[/] puts the cursor in the box, and :kbd[Esc] empties it. The text is in the address (`?q=`). If nothing matches, the list says "No triggers match “*text*”" with **Clear**. |
| **Kind** chips | **All**, **Events**, **Schedules**, **Webhooks**, **Forms**, each with its count. Only kinds that exist here are listed. Kept in the address as `?kind=`. |
| Checkboxes and the batch bar | With rows chosen, the bar offers **Pause** and **Resume** for the checked triggers. **Pause** asks "Pause N trigger(s)?" with the first three paths and **Why (shown to everyone here)**; in production the question is a danger. A draft that was never deployed is skipped: "A draft starts nothing until it is deployed, so there is nothing to pause." Offered only with `trigger:write`. The server takes at most 100 at a time and the console sends slices of 100. |

### The list

| Column | Shows |
| --- | --- |
| **Trigger** | The path, and `#node` for a flow's start node; below it the kind, the event's name for an event trigger, and the cron line for a schedule. |
| **Starts** | What it starts, linked, and whether it is a **Script** or a **Flow**. |
| **State** | See below. |
| **Last fired** | The state of the last run it started and when, or when it last fired, or "Not fired yet". The hover text is "This trigger has not started anything yet." |

### Folders

The list shows the triggers in the workspace's folders. A folder is a part of a path: the trigger `inventory/half-hourly` is in the folder `inventory`. Each folder is a row with its icon, its title, its path and the number of triggers in it. A folder without a title shows the last part of its path. A folder that holds no triggers is not in the list. The triggers that are in no folder come last. A flow's own trigger is in the folder of its flow.

The folders are open at first. Press a folder's row to close it or open it. With :kbd[Alt], a click also opens or closes the folders in it. With the keyboard, :kbd[→] opens a folder, and :kbd[←] closes it or goes to the folder above it. The list keeps the closed folders for this browser tab, so a reload keeps them closed. Over the list, **Your order** and **A–Z** set the order of the triggers in each folder. **A–Z** changes your view only. **Expand all** or **Collapse all** opens or closes every folder. A search shows the triggers that match in their folders, and it finds a trigger by the title of its folder too. A folder's **⋯** has **Open folder**, which opens the folder's page on [All resources](../build/resources#a-folders-page), and **New trigger in** and the folder's title, in a dev workspace. In a dev workspace, with `resource:write`, it then has the actions on a folder: **Edit folder…**, **Move or rename…** and **Delete folder…**. See [A folder's actions](../build/resources#a-folders-actions). A folder in the breadcrumb of a page opens this list at that folder (`?folder=`): the folders above it open, and its row is marked and scrolled to.

### State

| Text | Meaning |
| --- | --- |
| **On** | It will start work. A schedule says "Next *time*" instead. |
| **Off** | It is turned off in its definition. |
| **Paused** | Paused by hand, on its own. |
| **Workspace paused** | The workspace's triggers are paused. |
| **Instance paused** | An operator paused every trigger in the instance. |
| "Fires once when resumed" | A paused or held schedule that came due fires once when the hold ends. |
| **Draft, never deployed** | A trigger made in the console and not yet deployed: it starts nothing. |
| **Draft** or **Removing** (a tag) | A change waits to be deployed. What is shown is what is deployed and what fires. |

A trigger held at more than one level shows the widest hold first: the instance, then the workspace, then its own pause. The same states are shown on a script's and a flow's **Triggers** tab.

### The inspector

Choosing a row puts its path in the address (`?trigger=`) and opens its details. The header reads "*kind* trigger", with "· node *name*" for a flow's.

- **A draft** notice: "A draft. It starts nothing until it is deployed." and, for a schedule, when it would first fire; or "A draft removes this trigger. It keeps firing until that is deployed." or "A draft changes this trigger. What is shown here is what is deployed, and what fires." with **Review the change**.
- **A pause** notice: "Paused *time* by *name*: *reason*. Nothing it would start is started until it is resumed."
- **Last refused**: "Last refused *time*: *reason*", with the detail. The reasons are: the signature did not match; the body could not be read; the trigger was paused; what it was given does not fit what it starts; its filter could not be worked out; its source was still looking; its source could not pass on what it gave. Refusals are kept 7 days.
- **Starts**, **Schedule** (cron and zone), **Event**, **Overlap** ("Skips a time while its last run goes." with when it last skipped), **Backlog** ("Skipped *time*: the workspace already had too many runs waiting."), **Next** ("Fires once when resumed", "Not while it is paused", "Not while it is turned off", "On request" or the time) and **Last fired**.
- **Open the last run it started**.
- **Webhook address** or **Form address**, with **Copy address**. A webhook's is shown as `POST` and the address. To someone without the permission it says "The address is shown to those who manage triggers."
- Buttons: **Edit** (not in a production workspace; opens the trigger's own editor, or the flow's), **Fire now** (a schedule only), **Pause this trigger** or **Resume**. A draft that was never deployed offers **Edit** and the deploy menu instead.

The same commands are in the command palette under **This trigger**: **Pause *path*…**, **Resume *path***, **Fire it now**.

#### Pause

**Pause this trigger** asks "Pause *path*?" with **Why (shown to everyone here)**, optional, up to 500 characters; in production it is a danger. It says "*path* is paused. Nothing it would start is started." A pause outlives deploys and applies in production as in any workspace. **Resume** says "*path* runs again." A paused schedule keeps its due time and fires once when resumed. A paused webhook answers 503 and records a refusal. A paused event trigger stores the event and starts nothing.

#### Fire now

**Fire now** starts one run of a schedule as its next time would, with its input, and leaves its next time where it is. It opens the run's page, which names the schedule as what started it; the schedule's **Last fired** shows it, as a firing like any other. It is offered for a schedule that is not paused, in a workspace whose triggers are not paused. The server also refuses, with "This schedule is paused, so it cannot be fired now. Resume it first.", "This workspace's triggers are paused, so this schedule cannot be fired now." or "Every trigger in this instance is paused, so this schedule cannot be fired now." A schedule that is only turned off may be fired, to try it. A schedule with a trigger source starts the source, and says "The source is still looking from the last time. Try again when it has finished." if it is busy. A flow's schedule node can be fired too.

### New schedule

The **New schedule** sheet saves a draft (**Save draft**) that runs once it is deployed from the **Deploy** screen. **Path** (lower-case letters, digits, hyphens and underscores, in folders, such as `reports/daily`). Then:

| Field | What it takes |
| --- | --- |
| **What it starts** | A script, or a flow that has a manual trigger. |
| **What it is for** | Up to 500 characters. |
| **Trigger source (optional)** | A source that each tick runs first; what it finds starts one run each. |
| **Turned on** | Whether it fires. |
| **Often used** | **Every hour**, **Every day at 9:00**, **Weekdays at 9:00**, **Mondays at 9:00**, **The first of each month**, or **Your own**. |
| **When, as a cron line** | Five fields: minute, hour, day of month, month, day of week. |
| **Time zone** | An IANA zone. The workspace's zone is offered; a schedule that names none runs in UTC. Each zone has its current name, such as `Asia/Kolkata`. If you type an old name, such as `Asia/Calcutta`, you find the same zone. |
| **Next times, in *zone*** | The next five times. |
| **Skip a time while the run it started last is still going** | Whether to pass over a time while the last run goes. A schedule made here allows overlap unless this is checked; a flow's schedule node skips by default. |
| **Tags for each run (optional)** | One expression to a line, over `trigger`, each giving a tag for the run. A tag is up to 64 characters of `a-z`, `0-9` and `_.:-`; an expression that fails leaves its tag out. Up to 10. |
| **Input** | What it is given each time. |

Where 200 or more runs are already queued in the workspace, a schedule skips that time and says so under **Backlog**. The limit is the operator's setting `SCHEDULE_BACKLOG_LIMIT`; 0 turns it off. A trigger source starts at most 100 runs a tick.

### When the clocks change

A schedule reads its cron line in the local time of its time zone. When the clocks of that zone change, these rules apply:

- **The clocks go forward.** A time that the clocks skip fires once, at the time that the clocks jump to. For example, `30 2 * * *` in `America/New_York` fires at 03:00 on the day the clocks go from 02:00 to 03:00.
- **The clocks go back.** A time that the clocks show twice fires once, the first time. A line whose hour is `*` fires every real hour, so it also fires in the repeated hour. For example, `30 1 * * *` in `America/New_York` fires once on the day that 01:30 shows twice, but `30 * * * *` fires at both.
- **Each next time is later than the last.** This is true in every zone, including zones whose clocks change by 30 minutes or by 2 hours.

`H` in a cron line stands for a value that Volvel picks for each schedule. The schedule keeps that value at each run and after each deploy. A deploy checks the line with that value. If the scheduler cannot work out a schedule's next time, the run that is due still starts. The trigger then shows the problem, and the other schedules fire as usual.

## States

| State | What the screen shows |
| --- | --- |
| Empty | "Nothing starts by itself yet": "A schedule, a webhook, a form or an event in a flow or a script starts work here once it is deployed." |
| Error | The error with a retry. |
| Production | **New trigger** and **Edit** are not available. |
| Held | The notes and states above. |

## Permissions

| Action | Needs |
| --- | --- |
| See the list and a webhook's address | `trigger:read`; the address is shown to those who manage triggers |
| **Pause**, **Resume**, batch pause | `trigger:write` |
| **Fire now** | `run:write` |
| **New trigger**, **Edit** | `resource:write` (**Edit** is disabled, with "It needs resource:write.", without it) |
| Pause every trigger in the workspace | `workspace:write`, in **Workspace settings** |
| Pause every trigger in the instance | An operator with `instance:write`, under **Triggers** in the instance's own screens |

## Related

- [Pause triggers](../../../how-to/operate/pause-triggers)
- [Verify a signed webhook](../../../../develop/how-to/operate/verify-a-webhook)
- [Events](events), [Runs](runs)
- [Platform events](../../../../develop/reference/platform-events)
