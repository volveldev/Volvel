---
"@volvel/sdk": patch
---

### For tenant developers

- **The flow builder's minimap no longer covers steps on a tablet.** Below 1024 px wide the map is
  hidden, so no step sits under it after Fit or a change of direction. A map button on the zoom
  controls shows it again when you want it, and the browser remembers the choice. On a wide screen
  the map is always shown, as before; on a phone there is still none.
