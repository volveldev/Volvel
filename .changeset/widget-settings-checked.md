---
"@volvel/sdk": minor
---

### For tenant developers

- **A deploy checks a widget's settings as it checks every other schema.**
  It checks the `config` of a widget and its event payloads as it checks the input of a script. It
  refuses a pattern that RE2 does not run, and the problem gives its place, for example
  `/body/config/$defs/name/pattern`.
- **Each widget's settings are checked on their own.**
  Two widgets can give their `config` the same `$id`. Each page is checked against the settings of
  its own widget.
- **A widget whose settings cannot be checked shows a problem on the page.**
  A widget from an earlier deploy can have a pattern in its settings that RE2 does not run. A page
  that places the widget shows the problem at `/config`, and the check of the page does not fail.
