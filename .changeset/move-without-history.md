---
"@volvel/sdk": patch
---

### For operators

- **An export without history now has the tokens that the assistant used each month.** Before, the count started again from zero after a move, so a tenant could use its monthly cap a second time.
- **An export without history now has the notes on replaced files.** Volvel uses these notes to remove an old file when its period is over. Before, such files stayed on the new instance until a person deleted them. If you moved a tenant without history before this version, its old files stay. They show as "No row" on the **Files** screen, together with files that no row used yet. Look at them there, and delete the ones that you do not need.
