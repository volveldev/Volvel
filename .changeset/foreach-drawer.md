---
"@volvel/sdk": patch
---

### For tenant developers

- **A For each step reads as one sentence,** with what is missing in red: "Runs **no script
  yet** once for each item of `trigger · items`, one at a time. Gives a list of what each run
  gave. Then goes to `join`."
- **What it runs is A script or A flow.** A flow is either always the same one or the one each
  item names from a list, the same choice a Run a flow step has. Switching keeps Items, and one
  Undo brings back what the switch cleared.
- **Items is picked from the lists in reach.** Pick offers only lists, with the rest grayed and
  why. Where nothing in reach is a list yet, the picker says so and offers to write an
  expression.
- **Gives** says the list's entry type when the script's output is typed ("list of object").
- **The Options row reads "One at a time · stops at the first failure"**, or what you changed
  ("4 at once · keeps going past a failed item"). It opens the same Options editor a Script step
  has: how many at once, what a failed item does, retries and a time limit per item.
- With no script chosen, the Script box is marked and Input says "Choose a script to map each
  item onto what it takes." If the scripts cannot be read, Runs says so, with Try again.
