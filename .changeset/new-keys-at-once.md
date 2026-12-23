---
"@volvel/sdk": patch
---

### For tenant developers

- **Two new resources that are made at the same moment stay two resources.** This was about a new
  draft at the old path of a renamed resource, for example `orders`. It gets a key with a number,
  such as `orders-2`. When someone wrote a new resource straight to the workspace at the path
  `orders-2` at that moment, both got the same key. The next deploy of the draft then replaced that
  resource. Now each gets a key of its own.
