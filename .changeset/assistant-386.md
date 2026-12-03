---
"@volvel/sdk": patch
---

### For tenant developers

- **Resize the Help and Assistant panel.** Docked beside the work, the panel's left edge can be
  dragged, from 340 px up to half the window, with its width shown beside the edge while you
  drag. A double-click puts it back to 420 px, its new starting width. With the keyboard, Tab to
  the edge ("Resize the panel"), then the arrow keys change it by 16 px and Home puts it back.
  Over the page on a tablet, and on a phone, the panel keeps its own width.
- **The panel is kept for the browser tab.** For each tenant, the tab remembers whether the panel
  is open, its width, its tab, the page of the help and the chat. A reload opens it as you left
  it, without taking focus from the page, and the Help and Assistant buttons, F1 and ⌘J open it as
  you last had it. Nothing of it is saved on the server, and signing out forgets it.
- The panel now slides in and out a little quicker, and when your system asks for reduced motion
  it fades instead.
