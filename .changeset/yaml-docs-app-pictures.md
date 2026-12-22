---
"@volvel/sdk": patch
---

### For tenant developers

- **`volvel build` accepts pictures in a docs app that a YAML file defines.** Before, the build
  stopped with "belongs to "handbook", which is not an app or a widget in this bundle" when a
  picture was beside the pages. `volvel deploy` stopped in the same way.
