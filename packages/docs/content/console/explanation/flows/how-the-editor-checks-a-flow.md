---
title: How the editor checks a flow
description: "What the flow editor knows about the values a step can read, why a mistake it is sure of stops a deploy, and why a value whose type nobody declared is never one."
subjects: [flows, expressions]
since: "0.8"
---

A flow passes values from step to step in expressions: `quote.amount`, `trigger.clinic`. The flow editor, a deploy, a test run and `volvel build` read those expressions against what each step is known to give, and say what cannot work before a run finds out. This page explains what they know, what they are sure of, and why they say nothing about what nobody declared. To mend what the editor marks, follow [Fix a flow the editor marks](../../how-to/flows/fix-a-flow-the-editor-marks).

## The idea

Every step has a shape for what it gives. Some shapes are fixed: an **Approval** gives `outcome`, `approved`, `comment` and `decided_by`; a **Branch** gives the `case` it took. Some are worked out: a **Set values** step gives one key for each value, a **For each** a list of what each item gave. And some are declared by whoever wrote the thing the step runs: a script's output schema, an event's payload, a start's fields, a webhook's body.

From those shapes and the connections, the editor works out, at each field of each step, what may be read there: its **scope**. A step is in scope when it ran before the field on at least one way here, and it is certain only when every way from every start to the field passes through it. Its name is then a root of the scope, so `quote.amount` reads what the step `quote` gave, the same as the long form `steps.quote.output.amount`. Both forms work; the editor writes the short one. Because a step's name is a root, a step cannot be named `trigger`, `now`, `item`, `index`, `event` or `steps`, which are roots already, nor a word CEL keeps for itself.

The scope is what the editor's completion offers, and it is what the check accepts. The console, the instance and the command line read the same function, so what the editor lists is what a deploy takes.

## Certain, optional and unknown

Each value in scope is one of three things:

- **Certain**: it is there, and it has that type. A field every start sends, the output of a step that ran on every way here.
- **Optional**: it may be absent. A field a schema does not mark as required, a field only some starts send, a step that ran on some ways here and not others, the output of a step that may have taken its error path.
- **Unknown**: nobody declared it. The output of a script with no output schema, a webhook body with no fields, anything typed `any`.

Reading a certain value is fine. Reading an optional one without a guard is a **warning**: when the value is there the read works, and it may always be there on the ways that matter. Write `trigger.?line`, or check `has(trigger.line)` first, and the warning goes. Reading an unknown value is never flagged at all.

## What is an error

Only what can never work is an error, and only an error stops anything. An expression has a definite error when it:

- reads a name that is not in scope here, or a step that has not run at this point;
- reads a key that a closed shape does not have, such as `quote.price` when `quote` returns `total` and `amount`;
- reads a start's field that a typed start never sends: when `by_hand` declares its fields and `line` is not among them, `trigger.line` fails on every run `by_hand` starts;
- mixes types the engine would refuse, such as text and a number, or a whole number and a decimal;
- gives the wrong kind for its place: a branch's case that is not true or false, a **For each** whose items are not a list, a wait's time that is neither a date nor text, a script input of the wrong kind;
- leaves out a key a script or a flow requires, when its input is written as a map;
- is not a whole expression, is over 2,000 characters, or calls a function that does not exist.

A deploy, a test run and `volvel build` refuse a flow with any of these, naming the flow, the step, the field and the place in the expression. A flow that is already deployed is not stopped: it keeps running until it is next deployed.

## Why the untyped is never an error

A check that guessed would be wrong some of the time, and a check that is sometimes wrong is soon ignored. So the editor checks only what the scope proves. A script that declares no output can return anything, and a flow may rely on what it returns: reading `fetch.items` from it is allowed, and the editor does not underline it. To have it checked and completed, declare the script's output.

This is also why a warning never refuses: a value that may be absent is sometimes absent only on a way the flow never takes. The editor says so, and leaves the choice to you.

## How it fits

- In the editor, an error has a red wavy underline and a warning an amber one; hovering says why, and the **Problems** list under **This flow** gathers them. The editor shows and you type: there is no button that rewrites an expression. See [The flow editor](../../reference/screens/build/flow-editor#expression-fields).
- What each place may read, and the traps of CEL, are in [Expressions in a flow](../../reference/flows/expressions).
- When the starts of a flow send different fields, **What each start sends** shows which field each start sends. See [Ways a flow starts](../../reference/flows/starts#what-each-start-sends).
- How a run then moves through the steps is in [How a flow runs](how-a-flow-runs).
