---
"@volvel/sdk": minor
---

### For tenant developers

- **A flow that reads a field one of its starts never sends is now refused.** If a start that
  declares its input (a by-hand start with a schema, say) does not have `line`, and a step reads
  `trigger.line` without checking `has(trigger.line)`, the deploy, a test run and `volvel build`
  say so: "by_hand does not send "line": only low does". Add the field to that start's schema,
  or guard the read. A field the starts all send but one calls optional, and a start with no
  schema, are still only a warning.
- **A script input of the wrong type is now refused.** An input given as text where the script
  declares a number (`total: 'abc'`, in `inputs` or inside a whole `input` map) is an error, and
  so is a whole `input` map that leaves out a key the script, or the sub-flow you call, requires. A key the script does not
  take is a warning. An input the script does not type is never refused.
