---
"@volvel/sdk": minor
---

### For operators

- **A step's name is a short path in an expression.** `quote.amount` reads what `steps.quote.output.amount` reads, and both work in the same flow, so no flow changes. A step that failed has no short path, and is still read as `steps.<name>.error.message`.
- **Some step names are refused, with the reason.** A step cannot be called `trigger`, `now`, `item`, `index`, `event` or `steps`, nor a word CEL keeps (`list`, `in`, `map`, `type`, `string`, `null` and the like). Saving or deploying a flow with one names the step, and `volvel build` does the same. A flow that is already deployed with such a name keeps running as it is, and is refused the next time it is saved or deployed: rename the step, and the expressions that read it, first. The stress example's `list` step is now `make_items`.
- **Each place checks the names it may read.** An event start's filter reads `event` only, a start's tags read `trigger` only, and `item` and `index` are there only in a For each's `input` and `flowFrom`. A deploy or a build refuses one that reads another name, which would have failed when the flow ran.
- **`x.?y` works in an expression when the flow runs.** `trigger.?line.orValue('none')` gives `none` when `line` is absent, and a bare `trigger.?line` gives `null`.

### For tenant developers

- **Write `quote.amount` instead of `steps.quote.output.amount`.** The editor writes the short form, and the long form still works. Renaming a step in the editor rewrites both forms, and a pasted step that would take a reserved name is given another, with what reads it following.
- **Step names that an expression keeps are refused.** `defineFlow` and the YAML refuse a node called `trigger`, `now`, `item`, `index`, `event`, `steps` or a CEL word such as `list`, at its path, with a name to use instead (`list_step`). A macro can still bind its own name: in `steps.list.map(quote, quote.sku)` the `quote` is the macro's.
