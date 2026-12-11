# Simple English in Volvel

Volvel adopted this skill on 2026-12-11 for these texts:

- the documentation in `packages/docs/content`, as it is rewritten;
- the console's paragraphs, which are made shorter or removed;
- changesets in `.changeset/`, and so the CHANGELOG and the release notes.

Read this file before you write. Where it disagrees with `SKILL.md`, this file wins.

## The house rules that win

1. Use the product's words exactly as the screen shows them. Copy a label from `apps/console/src`. The terminology table in `packages/docs/records/style-guide.md` (section 2) decides a term. Rule 8 of the skill does not rename a product term. For example, "deploy" stays "deploy" and "workspace" stays "workspace".
2. Write a control's label in bold, as the style guide says: **Deploy this version**. Bold for a label is structure, not emphasis, so rule 11 allows it.
3. In a changeset, each entry starts with one bold sentence that says the change. One to three plain sentences follow it. Keep the headings `### For operators` and `### For tenant developers`. The format is in `.changeset/README.md`.
4. Do not promise. Do not write "cannot", "never", "always" or "only" unless the code enforces it. The skill's "must" is for what the reader must do, not for what the product does.
5. Do not describe anything that is not released or not built (style guide, section 6).
6. Do not add `pnpm docs:check` words. `packages/docs/words.mjs` lists the avoided words and the British spellings.
7. Leave code, identifiers, paths, commands, quoted errors and product names as they are (rule 2 of the skill).

## Console copy

The console's paragraphs follow "UI copy and empty states" in `references/use-cases.md`. Buttons and labels keep their names. A paragraph says what the screen shows and what the person can do. Delete a paragraph that repeats the title or the labels. Before you remove a paragraph, make sure that the fact it holds is in a label, a tooltip or the documentation. Change copy only in the screens that a task touches. Do not rewrite the whole console at once.

## Measure it

`scripts/ste_lint.py` counts the mechanical faults: long sentences, contractions, "should" and "may", perfect tenses, semicolons, em-dashes and slop words. A regex cannot find passive voice. The counts compare two versions of one text. They are not a pass or a fail.

```sh
python3 -I .claude/skills/simple-english/scripts/ste_lint.py --type descriptive .changeset/<file>.md
python3 -I .claude/skills/simple-english/scripts/ste_lint.py --type procedural packages/docs/content/<page>.md
```

Use `--type procedural` for a how-to or a tutorial. Use `--type descriptive` for a changeset, a reference page or an explanation.

## Where it came from

The skill is from https://github.com/AminBlg/SimpleEnglish (MIT, `LICENSE`), at commit `300432a9`, version 2.1.2. Only the skill and its linter are here. The plugin's hooks are not used, because they would change every session and every edit, code included. To update the skill, copy `skills/simple-english/` and `evals/ste_lint.py` with `evals/slop.tsv` from a newer commit. Then keep this file and the pointer at the top of `SKILL.md`.
