---
title: Expressions in a flow
description: "Where a flow takes an expression, what it may read in each place, what the editor and a deploy check, what the editor shows while you write one, and the traps."
subjects: [flows, expressions]
---

A step field that says it takes an expression is written in CEL. The operators, macros and functions, with a worked example of each, are on the generated [Expressions](../../../develop/reference/flows/expressions) page. This page is what the flow adds: the names an expression may read, what is checked, and how the editor helps. Why the check works as it does is in [How the editor checks a flow](../../explanation/flows/how-the-editor-checks-a-flow).

## What each place may read

| Where | It may read |
| --- | --- |
| A step's fields | `trigger`; each step that may have run before this one, by its own name (`quote.amount`); the same the long way (`steps.quote.output.amount`); `steps.<name>.error.message` of a step whose error path led here; `now`. In a run a schedule started, `trigger.scheduled_for` is the time it was due. |
| Inside **For each** | Also `item` and `index`. |
| **Only when** of an event start | `event.name` and `event.payload` only. |
| **Tags for each run** | `trigger` only. |

**Short paths.** A step's name is a root: `quote.amount` reads `steps.quote.output.amount`, and both work in the same flow. The editor writes the short form, and renaming a step rewrites both. A step is a root wherever it may have run before here; where it did not run on every way from every start to here, reading it without a guard is a warning. A step that only failed on the way to here has no short path, so read `steps.<name>.error.message`.

**Reserved names.** Because a step's name is a root, a step cannot be named `trigger`, `now`, `item`, `index`, `event` or `steps`, nor a word CEL keeps, such as `list`, `in`, `map`, `type` or `string`. The editor refuses the name with the reason, for example `"now" is a name an expression already reads, for the time, so a step cannot be called that. Choose another name, such as "now_step".` Saving or deploying a flow that has one is refused and names the step; a flow already deployed with one keeps running until it is next saved.

## What is checked

Every value in scope has a type, worked out from the flow: the fixed output of an **Approval** or a **Branch**, a script's declared `output`, a start's fields, an event's payload. A value is **certain** (there, with that type), **optional** (it may be absent), or **untyped** (nobody declared it).

| What the expression does | In the editor | Deploy, test run, `volvel build` |
| --- | --- | --- |
| Reads a name not in scope, or a step that has not run at this point | Red underline | Refused |
| Reads a key a typed value does not have, such as `quote.price` | Red underline | Refused |
| Reads a start's field that a typed start never sends, without a guard | Red underline | Refused |
| Mixes types that cannot go together, such as text and a number | Red underline | Refused |
| Gives the wrong kind for its place: a case that is not true or false, items that are not a list, a wait's time that is neither a moment nor text, a script input of the wrong kind, a missing required key of an input map | Red underline | Refused |
| Is not a whole expression, or calls a function that does not exist | Red underline | Refused |
| Reads an optional field, or a step that may not have run, without a guard | Amber underline | Taken |
| Compares a field with a value it never takes, such as `trigger.clinic == 'eastside'` | Amber underline | Taken |
| Reads anything of an untyped value | Nothing | Taken |

A refusal names the flow, the step, the field, the message and where in the expression it is (`at 14-19`). A deploy refuses only the flows it deploys; a flow that is already deployed keeps running. A test run checks the flow it runs and the drafts it builds with.

Guard an optional value with `has(trigger.note)` before reading it, or read it with `.?`: `trigger.?note.orValue('')`.

Untyped means nothing is declared: a script with no output schema, a start or webhook body with no fields, a value typed `any`. It is never underlined and never refused, however it is used. To have it checked and completed, declare it.

Any other name an expression reads is refused when the flow is built. An expression over 2,000 characters is not underlined: the editor names it as a problem of its step, and saving or deploying refuses it. The longest the editor checks and previews is 4,000.

An expression that fails does not quote a secret the run was given. A start's input over 256 KB is kept apart, and an expression that reads it says "The input the flow was started with is too large to use in an expression, so it has no keys here. Read it in a script."

## What the editor shows

An expression field shows chips at rest, such as `quote · amount`, and opens into a CEL editor when clicked:

- **Completion.** At the start of a name: the roots in scope (`trigger`, the steps before, `now`, and `item` and `index` in a **For each**), the functions, `true`, `false` and `null`. After a dot: the value's fields, each with its type and a sample from the test run, the flow's newest run or a saved sample, and the functions that work on it. A field that is not always there is put in with `.?`. Where a field takes one of a list of values, the values are offered after `==`, `!=` and `in [`. The field named like the one you fill is offered first.
- **The wavy underline.** Red for an error, amber for a warning. Hovering over it says why; hovering over a name says its type and sample. The first message is also written under the field, and the step is counted in the header's "N problems to fix".
- **The preview.** About 400 ms after you stop typing, a "Gives …" line shows what the expression gives, cut at 160 characters, worked out against the test run or else the flow's newest run. An expression that reads a value the run page masks is not worked out: the line says it reads a secret. With no run it gives the type, such as "Gives a number.", and for an untyped value it says nothing. It is not shown for an event's **Only when**, a **For each**'s **Items**, a **Fail**'s message, an approval's fields, or a header.

**Open editor** opens the field in a dialog, with **Data you can use here**, every value in scope with its type and sample. The editor offers no fixes: what is wrong is shown, and you type.

## Patterns in `matches`

`text.matches(pattern)` runs the pattern on RE2, an engine that never backtracks, so the time grows with the length of the text and never faster, whatever the pattern. A reference back to a group (`\1`) and looking ahead or behind (`(?=...)`, `(?<=...)`) are not available: the expression fails and says which. A text of over 100,000 characters is not run, and a large pattern is run on fewer.

## Traps

- A number from a step or a request is a decimal. `trigger.n + 1` fails, and the editor underlines it; write `trigger.n + 1.0`. `trigger.n % 2.0` fails; use `int(trigger.n) % 2`. Joining text and a number needs `string()`. Comparing with a whole number works. `7 / 2` is 3.
- A field that is not there is an error when the run reads it. Use `has(trigger.name)` first, or `trigger.?name.orValue('none')`, which gives `none` when it is absent (a bare `trigger.?name` gives `null`). An optional form question left unanswered is absent.
- `duration` has no day: write `24h`.
- `now` is the time the expression is worked out, not the time a schedule's run was due. A run that started late, after a pause or an outage, still stands for its slot: read `trigger.scheduled_for`. The day before the slot, for yesterday's report, is `timestamp(trigger.scheduled_for) - duration('24h')`.
- A flow's output is its last steps only, by name.
- An **Approval** gives its output whichever way it ends: `outcome` (`approved`, `refused` or `timed_out`), `approved`, `comment` and `decided_by`. A flow reads them in the step that follows the outcome: `approve.comment`. `steps.<name>.error.message` is only there when the step failed for real.
