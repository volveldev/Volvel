---
title: Ways a flow starts
description: "The five starts a flow can have as the editor offers them: the settings of each, what each hands the flow, and the limits."
subjects: [flows, triggers]
---

A flow starts at a start step, and a flow may have several. A start's panel says **How it starts** with five cards, **By hand**, **Event**, **Schedule**, **Webhook** and **Form**, and a line that says what the start gives. Changing the card changes the start's kind; each kind keeps its own settings while the step is open, and tags carry across. What each start gives is typed, so later steps are completed and checked against it. The generated [flow starts](../../../develop/reference/flows/starts) list the same by the names a file uses. How a webhook keeps its address is in [A webhook's address and its key](../../../develop/explanation/flows/webhook-address-and-key).

| Start | Card | What `trigger` holds |
| --- | --- | --- |
| **By hand** | By hand | The input, typed by its fields. |
| **On a schedule** | Schedule | `scheduled_for`, the time the run was due. |
| **On an event** | Event | The event's payload, typed by the event. |
| **On a webhook** | Webhook | The body, typed when its fields are declared, or the whole request. |
| **On a form** | Form | One value for each question. |

## By hand

**Start form**: what the start takes, built field by field (**What it takes, field by field**). Each field has a **Name**, which the flow reads as `trigger.<name>`; a **Label**, which the form shows; a **Type** (**Text**, **Number**, **Whole number**, **Yes or no**, **Date**, **Email** or **Pick from list**, with its **Values**); whether it **is required**; an **About** line; and the shortest and longest, or smallest and largest. Move a field up or down to change its place on the form; the order is kept. **Add a field** adds one, **Remove field** takes it away. **Edit as JSON Schema** shows the same as a JSON box.

**Preview · start** shows the form as **Start flow** will draw it. Input given when the flow is started by hand, from the API, by an agent or as a sub-flow must match the fields. They draw the **Start flow** form and the tool an agent is given. With no field, any object is accepted, and what the start gives is untyped.

## On a schedule

| Field | What it takes |
| --- | --- |
| **Often used** | **Every hour**, **Every day at 9:00**, **Weekdays at 9:00**, **Mondays at 9:00**, **The first of each month**, **Your own**. |
| **When, as a cron line** | A cron line. The next five times are shown. |
| **Time zone** | A new schedule takes the workspace's. A new schedule starts as `0 8 * * *`, every day at 8:00. |
| **Skip a time while the run it started last is still going** | On by default for a flow's start. Off lets another run start. |
| **Trigger source (optional)** | A trigger source of your own, listed when the workspace has one. A source that is only a draft is offered too. |

**Fire now** is on the Triggers screen, and **Fire it now** in the command menu; both need `run:write`. Neither is offered while the schedule, its workspace or the instance is paused.

**What it gives**: `trigger.scheduled_for`, the time the run was due, as text in ISO 8601 (`2026-11-30T09:00:00.000Z`). A schedule that missed its time while the instance was down or its triggers were paused fires once when they come back, and its run still gets the time it was due, not the time it started. Fired now, or run as a test, it gets the time it was asked for; a saved sample keeps the time it was saved with. `now` is the time each expression is worked out, so a report "for yesterday" reads the slot, not the clock:

```
timestamp(trigger.scheduled_for) - duration('24h')
```

A schedule with a trigger source gives each item the source finds instead.

## On an event

| Field | What it takes |
| --- | --- |
| **Event** | The workspace's own events, then Volvel's: `platform/run-succeeded`, `platform/run-failed`, `platform/run-finished`, `platform/flow-run-finished`, `platform/deployment-created`, `platform/row-changed`, `platform/table-changed`, each with its payload. See [Platform events](../../../develop/reference/platform-events). |
| **Only when (optional)** | An expression over `event.name` and `event.payload`. It starts only when it gives true. Empty, every event of this name starts it. |

Under the event, **What the event carries** lists its payload's fields, `event.payload.<name>`, each with its type. An event that declares no fields says "No fields declared. The filter and the steps after it are not checked against this event." **Only when** is completed and checked against the payload, and must give true or false.

A refusal (a filter that fails, a payload that does not fit) is recorded as the reason on the trigger. An event started by a flow that an event started may go 10 deep.

## On a webhook

| Field | What it takes |
| --- | --- |
| **The flow is given** | **The body of the request**, or **The whole request, headers included**. |
| **The request is answered** | **At once, when the flow has started** (202 with `runId`), or **By the flow, with an Answer step**. The second holds the request up to 25 seconds for the flow's answer, which carries the run's ID in the `x-flow-run` header; with no answer by then, it answers 202 with `runId`. It needs an **Answer the request** step the start reaches, and cannot be checked by a trigger source. |
| **Each request is checked** | **Not at all: the address is the secret**, **By a signature in a header**, or, when the workspace has a trigger source, **By a trigger source of your own**. |
| **Signature** | **HMAC SHA-256** or **HMAC SHA-1**. **Header it is sent in** (`x-signature` to begin with), **Secret it was signed with** (one of the workspace's secrets), **Written as** (**Hex** or **Base64**), **Text before it (optional)**. |
| **What the sender signed** | **The body of the request**, **The timestamp, a dot, then the body**, **v0, the timestamp, then the body**, or **Something else** with **The signed text**, where `{body}` and `{timestamp}` stand for the parts. |
| **Header the timestamp is sent in**, **How old a request may be** | The header holds when the request was sent, in seconds since 1970. It is required when what the sender signed includes the timestamp, and then a request without it is refused. **How old a request may be** is counted by it, and refuses an older one, or one from the future by as much. Left empty, 5 minutes; up to a day. |

**What the body holds**: the fields of the request's body, built as for **By hand**, so the steps after it are completed and checked. **I do not know the shape** leaves the body untyped: "The body is untyped, so nothing that reads it is checked."

A webhook takes 120 requests a minute. A request that repeats an `idempotency-key` does not start another run. A bad signature answers 401. A paused webhook answers 503 with code `workspace_paused` when the workspace is paused, and `trigger_paused` when the webhook alone, or the whole instance, is.

## On a form

**Start form**: **What it asks**, built field by field as for **By hand**, from 1 to 30 questions. Each has a **Name** (what the flow reads), a **Label** (the question), a **Type**, whether it **is required**, and an **About** line. The types are **Text** (500 characters), **Several lines** (5000), **Email** (320), **Number**, **Date**, **Pick from list** and **Yes or no**. The names `website`, `key` and `return` are kept for the form itself, and the editor refuses them. An unanswered optional question is absent from `trigger`, so test it with `has()`. A preview shows the form as it will be served.

Also: **Title of the form**, **Text under the title (optional)**, **What the button says (optional)**, **What is shown once it was sent (optional)**, and **Who may send it**: **Anyone with the address** or **Only people signed in to the portal**.

If you deploy a change of the form while someone has it open, no answer is lost without a word. When an answer has no field any more, the form is not sent: the person sees the form as it is now, with "The form changed. Check your answers and send it again." Answers that still have a field stay in it. The others are listed above the form. If the form now needs a sign-in, is paused or is gone, the page lists the answers, so that the person can copy them.

## What each start sends

A flow with two or more starts shows **What each start sends**, at the bottom of each start's panel and under **This flow** when no step is chosen. Each row is a field, and each column a start:

| Cell | Means |
| --- | --- |
| A check mark | The start sends the field. |
| "when present" | The start declares the field, and it may be absent. |
| "missing" | The start declares its fields, and this is not one of them. |
| A dash | The start does not declare its fields. |

Under a field that not every start sends, a line names the starts that do not and the steps that read it, each a link to the step. "Later steps can rely on a field only if every start sends it." Reading a field that a start never sends, without a guard, is refused when the flow is deployed or tested: `by_hand does not send "line": only low does`. A field that some start may not send is a warning.

## Tags

A webhook, schedule or event start may carry up to 10 tags, **Tags for each run (optional)**, one expression in each box, with **Add a tag**, over `trigger`, each giving a tag for the run, such as `'order:' + string(trigger.id)`. A tag is up to 64 characters of a-z, 0-9 and `_.:-`; one that fails is left out. An expression that does not parse is refused when the flow is built. You can search runs by a tag.

## Limits worth knowing

A trigger source starts at most 100 runs for one answer. More than that fails the tick, and the source keeps its place.
