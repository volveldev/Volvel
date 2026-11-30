---
"@volvel/sdk": patch
---

### For tenant developers

- The add-step picker lists the built-in steps in a group of their own. HTTP request, Send email, Read rows, Write a row and Publish an event are under **Built in**, between Your scripts and Flow, and are always listed in full. In 0.8.0 they came last in Your scripts, which shows only its first six scripts, so in a workspace with more scripts they appeared only when you searched for them. "N more. Type to find one." now counts only your workspace's scripts. If the built-in steps cannot be listed, their group says so, with **Try again**, and the rest of the picker is still offered.
