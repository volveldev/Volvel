---
"@volvel/sdk": minor
---

### For tenant developers

- **A widget's settings are checked as every other schema is.** A deploy checks the `config` of a widget and its event payloads as it checks the input of a script. The deploy refuses a pattern that RE2 does not run. The problem gives its place, for example `/body/config/$defs/name/pattern`.
- **Each widget's settings are checked on their own.** Two widgets can give their `config` the same `$id`. Each page is checked against the settings of its own widget.
- **A widget whose settings cannot be checked gives a problem on the page.** A widget from an earlier deploy can have a pattern in its settings that RE2 does not run. A page that places the widget shows the problem at `/config`. The check of the page does not fail.
