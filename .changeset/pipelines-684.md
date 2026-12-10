---
"@volvel/sdk": patch
---

### For tenant developers

- **A model's Access tab writes each row rule as a sentence, and you can check what a person
  would see before you deploy.** Who sees the rows is three cards: Anyone who can read data,
  Rules decide, or Only the all-rows permission. Each rule reads "A reader sees a row when its
  clinic is one of their groups", with the column, the comparison and what it compares with as
  blanks to pick; a column no rule can test is grayed with why. New rules can start from examples
  built from the table's columns. **Check as** a person or a group says what they would see by
  the rules on screen: "sees 1 of 3 clinics, 1,204 of 3,566 rows". A warning shows only when an
  input has rules this table would otherwise expose, with a button to start from them. A table's
  policy on Data uses the same cards and sentences.
- **A model's file can say that only the all-rows permission reads its table:** `rules: { type:
  rules, rules: [] }`. A table's policy still needs at least one rule.
