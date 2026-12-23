---
title: Approvals
topic: operate-approvals
description: "Every control, state and permission of the Approvals screen: what waits for you, what waits for others, what was decided, deciding one or many, who may decide, and the page a mailed link opens."
subjects: [approvals]
moved_from:
  - operate/approvals
---

An approval is a flow step that waits for a person to say yes or no. The **Approvals** screen of a workspace lists the approvals of that workspace, in three views, and is where a person decides them. Deciding is also possible on the flow run's own page, from a link in the mail, and from an app that has an approvals widget.

The screen is reached from **Operate**, then **Approvals**. F1 (**Help for this page**) opens the help topic `operate-approvals`. The tenant-wide list, for approvals a flow surfaces to the whole tenant, is a separate screen: see [Approvals across workspaces](../../../../administer/reference/screens/approvals).

::screenshot{name=console/operate-approvals alt="The Approvals screen: three chips with counts, and a list with the question, how long it has waited, who decides, and Approve and Reject on the row that the pointer is on."}

## Controls

The description reads "Flows in this workspace that paused for a person's decision, the longest waiting first. Approving lets the flow go on. Rejecting takes the flow down its refused path, or fails the flow if it has none."

### The three chips

| Chip | Shows |
| --- | --- |
| **Waiting for you** | Approvals you may decide, the longest waiting first, with a count. The default. The overview's count of what waits for you and the **Decide** button open this view. |
| **Waiting for others** | Approvals of this workspace that you may not decide, read-only, with a count. The description reads "Waiting for people other than you. You can see them but not decide them: the step names who may, or your role does not include approving." |
| **Decided** | The last 100 approvals decided in this workspace. Approvals that timed out are not in it. |

The chip is kept in the address as `?show=` (`waiting`, `others` or `decided`).

### Waiting for you

