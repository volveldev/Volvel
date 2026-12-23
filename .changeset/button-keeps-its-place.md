---
"@volvel/sdk": patch
---

- **In an app, closing a window puts the keyboard back on the button that opened it.** Before, the
  next press of Tab started at the top of the page. This is true for the buttons above a table, the
  Actions widget, and the actions of a row and of a record. While its work runs, the button that you
  pressed says to a screen reader that it is busy, and a second press does nothing.
