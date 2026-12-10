---
"@volvel/sdk": patch
---

### For tenant developers

- **Picking two key columns quickly keeps both.** In a model's How it updates, picking a key
  column's chip no longer widens it and pushes the chips after it along (or onto the next line),
  so a second quick click lands on the chip it was aimed at: every chip shows the key icon, faint
  until it is picked. And each pick adds to the key as it is at that moment, so two picks made
  before the screen draws again both count.
