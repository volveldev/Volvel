---
"@volvel/sdk": patch
---

### For operators

- **A custom widget keeps what you typed in it when its data cannot be read.** Before, the widget started again when a refresh failed and when the next one succeeded, and your text was gone. Now it stays, with **Try again** under it.

### For tenant developers

- **The frame of a custom widget is loaded once.** It stays while the widget is on the page and shows the same version. A change of `state`, such as from `loading` to `ready` or to `failed`, comes to the view as new props. Before, such a change loaded the frame again.
