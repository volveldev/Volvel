---
"@volvel/sdk": patch
---

### For operators

- **The images have Debian's security updates, and no npm.** When the `volvel/volvel` and
  `volvel/worker` images are built, they get the security updates of their Debian base. They do
  not contain `npm` or `npx`. Volvel does not use them. If a script of yours runs `npm` in a
  Volvel container, install the tools it needs in an image of your own.
