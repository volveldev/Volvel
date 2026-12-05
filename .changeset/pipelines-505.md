---
"@volvel/sdk": patch
---

### For tenant developers

- **The deploy review warns about a model's row rules only when they may show too much.** It
  warns when the model's table shows every row and an input's does not, or when the table has
  rules and an input keeps each person to their own rows. An input that lets everyone read is no
  longer warned of, and neither is a model whose rules are each one of its input's.
- **Rules the review cannot compare are a note, not a warning.** When a model's rules and an
  input's differ, the console lists them under **Rules to check** rather than **Check before
  deploying**, and `volvel deploy --preview` prints them as `Check:` rather than `Warning:`. Read
  both and make sure the model's show no one what the input's would hide.
- Fernhill's revenue pipeline deploys with no rules warning. `revenue/daily_by_clinic` says in
  its file why its rules differ from those of `invoices`.
