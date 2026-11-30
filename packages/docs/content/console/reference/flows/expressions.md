---
title: Expressions in a flow
description: "Where a flow takes an expression, what it may read in each place, what the editor shows while you write one, and the traps."
subjects: [flows]
---

A step field that says it takes an expression is written in CEL. The operators, macros and functions, with a worked example of each, are on the generated [Expressions](../../../develop/reference/flows/expressions) page. This page is what the editor adds.

## What each place may read

| Where | It may read |
| --- | --- |
| A step's fields | `trigger`, a step's output by its name, `quote.amount` (of a step that succeeded, here a step called `quote`), `steps.<name>.output` (the same, the long way), `steps.<name>.error.message` (of a step whose error path was taken), `now`. |
| Inside **For each** | Also `item` and `index`. |
| **Only when** of an event start | `event.name` and `event.payload` only. |
| **Tags for each run** | `trigger` only. |

A step's name is a short path: `quote.amount` reads `steps.quote.output.amount`, and both work in the same flow. A step that failed has no short path, so read `steps.<name>.error.message`. For this reason a step cannot be named `trigger`, `now`, `item`, `index`, `event` or `steps`, nor a word CEL keeps, such as `list`, `in`, `map`, `type` or `string`. Saving or deploying a flow that has one is refused and names the step; a flow already deployed with one keeps running until it is next saved.

Any other name is refused when the flow is built, and by `volvel build`. An expression over 2000 characters is refused. The longest the editor previews is 4000.

An expression that fails does not quote a secret the run was given. A start's input over 256 KB is kept apart, and an expression that reads it says "The input the flow was started with is too large to use in an expression, so it has no keys here. Read it in a script."

## What the editor shows

An expression field is plain text with no autocomplete. After you stop typing for 400 ms, a "Gives …" line shows what it would give, cut at 160 characters, worked out against the last test or else the flow's newest run. Values the run was given in secret are masked as on the run page. With no run it says "Run a test to see its value."

## Patterns in `matches`

`text.matches(pattern)` runs the pattern on RE2, an engine that never backtracks, so the time grows with the length of the text and never faster, whatever the pattern. A reference back to a group (`\1`) and looking ahead or behind (`(?=...)`, `(?<=...)`) are not available: the expression fails and says which. A text of over 100,000 characters is not run, and a large pattern is run on fewer.

## Traps

- A number from a step or a request is a decimal. `trigger.n + 1` fails; write `trigger.n + 1.0`. `trigger.n % 2.0` fails; use `int(trigger.n) % 2`. Joining text and a number needs `string()`. Comparing with a whole number works. `7 / 2` is 3.
- A field that is not there is an error. Use `has(trigger.name)` first, or `trigger.?name.orValue('none')`, which gives `none` when it is absent (a bare `trigger.?name` gives `null`). An optional form question left unanswered is absent.
- `duration` has no day: write `24h`.
- A flow's output is its last steps only, by name.
- An **Approval** gives `steps.<name>.output` whichever way it ends: `outcome` (`approved`, `refused` or `timed_out`), `approved`, `comment` and `decided_by`. A flow reads them in the step that follows the outcome. `steps.<name>.error.message` is only there when the step failed for real.