| Column | Shows |
| --- | --- |
| **Decision** | The question (the step's title), the first fields of its detail, then the flow's path and the workspace. |
| **Waiting** | How long it has waited. |
| **Who decides** | Who the step names ("the Practice managers group", and so on) or "Anyone who may approve". |
| Buttons | **Approve** and **Reject**. They show when you point at the row or move to it with the keys, and always on a touch screen. |

- **Approve** asks "Approve “*title*”?" with **Note (optional)**, then says "Approved “*title*”. The flow goes on." with **Open the run**.
- **Reject** asks "Reject “*title*”?" with **Why is it rejected?**, which is required: **Reject** stays disabled until a reason is typed. It then says "Rejected “*title*”. Rejecting takes the flow down its refused path, or fails the flow if it has none." The server refuses a rejection without a reason on every route.
- Choose rows for a batch: the bar says "N selected" with **Approve**, **Reject** and **Clear**. One note or reason is kept with every decision: "Note (optional), kept with each decision" or "Why are they rejected? Kept with each decision." The console sends decisions in slices of 100 and, when some fail, says how many were done and not done with a retry. A note or reason is up to 2,000 characters.
- Choosing a row opens its inspector (`?item=`): **Waiting since**, **Times out** (when the step has a time limit), **Who decides**, **Step**, **What it asks about** (the step's detail as JSON), **Open the run's graph**, and **Approve** and **Reject**. The command palette has **Approve…** and **Reject…** under **This approval**.

A title and detail are masked by the values the flow run was given.

### Waiting for others

Columns **Decision**, **Waiting**, **Who decides**, and **Open the run**. An empty view says "Nothing waits for anyone else". No decision can be made here.

### Decided

| Column | Shows |
| --- | --- |
| **Decision** | The title, **Approved** or **Declined**, the note or reason in quotation marks, and who decided and how, in one line (below). |
| **Flow** | The flow's path and the workspace. |
| **When** | How long ago, linking to the run. |

An empty view says "Nothing decided yet".

Who decided is said the same way here, on the run's page, in a retry's "Approvals kept" and in an app's approvals widget. A person is named by their name, else their email, else "A member", with how they decided:

| Decided | Says |
| --- | --- |
| In the console, or through the API with their own key | "Jane decided" |
| Through the AI assistant | "Jane decided via AI assistant" |
| Through MCP with their own key | "Jane decided via MCP" |
| From the mailed link | "Jane decided from the mail" |
| In a test run, as its starter | "Jane decided in a test run" |
| From an app's approvals widget | "Jane decided from an app" |

A service account, an outside agent or a program, is named alone whatever the route: "Nightly agent decided".

## Who may decide

A person may decide a step when they hold `approval:write` in the workspace and, if the step names approvers, belong to one of them: a member of one of its groups, or a holder of one of its roles. A step that names none is open to anyone with the permission. Nothing stops the person who started the flow from approving it, and a service account can decide only steps that name no approvers.

An approval step's fields in the flow editor are **What is being approved** (up to 200 characters), **Shows the approver** (the fields the approver reads, or **Detail to show** as one expression), **Who may decide** (**Groups**, named by key so renaming one does not change who may decide, and **Roles**, up to 20 of each; empty means anyone with the permission), **Gives up after (optional)** ("Then the step takes the timed out way."; up to 2,592,000 seconds, 30 days; empty: "Never: it waits as long as it takes.") and **Listed in** (**This workspace** or **This workspace and the tenant**). Its outcomes are wired in **Where each goes**: **Approved goes to**, **Refused goes to** and **Gave up goes to**. See [Flow steps](../../flows/steps#approval-details). Groups and roles are looked up when the wait begins; membership is checked again when someone decides.

The console has no delegation, no escalation and no reminders for an approval, and no setting that stops a requester approving their own request.

## The mailed link

When a flow reaches an approval step and the instance can send mail, each member who may decide it is sent a message with the subject "Approval needed: *title*", the flow, the workspace and tenant, the detail (cut at 1,500 characters) and a link of their own, to at most 50 people. If the instance cannot send mail, no message is sent and the approval waits on the Approvals screen.

The link opens `/approve/<token>` on the instance, with no sign-in: the link is the approver's own. Opening it decides nothing. The page shows the tenant and workspace, the title, "The flow *path* waits for a decision, since *time*", **What it is about** (the same masked detail as the screen), **Comment (needed to reject)**, **Approve** and **Reject**, and "Asked of *name*. This link is yours and works once, until *time*, or until someone decides." The link lasts 48 hours or until the step's time limit, whichever is first. The page says "Approved. Thank you, *name*." or "Rejected. Thank you, *name*.", with "The flow carries on." or the sentence about rejecting, "Your decision and your comment are recorded under your name.", and **Open the run**. A link already used, a step already decided, or a link past its time shows "Nothing to decide here" and "This link has been used, the approval was decided, or it ran out." with a link to the approvals in the console. Rejecting without a comment says "Say why it is rejected: whoever asked reads it." A link is limited to 30 requests a minute. Past that, the page says "Too many tries", and **Try again** opens the approval once a minute is over. The check of who may decide is made again when the link is used.

A draft run of a flow (a test run) is mailed too, with "[Test]" at the start of the subject and "a test run" on the page.

## States

| State | What the screen shows |
| --- | --- |
| Empty, **Waiting for you** | "Nothing is waiting for you": "When a flow pauses for a decision you may make, it appears here." |
| Empty, **Waiting for others** | "Nothing waits for anyone else" |
| Empty, **Decided** | "Nothing decided yet" |
| Error | The error with a retry |

## Permissions

| Action | Needs |
| --- | --- |
| See the lists | `approval:read` |
| **Approve** and **Reject** | `approval:write`, and the step's approvers if it names any |

## Related

- [Approve and reject](../../../how-to/operate/approve-and-reject)
- [The run page](run-page): decide a step from its flow run.
- [Runs](runs)
