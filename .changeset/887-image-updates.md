---
"@volvel/sdk": patch
---

### For operators

- **The `volvel/volvel` and `volvel/worker` images now have Debian's security updates.** At each
  build, an image gets the security updates of its Debian base.
- **The images no longer contain `npm` or `npx`.** Volvel does not use them. If one of your scripts
  runs `npm` in a Volvel container, install the tools that it needs in an image of your own.
