---
"@volvel/sdk": patch
---

### For tenant developers

- A column holds one test of each kind: one Not empty, one Unique of its own, one One of and one Points to. On a model's Columns tab, `+ Test` no longer offers a kind the column already has, and on the Tests tab a column that has one is not offered for another ("Not offered: clinic (it has a Points to test)"); a second one is refused in words that name the column. Change the test it has instead. A Unique on several columns is a test of its own and still may be added.
- A test's form lays its title out as one line of words at a phone's width, with the column it is on after it and Try it underneath, instead of squeezing the title into a narrow strip beside them.
