---
"@volvel/sdk": minor
---

### For operators

- **To build Volvel from source, you need pnpm 10.** Before, pnpm 9 was enough. The image and
  the published packages do not change. Install pnpm 10.34 or later, then run
  `pnpm install --frozen-lockfile` as before.
- **The build waits one day for a new version of a dependency.** pnpm does not install a version
  that is less than one day old, except Volvel's own packages. A version that was withdrawn on
  its first day does not get into a build.
