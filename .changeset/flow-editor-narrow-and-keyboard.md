---
"@volvel/sdk": patch
---

### For tenant developers

- **A wide flow opens on its first step on a tablet or a phone.** A flow too wide to be read
  whole at the editor's smallest readable size used to open with its left edge a fixed distance
  in, and run off the canvas. It now opens at that size, centered on the step it starts from.
  "Fit the flow in view" and the fit button in the corner do the same. On a wide screen, where
  the whole flow fits, nothing changes.
- **The flow editor's menus open from the keyboard.** Press Shift+F10, or the Menu key, on a
  step for its menu (duplicate, copy, rename, remove), or on the canvas for the canvas's menu
  (paste, select every step, fit the flow in view). The menu opens at what has focus, Escape
  closes it, and focus goes back to where it was. The canvas can now be reached with Tab.
