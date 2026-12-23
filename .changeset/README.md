# Changesets

A pull request that changes something a person using Volvel would notice adds a changeset: a file
here that says how big the change is and what to tell people about it. `pnpm changeset` writes
one. A change nobody outside notices (tests, CI, a refactor) needs none.

```md
---
"@volvel/sdk": minor
---

### For operators

- **A run that is waiting says why.** The run page names the slot, the tenant's share or the
  memory floor it is waiting for.
```

- **Which package.** Always `"@volvel/sdk"`, whatever the change touches. All of Volvel's packages
  share one version, and the SDK's carries it: the published packages move with it, and the
  control plane, console and worker take it when the release is made. Naming one of those three
  instead moves nothing, since they are not published.
- **How big.** Before 1.0, `minor` for something new or anything that breaks what worked, and
  `patch` for a fix. A breaking change says what to do about it.
- **What to say.** Write it for the person who reads the release notes, as the CHANGELOG is
  written: the difference they will see, and what they need to do. Start the text with
  `### For operators` or `### For tenant developers`. If the change is for both, use both headings.
  CI refuses text without one (`node scripts/changeset-headings.mjs check`).
- **How to write it.** Use the `simple-english` skill (`.claude/skills/simple-english/`), with the
  house rules in its `volvel.md`: short sentences, active voice, no "should" or "may", no
  contractions, no em-dashes. Each entry keeps its bold first sentence. Its linter counts what is
  left: `python3 -I .claude/skills/simple-english/scripts/ste_lint.py --type descriptive <file>`.

When changesets reach `main`, a "chore: release" pull request gathers them into `CHANGELOG.md`
and gives every package the next version. Merging it tags `vX.Y.Z`, and the tag publishes the
release. The GitHub release shows these notes first, then every merged pull request grouped by
its label.
