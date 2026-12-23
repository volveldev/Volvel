---
"@volvel/sdk": patch
---

### For operators

- **An approval link's page says when there were too many tries.** It tells the person to wait one
  minute, and has a button to try again. Before, its title was "Nothing to decide here", as if the
  approval was over.
- **Single sign-on to a portal says it on a page too.** Before, the person saw one line of plain
  text, with no way back to the sign-in page.

### For tenant developers

- **A value of a Set values step is not lost when its name is empty or used twice.** The draft keeps
  the value under the name it had before, and the row says so. The other value with that name keeps
  it, so later steps read what they read before. Before, the value was gone after a reload.
- **An assistant card lists what is inside a value in the order its sentence names it.** Before, the
  parts of a value could be in another order than in the sentence.
- **The banner of a flow's test run is true for each person who opens it.** It says "with the input it
  was given". Before, it said "with the input you gave" to a person who did not start the test. It
  also no longer covers the edge of the Add step button.
