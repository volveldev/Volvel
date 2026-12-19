---
"@volvel/sdk": minor
---

### For operators

- **To build Volvel from source, you now need pnpm 10.34 or later.** Before, pnpm 9 was enough.
  Install pnpm 10.34 or later, then run `pnpm install --frozen-lockfile` as before. The image and
  the published packages do not change.
- **A build does not use a version of a dependency in its first day.** pnpm does not install a
  version that is less than one day old, except Volvel's own packages. So a version that is
  withdrawn on its first day does not get into a build.
