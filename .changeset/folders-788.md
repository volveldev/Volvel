---
"@volvel/sdk": minor
---

### For tenant developers

- **A button that shows only an icon has no outline at rest.** Examples are the ⋯ menus,
  **Close** (✕), copy, the panel toggles and the row actions. This is true in the console and in
  the actions of an app. When you point at the button, when its menu is open, or when it is on,
  it shows its outline. A button with words keeps its outline. In Windows high contrast mode,
  every button has an outline.
- **`IconButton` in `@volvel/ui` draws an icon-only button.** Its `label` is required. The label
  is the name of the button for a screen reader, and its tooltip. For the trigger of a menu, use
  `iconClassesOf()`. It gives the same look.
