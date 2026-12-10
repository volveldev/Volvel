---
"@volvel/sdk": patch
---

### For tenant developers

- **A model's row rules can be checked as a person before they are deployed.** `POST
  …/models/check-as` takes a model, the rules you are about to deploy (or none, for the ones it
  has), and an end user (`as`) or a group (`asGroup`). It answers how many of the rows its last run
  built that person would see, of how many, and with `column` how many of that column's values:
  "1 of 3 clinics, 2 of 6 rows". The rules are compiled as a deploy compiles them, and rules the
  deploy would refuse are refused in its words, naming the rule. It needs `data_all:read`, as
  reading a table as someone does. A model that has never run answers `not_built`: run it once,
  then check.
